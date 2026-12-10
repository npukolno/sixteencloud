import { BrowserWindow, ipcMain, screen } from 'electron';
import path from 'path';
import { execFile } from 'child_process';
import { pathToFileURL } from 'url';
import { CHROME_UA, IPC_CHANNELS } from '../shared/constants';
import { getScriptTranslations } from '../shared/i18n';
import { MINI_ACTIONS, MINI_STRING_KEYS, MINI_THEME_TOKENS, type MiniAction } from '../shared/mini-player';
import { clickScript } from '../shared/sc-selectors';
import { sendOfflineCommand, subscribePlayback, type ActivePlayback, type OfflineCommand } from './playback';
import { assertMainRenderer } from './ipc/guard';
import { getStore } from './ipc';
import { logInfo, logWarn } from './logger';

const MINI_PLAYER_WIDTH = 400;
const MINI_PLAYER_HEIGHT = 134;
const MINI_WINDOW_TITLE = 'SixteenCloud Mini Player';
const MINI_HTML = path.join(__dirname, '../renderer/mini-player/index.html');
const SYNC_INTERVAL_MS = 1000;

let miniPlayerWindow: BrowserWindow | null = null;
let getMainWindow: () => BrowserWindow | null = () => null;
let syncTimer: NodeJS.Timeout | null = null;
let lastMiniState = '';
let strings: Record<string, string> = {};
let playback: ActivePlayback | undefined;
let observedAt = 0;
let theme: Record<string, string> = {};
let themePending = false;

/** The player state is pushed by the page. Only theme colours need a separate read. */
const THEME_SCRIPT = `(function() {
  try {
    var cs = getComputedStyle(document.body || document.documentElement);
    var theme = {};
    ${JSON.stringify(MINI_THEME_TOKENS)}.forEach(function(k) { var v = cs.getPropertyValue(k).trim(); if (v) theme[k] = v; });
    return theme;
  } catch (e) { return null; }
})()`;

function liveMain(): BrowserWindow | null {
  const win = getMainWindow();
  return win && !win.isDestroyed() ? win : null;
}

function liveMini(): BrowserWindow | null {
  return miniPlayerWindow && !miniPlayerWindow.isDestroyed() ? miniPlayerWindow : null;
}

function pushMiniPlayerState(): void {
  const mini = liveMini();
  if (!mini?.isVisible()) return;
  const signature = JSON.stringify([playback, theme]);
  if (signature === lastMiniState) return;
  lastMiniState = signature;
  const position = playback ? playback.position + (playback.isPlaying ? Math.max(0, Date.now() - observedAt) / 1000 * playback.playbackRate : 0) : 0;
  const adjusted = playback?.duration ? Math.min(playback.duration, position) : position;
  try { mini.webContents.send(IPC_CHANNELS.MINI_PLAYER_UPDATE, { ...playback, position: adjusted, theme, strings }); }
  catch { /* window went away mid-flight */ }
}

function refreshTheme(): void {
  const main = liveMain();
  if (!liveMini()?.isVisible() || !main || themePending) return;
  themePending = true;
  main.webContents.executeJavaScript(THEME_SCRIPT).then((raw: unknown) => {
    if (!raw || typeof raw !== 'object') return;
    theme = raw as Record<string, string>;
    pushMiniPlayerState();
  }).catch(() => {}).finally(() => { themePending = false; });
}

function startSync(): void {
  lastMiniState = '';
  pushMiniPlayerState();
  refreshTheme();
  if (!syncTimer) syncTimer = setInterval(refreshTheme, SYNC_INTERVAL_MS);
}

function stopSync(): void {
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = null;
  lastMiniState = '';
}

/** Hyprland ignores alwaysOnTop across workspaces; pin the window instead. */
function pinMiniPlayerOnHyprland(): void {
  if (process.platform !== 'linux') return;
  const findAndPin = (attempt: number) => {
    execFile('hyprctl', ['clients', '-j'], { timeout: 2000 }, (err, stdout) => {
      if (err) return;
      let client: { address: string; title: string; pinned: boolean } | undefined;
      try {
        client = (JSON.parse(stdout) as Array<{ address: string; title: string; pinned: boolean }>)
          .find((c) => c.title === MINI_WINDOW_TITLE);
      } catch { return; }
      if (!client) {
        if (attempt < 8) setTimeout(() => findAndPin(attempt + 1), 250);
        return;
      }
      if (client.pinned) return;
      execFile('hyprctl', ['dispatch', 'pin', `address:${client.address}`], { timeout: 2000 }, (pinErr) => {
        if (pinErr) logWarn('[MiniPlayer] hyprctl pin failed:', pinErr.message);
      });
    });
  };
  findAndPin(0);
}

function positionIsVisible(x: number, y: number): boolean {
  return screen.getAllDisplays().some(({ workArea: a }) =>
    x + MINI_PLAYER_WIDTH > a.x + 40 && x < a.x + a.width - 40 &&
    y + MINI_PLAYER_HEIGHT > a.y + 20 && y < a.y + a.height - 20);
}

function initialPosition(): { x: number; y: number } {
  const saved = getStore()?.get('miniPlayer.bounds') as { x: number; y: number } | null | undefined;
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const fallback = {
    x: workArea.x + workArea.width - MINI_PLAYER_WIDTH - 24,
    y: workArea.y + workArea.height - MINI_PLAYER_HEIGHT - 24,
  };
  if (typeof saved?.x !== 'number' || typeof saved?.y !== 'number') return fallback;
  return positionIsVisible(saved.x, saved.y) ? { x: saved.x, y: saved.y } : fallback;
}

function focusMain(main: BrowserWindow): void {
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
}

function handleAction(action: MiniAction, value: unknown): void {
  const main = liveMain();
  if (!main) return;
  if (playback?.source === 'offline') {
    if (action === 'open-track' || action === 'focus') { sendOfflineCommand('focus'); return; }
    if (action === 'like' || action === 'lyrics') return;
    const commands = ['play-pause', 'prev', 'next', 'volume', 'volume-step', 'seek', 'seek-by', 'mute'];
    if (commands.includes(action)) { sendOfflineCommand(action as OfflineCommand, Number(value) || 0); return; }
  }
  const run = (script: string, refresh = true) => {
    const after = refresh ? '\n;setTimeout(() => document.dispatchEvent(new Event("sixteencloud:playback-refresh")), 180);' : '';
    void main.webContents.executeJavaScript(script + after).catch(() => {});
  };
  const playerAction = (name: string) => run(`window.__scPlayerAction && window.__scPlayerAction(${JSON.stringify(name)})`);
  switch (action) {
    case 'play-pause': case 'prev': case 'next': case 'mute':
      playerAction(action);
      break;
    case 'volume':
      run(`window.__scPlayerSetVolume && window.__scPlayerSetVolume(${Math.max(0, Math.min(1, (Number(value) || 0) / 100))})`);
      break;
    case 'volume-step':
      run(`window.__scVolumeStep && window.__scVolumeStep(${Math.max(-1, Math.min(1, (Number(value) || 0) / 100))})`);
      break;
    case 'seek':
      run(`window.__scPlayerSeek && window.__scPlayerSeek(${Math.max(0, Math.min(1, Number(value) || 0))})`);
      break;
    case 'seek-by':
      run(`window.__scPlayerSeekBy && window.__scPlayerSeekBy(${Math.max(-3600, Math.min(3600, Number(value) || 0))})`);
      break;
    case 'like':
      run(clickScript('LIKE'));
      break;
    case 'lyrics':
      focusMain(main);
      run(`(function(){var i=document.querySelector('[data-target="lyrics"]'); if (i) i.click();})();`, false);
      break;
    case 'hide':
      liveMini()?.hide();
      break;
    case 'open-track': {
      focusMain(main);
      const url = typeof value === 'string' ? value : '';
      if (/^https:\/\/(www\.)?soundcloud\.com\//i.test(url)) run(`window.__scNavigate && window.__scNavigate(${JSON.stringify(url)})`, false);
      break;
    }
    case 'focus':
      focusMain(main);
      break;
    case 'close':
      liveMini()?.close();
      break;
  }
}

const onMiniAction = (event: Electron.IpcMainEvent, action: unknown, value?: unknown) => {
  const mini = liveMini();
  if (!mini || event.sender !== mini.webContents || event.senderFrame !== mini.webContents.mainFrame ||
    event.senderFrame?.url !== pathToFileURL(MINI_HTML).href) return;
  if (typeof action !== 'string' || !(MINI_ACTIONS as readonly string[]).includes(action)) return;
  handleAction(action as MiniAction, value);
};

export function createMiniPlayer(): void {
  const existing = liveMini();
  if (existing) {
    if (existing.isMinimized()) existing.restore();
    existing.show();
    existing.focus();
    return;
  }

  const { x, y } = initialPosition();
  strings = getScriptTranslations([...MINI_STRING_KEYS]);
  lastMiniState = '';
  const mini = new BrowserWindow({
    width: MINI_PLAYER_WIDTH,
    height: MINI_PLAYER_HEIGHT,
    x,
    y,
    frame: false,
    alwaysOnTop: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    transparent: process.platform !== 'linux',
    backgroundColor: process.platform === 'linux' ? '#0f0f10' : '#00000000',
    roundedCorners: false,
    hasShadow: process.platform === 'darwin',
    title: MINI_WINDOW_TITLE,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/mini-preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  miniPlayerWindow = mini;
  mini.setMenu(null);
  mini.webContents.setUserAgent(CHROME_UA);

  const keepOnTop = () => {
    if (mini.isDestroyed()) return;
    try { mini.setAlwaysOnTop(true, 'screen-saver'); } catch { /* unsupported */ }
    try { mini.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true }); } catch { /* unsupported */ }
  };
  keepOnTop();
  mini.on('show', () => { keepOnTop(); pinMiniPlayerOnHyprland(); startSync(); });
  mini.on('hide', stopSync);
  const main = liveMain();
  main?.on('enter-full-screen', keepOnTop);
  main?.on('leave-full-screen', keepOnTop);

  let moveTimer: NodeJS.Timeout | null = null;
  const saveBounds = () => {
    if (mini.isDestroyed()) return;
    const [bx, by] = mini.getPosition();
    getStore()?.set('miniPlayer.bounds', { x: bx, y: by });
  };
  mini.on('moved', () => {
    if (moveTimer) clearTimeout(moveTimer);
    moveTimer = setTimeout(saveBounds, 350);
  });
  mini.on('close', saveBounds);

  mini.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mini.webContents.on('will-navigate', event => event.preventDefault());
  mini.loadFile(MINI_HTML).catch((e: any) => logWarn('[MiniPlayer] load error:', e?.message));
  mini.webContents.on('did-fail-load', (_e, code, desc, url) => logWarn('[MiniPlayer] load failed:', code, desc, url));
  mini.webContents.on('did-finish-load', () => { lastMiniState = ''; pushMiniPlayerState(); });
  mini.once('ready-to-show', () => {
    if (mini.isDestroyed()) return;
    mini.show();
    pinMiniPlayerOnHyprland();
  });
  mini.webContents.on('render-process-gone', (_e, details) => logWarn('[MiniPlayer] renderer gone:', details.reason, details.exitCode));
  mini.on('unresponsive', () => logWarn('[MiniPlayer] unresponsive'));
  mini.on('closed', () => {
    logInfo('[MiniPlayer] window closed');
    if (moveTimer) clearTimeout(moveTimer);
    main?.removeListener('enter-full-screen', keepOnTop);
    main?.removeListener('leave-full-screen', keepOnTop);
    if (miniPlayerWindow === mini) miniPlayerWindow = null;
    stopSync();
  });
}

export function toggleMiniPlayer(): void {
  const mini = liveMini();
  if (mini) mini.close();
  else createMiniPlayer();
}

/** Register the mini-player IPC once; the window itself is created on demand. */
export function setupMiniPlayer(mainWindowGetter: () => BrowserWindow | null): void {
  getMainWindow = mainWindowGetter;
  subscribePlayback(snapshot => {
    playback = snapshot;
    observedAt = Date.now();
    pushMiniPlayerState();
  });
  ipcMain.on('mini:action', onMiniAction);
  ipcMain.on(IPC_CHANNELS.MINI_PLAYER_TOGGLE, (event) => {
    const main = liveMain();
    if (!main) return;
    try { assertMainRenderer(event, main); } catch { return; }
    toggleMiniPlayer();
  });
}
