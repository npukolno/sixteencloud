import { BrowserWindow, ipcMain } from 'electron';
import { IPC_CHANNELS } from '../shared/constants';
import { TrackInfo } from '../shared/types';
import { getStore } from './ipc';
import { logInfo } from './logger';
import { t } from '../shared/i18n';
import {
  DiscordIpcClient,
  type DiscordIpcDiagnostics,
  type DiscordIpcFailureReason,
  type DiscordRpcError,
} from './discord-ipc';
import { assertMainRenderer } from './ipc/guard';
import { subscribePlayback } from './playback';

const DISCORD_CLIENT_ID = '1488109970095607908';
// Asset name in Discord Developer Portal — upload icon.png as 'sixteencloud' asset
const SIXTEENCLOUD_ICON = 'icon-1024';
const RETRY_INITIAL_MS = 5000;
const RETRY_MAX_MS = 10000;
// Discord self-advances timestamps; only re-anchor after a seek larger than this.
const SEEK_TOLERANCE_SECONDS = 20;
const MAX_IMAGE_URL_LEN = 256;
const MAX_BUTTON_URL_LEN = 512;

interface DiscordActivity {
  type: number;
  status_display_type: 0 | 1 | 2;
  name?: string;
  details?: string;
  state?: string;
  timestamps?: { start?: number; end?: number };
  assets?: {
    large_image?: string;
    large_text?: string;
    small_image?: string;
    small_text?: string;
  };
  buttons?: Array<{ label: string; url: string }>;
  instance?: boolean;
}

interface DiscordStatePayload {
  connected: boolean;
  connecting: boolean;
  enabled: boolean;
  track: TrackInfo | null;
  error?: string;
  errorReason?: DiscordIpcFailureReason;
}

let rpcClient: DiscordIpcClient | null = null;
let pendingClient: DiscordIpcClient | null = null;
let connectGeneration = 0;
let connected = false;
let connecting = false;
let currentTrack: TrackInfo | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let retryDelayMs = RETRY_INITIAL_MS;
let mainWin: BrowserWindow | null = null;
let lastError = '';
let lastErrorReason: DiscordIpcFailureReason = 'none';
let lastLoggedFailure = '';
let lastEndpoint: string | null = null;
let lastActivityKey = '';
let clientSupportsActivityName = true;
let timeAnchor: { key: string; start: number; end: number } | null = null;

function isEnabled(): boolean {
  const store = getStore();
  return !!store?.get('discordRp.enabled');
}

function mapDiagnosticsToError(diag: DiscordIpcDiagnostics): string {
  switch (diag.reason) {
    case 'access_denied':
      return t('discord.access_denied');
    case 'pipe_busy':
      return t('discord.pipe_busy');
    case 'handshake_timeout':
      return t('discord.handshake_timeout');
    case 'rejected':
      return t('discord.rejected');
    default:
      return t('discord.not_running');
  }
}

function getStatePayload(): DiscordStatePayload {
  const enabled = isEnabled();
  return {
    connected,
    connecting,
    enabled,
    track: currentTrack,
    error: enabled && !connected && !connecting ? (lastError || t('discord.not_running')) : undefined,
    errorReason: enabled && !connected && !connecting ? lastErrorReason : undefined,
  };
}

function sendState(): void {
  if (!mainWin || mainWin.isDestroyed() || mainWin.webContents.isDestroyed()) return;
  try {
    mainWin.webContents.send(IPC_CHANNELS.DISCORD_STATE, getStatePayload());
  } catch { /* renderer may close between the checks and send */ }
}

function cancelRetry(): void {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
}

function disconnectRPC(sendClose = true): void {
  connectGeneration += 1;
  cancelRetry();
  if (pendingClient) {
    const client = pendingClient;
    pendingClient = null;
    client.disconnect(false);
  }
  if (rpcClient) {
    const client = rpcClient;
    rpcClient = null;
    client.disconnect(sendClose);
  }
  connected = false;
  connecting = false;
  lastActivityKey = '';
  timeAnchor = null;
  lastError = '';
  lastErrorReason = 'none';
}

async function connectRPC(): Promise<void> {
  if (connecting || rpcClient || !isEnabled()) return;

  cancelRetry();
  const gen = ++connectGeneration;
  connecting = true;
  lastError = '';
  lastErrorReason = 'none';
  sendState();

  const client = new DiscordIpcClient(DISCORD_CLIENT_ID);
  pendingClient = client;
  let ok = false;
  try {
    ok = await client.connect(lastEndpoint);
  } catch (err: any) {
    logInfo('[Discord RPC] connect error:', err?.message || err);
  }

  if (pendingClient === client) pendingClient = null;

  // Aborted by toggle-off, manual reconnect, or shutdown while connecting.
  if (gen !== connectGeneration || !isEnabled()) {
    client.disconnect(false);
    if (gen === connectGeneration) {
      connecting = false;
      sendState();
    }
    return;
  }

  connecting = false;

  if (!ok || !client.isConnected) {
    const diag = client.lastDiagnostics;
    client.disconnect(false);
    lastEndpoint = null;
    lastErrorReason = diag.reason;
    lastError = mapDiagnosticsToError(diag);
    const logSig = `${diag.reason}:${diag.detail}`;
    if (logSig !== lastLoggedFailure) {
      lastLoggedFailure = logSig;
      logInfo(`[Discord RPC] connect failed (${diag.reason}): ${diag.detail || 'no endpoint answered'}`);
    }
    sendState();
    scheduleRetry();
    return;
  }

  rpcClient = client;
  connected = true;
  clientSupportsActivityName = true;
  retryDelayMs = RETRY_INITIAL_MS;
  lastError = '';
  lastErrorReason = 'none';
  lastLoggedFailure = '';
  lastEndpoint = client.endpoint;
  logInfo('[Discord RPC] connected via', lastEndpoint || 'unknown endpoint');

  client.on('close', () => {
    if (rpcClient !== client) return;
    connected = false;
    rpcClient = null;
    lastActivityKey = '';
    timeAnchor = null;
    lastErrorReason = 'no_pipe';
    lastError = t('discord.not_running');
    logInfo('[Discord RPC] connection closed, scheduling retry');
    sendState();
    scheduleRetry();
  });

  sendState();
  updatePresence(true);
}

function reconnectNow(): void {
  disconnectRPC(true);
  lastEndpoint = null;
  retryDelayMs = RETRY_INITIAL_MS;
  lastLoggedFailure = '';
  if (isEnabled()) {
    void connectRPC();
  } else {
    sendState();
  }
}

function scheduleRetry(): void {
  if (retryTimer || !isEnabled()) return;
  const delay = retryDelayMs;
  retryDelayMs = Math.min(RETRY_MAX_MS, Math.round(retryDelayMs * 1.5));
  retryTimer = setTimeout(() => {
    retryTimer = null;
    if (isEnabled()) {
      void connectRPC();
    }
  }, delay);
}

function clearPresence(): void {
  if (!rpcClient || !connected) return;
  if (lastActivityKey === '__cleared__') return;
  lastActivityKey = '__cleared__';
  rpcClient.setActivity(null).catch((err: any) => {
    logInfo('[Discord RPC] clear error:', err?.message || err);
  });
}

function sanitizeActivityText(text: string, fallback: string): string {
  const clean = (text || '').trim().slice(0, 128) || fallback;
  return clean.length < 2 ? clean.padEnd(2, ' ') : clean;
}

function buildActivity(
  showArtist: boolean,
  showTime: boolean,
  displaySmallIcon: boolean,
  displayButtons: boolean,
  useArtistName: boolean,
): DiscordActivity | null {
  if (!currentTrack) return null;

  const title = sanitizeActivityText(currentTrack.title || '', 'Unknown Track');
  const rawArtist = (currentTrack.artist || '').trim().slice(0, 128);
  const artist = rawArtist ? sanitizeActivityText(rawArtist, '') : '';

  let artworkKey = 'soundcloud';
  if (
    currentTrack.artworkUrl
    && currentTrack.artworkUrl.startsWith('https://')
    && currentTrack.artworkUrl.length <= MAX_IMAGE_URL_LEN
  ) {
    artworkKey = currentTrack.artworkUrl;
  }

  const artistAsApp = !!(useArtistName && artist);
  const activity: DiscordActivity = {
    type: 2,
    // 0 = Name ("Listening to SixteenCloud"), 1 = State ("Listening to <Artist>")
    status_display_type: artistAsApp ? 1 : 0,
    details: title,
    state: artistAsApp
      ? artist
      : (showArtist && artist ? sanitizeActivityText(`by ${artist}`, artist) : undefined),
    assets: {
      large_image: artworkKey,
      large_text: 'SixteenCloud',
    },
    instance: false,
  };

  if (clientSupportsActivityName) {
    activity.name = artistAsApp ? artist : 'SixteenCloud';
  }

  if (displaySmallIcon) {
    activity.assets!.small_image = SIXTEENCLOUD_ICON;
    activity.assets!.small_text = 'SixteenCloud';
  }

  if (showTime && currentTrack.isPlaying && currentTrack.duration > 0) {
    const elapsedSeconds = Math.max(0, Math.min(currentTrack.duration, currentTrack.currentTime || 0));
    const anchorKey = `${currentTrack.trackUrl}|${title}|${currentTrack.duration}`;
    const predictedElapsed = timeAnchor && timeAnchor.key === anchorKey
      ? (Date.now() - timeAnchor.start) / 1000
      : Number.NaN;
    if (
      !timeAnchor
      || timeAnchor.key !== anchorKey
      || Math.abs(predictedElapsed - elapsedSeconds) > SEEK_TOLERANCE_SECONDS
    ) {
      const now = Date.now();
      timeAnchor = {
        key: anchorKey,
        start: now - elapsedSeconds * 1000,
        end: now + (currentTrack.duration - elapsedSeconds) * 1000,
      };
    }
    activity.timestamps = {
      start: Math.round(timeAnchor.start),
      end: Math.round(timeAnchor.end),
    };
  } else if (!currentTrack.isPlaying) {
    timeAnchor = null;
  }

  if (displayButtons && currentTrack.trackUrl) {
    let buttonUrl = currentTrack.trackUrl;
    try {
      const trackPath = new URL(currentTrack.trackUrl).pathname.replace(/^\//, '');
      if (trackPath) {
        buttonUrl = 'https://ocb2016.me/open?track=' + encodeURIComponent(trackPath);
      }
    } catch { /* use original URL if parsing fails */ }
    if (buttonUrl.length <= MAX_BUTTON_URL_LEN && /^https?:\/\//.test(buttonUrl)) {
      activity.buttons = [
        { label: 'Listen on SixteenCloud', url: buttonUrl },
      ];
    }
  }

  return activity;
}

function updatePresence(force = false): void {
  if (!rpcClient || !connected) return;

  const store = getStore();
  if (!store || !store.get('discordRp.enabled')) return;

  if (!currentTrack) {
    clearPresence();
    return;
  }

  const displayWhenPaused = store.get('discordRp.displayWhenPaused');
  if (!currentTrack.isPlaying && !displayWhenPaused) {
    clearPresence();
    return;
  }

  const activity = buildActivity(
    store.get('discordRp.showArtist'),
    store.get('discordRp.showTime'),
    store.get('discordRp.displaySmallIcon'),
    store.get('discordRp.displayButtons'),
    store.get('discordRp.useArtistName'),
  );

  if (!activity) {
    clearPresence();
    return;
  }

  const key = JSON.stringify(activity);
  if (!force && key === lastActivityKey) return;
  lastActivityKey = key;

  const client = rpcClient;
  const sendWithFallback = (payload: DiscordActivity, triedNoName: boolean, triedNoArt: boolean): void => {
    client.setActivity(payload as unknown as Record<string, unknown>).catch((err: DiscordRpcError) => {
      logInfo('[Discord RPC] set activity error:', err?.message || err);
      if (client !== rpcClient || !connected || !err?.isProtocolError) return;
      // Older Discord builds or custom RPC servers may reject activity.name — drop it and keep status_display_type.
      if (!triedNoName && 'name' in payload) {
        clientSupportsActivityName = false;
        const withoutName: DiscordActivity = { ...payload };
        delete withoutName.name;
        sendWithFallback(withoutName, true, triedNoArt);
        return;
      }
      // Some clients/proxies reject external artwork URLs — retry once with the bundled key.
      if (!triedNoArt && payload.assets?.large_image?.startsWith('https://')) {
        const withoutArt: DiscordActivity = {
          ...payload,
          assets: { ...payload.assets, large_image: 'soundcloud' },
        };
        sendWithFallback(withoutArt, triedNoName, true);
      }
    });
  };
  sendWithFallback(activity, false, false);
}

export function setupDiscordRPC(win: BrowserWindow): void {
  mainWin = win;

  const unsubscribePlayback = subscribePlayback(info => {
    currentTrack = info.source === 'soundcloud' ? info : null;
    sendState();
    updatePresence();
  });

  const store = getStore();
  const unsubscribeStore = store?.onDidChange('discordRp', () => {
    if (connected) updatePresence(true);
    sendState();
  });

  win.once('closed', () => {
    unsubscribePlayback();
    unsubscribeStore?.();
  });

  // Return current state immediately when the panel opens
  ipcMain.handle(IPC_CHANNELS.DISCORD_GET_STATE, (event) => {
    assertMainRenderer(event, win);
    return getStatePayload();
  });

  // Manual reconnect button in the Discord RP panel
  ipcMain.handle(IPC_CHANNELS.DISCORD_RECONNECT, (event) => {
    assertMainRenderer(event, win);
    reconnectNow();
  });

  // Toggle handler — persist enabled flag before connecting so connectRPC sees it immediately
  ipcMain.handle(IPC_CHANNELS.DISCORD_TOGGLE, (event, enabled: boolean) => {
    assertMainRenderer(event, win);
    const s = getStore();
    if (s) s.set('discordRp.enabled', !!enabled);
    if (enabled) {
      reconnectNow();
    } else {
      disconnectRPC(true);
      sendState();
    }
  });

  // Auto-connect if enabled
  if (isEnabled()) {
    void connectRPC();
  } else {
    sendState();
  }
}

export function destroyDiscordRPC(): void {
  disconnectRPC(true);
  mainWin = null;
}
