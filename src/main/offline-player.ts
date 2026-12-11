import { BrowserWindow, ipcMain, net, protocol, session } from 'electron';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { pathToFileURL } from 'url';
import { IPC_CHANNELS, SOUNDCLOUD_URL } from '../shared/constants';
import { getLanguage, getScriptTranslations, t } from '../shared/i18n';
import { assertMainRenderer } from './ipc/guard';
import { getStore } from './ipc/store';
import { logWarn } from './logger';
import { getCachedTracks, offlineMedia, offlineMediaId, setOfflinePinned } from './offline-cache';
import { attachOfflinePlayback } from './playback';
import { enableAntiDpi, isAntiDpiEnabled } from './network';

const SCHEME = 'sixteencloud-offline';
const ORIGIN = `${SCHEME}://library`;
const PAGE = `${ORIGIN}/index.html`;
const PARTITION = 'sixteencloud-offline-player';
const STRINGS = ['offline.title', 'offline.no_cached', 'offline.empty_hint', 'offline.previous', 'offline.next', 'offline.play_error', 'offline.play_prompt',
  'offline.search', 'offline.no_results', 'offline.pin', 'offline.unpin', 'offline.pinned', 'offline.network_unavailable',
  'offline.reconnect', 'offline.reconnecting', 'offline.reconnect_failed', 'offline.enable_antidpi'] as const;
let player: BrowserWindow | null = null;
let protocolReady = false;

export function registerOfflineScheme(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
}

export function parseMediaRange(range: string, size: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!match || (!match[1] && !match[2]) || size <= 0) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end ? { start, end } : null;
}

function serveMedia(request: Request, id: string): Response {
  if (!getCachedTracks().some(track => offlineMediaId(track.trackId) === id)) return new Response(null, { status: 404 });
  const media = offlineMedia(id);
  if (!media) return new Response(null, { status: 404 });
  const range = request.headers.get('range');
  const part = range ? parseMediaRange(range, media.size) : { start: 0, end: media.size - 1 };
  if (!part) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${media.size}` } });
  const { start, end } = part;
  const headers = new Headers({
    'Content-Type': media.mime,
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  });
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${media.size}`);
  const stream = request.method === 'HEAD' ? null : Readable.toWeb(fs.createReadStream(media.file, { start, end }));
  return new Response(stream as ReadableStream<Uint8Array> | null, { status: range ? 206 : 200, headers });
}

function setupPlayerProtocol(): void {
  if (protocolReady) return;
  const localSession = session.fromPartition(PARTITION);
  localSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  localSession.setPermissionCheckHandler(() => false);
  localSession.protocol.handle(SCHEME, request => {
    const url = new URL(request.url);
    if (url.host !== 'library' || (request.method !== 'GET' && request.method !== 'HEAD')) return new Response(null, { status: 404 });
    if (url.pathname === '/library.json') {
      const tracks = getCachedTracks().map(track => ({
        id: offlineMediaId(track.trackId), title: track.title, artist: track.artist, pinned: !!track.pinned,
      })).reverse().sort((a, b) => Number(b.pinned) - Number(a.pinned));
      return Response.json({ tracks, language: getLanguage(), light: getStore()?.get('themes.active') === 'light', antiDpi: isAntiDpiEnabled(),
        accent: getStore()?.get('settings.accentColor') || undefined,
        strings: getScriptTranslations([...STRINGS]) }, { headers: { 'Cache-Control': 'no-store' } });
    }
    if (url.pathname.startsWith('/audio/')) return serveMedia(request, url.pathname.slice('/audio/'.length));
    if (url.pathname === '/icon.png') return net.fetch(pathToFileURL(path.join(__dirname, '../../assets/icons/icon.png')).href);
    if (url.pathname === '/index.html' || url.pathname === '/offline-player.js') {
      const file = path.join(__dirname, '../renderer/offline-player', url.pathname.slice(1));
      return net.fetch(pathToFileURL(file).href);
    }
    return new Response(null, { status: 404 });
  });
  protocolReady = true;
}

function openOfflinePlayer(trackId?: string, disconnected = false): void {
  setupPlayerProtocol();
  const url = `${PAGE}${disconnected ? '?disconnected=1' : ''}${trackId ? '#' + offlineMediaId(trackId) : ''}`;
  if (player && !player.isDestroyed()) {
    const hash = JSON.stringify(trackId ? offlineMediaId(trackId) : '');
    void player.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('offline-select', { detail: ${hash} }));`, true)
      .catch(err => logWarn('[OfflinePlayer] Could not refresh the library:', String(err)));
    if (disconnected) player.webContents.send(IPC_CHANNELS.OFFLINE_PLAYER_COMMAND, 'disconnected');
    if (player.isMinimized()) player.restore();
    player.show();
    player.focus();
    return;
  }
  const light = getStore()?.get('themes.active') === 'light';
  const win = new BrowserWindow({
    width: 540, height: 640, minWidth: 380, minHeight: 460, title: t('offline.title'),
    icon: path.join(__dirname, '../../assets/icons', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: light ? '#f6f6f7' : '#101114', autoHideMenuBar: true,
    // Frameless, with the same window dots as the overlay windows (drawn by the page).
    frame: false,
    webPreferences: { partition: PARTITION, preload: path.join(__dirname, '../preload/offline-preload.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, autoplayPolicy: 'no-user-gesture-required' },
  });
  player = win;
  attachOfflinePlayback(win);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.on('closed', () => { if (player === win) player = null; });
  void win.loadURL(url).catch(err => logWarn('[OfflinePlayer] Load failed:', String(err)));
}

export function setupOfflinePlayer(mainWindow: BrowserWindow): (disconnected?: boolean) => void {
  function assertOffline(event: Electron.IpcMainInvokeEvent): void {
    if (!player || event.sender !== player.webContents || event.senderFrame !== player.webContents.mainFrame ||
      event.senderFrame?.origin !== ORIGIN) throw new Error('Unauthorized offline player');
  }
  ipcMain.handle(IPC_CHANNELS.OFFLINE_PLAYER_PIN, (event, id: unknown, pinned: unknown) => {
    assertOffline(event);
    return typeof id === 'string' && /^[a-f0-9]{64}$/.test(id) && typeof pinned === 'boolean' && setOfflinePinned(id, pinned);
  });
  async function reconnect(): Promise<boolean> {
    if (mainWindow.isDestroyed()) return false;
    try {
      await mainWindow.loadURL(SOUNDCLOUD_URL);
      mainWindow.show();
      mainWindow.focus();
      return true;
    } catch { return false; }
  }
  ipcMain.handle(IPC_CHANNELS.OFFLINE_PLAYER_RETRY, async (event) => {
    assertOffline(event);
    return reconnect();
  });
  ipcMain.handle(IPC_CHANNELS.OFFLINE_PLAYER_WINDOW, (event, action: unknown) => {
    assertOffline(event);
    if (!player) return;
    if (action === 'close') player.close();
    else if (action === 'minimize') player.minimize();
    else if (action === 'maximize') { if (player.isMaximized()) player.unmaximize(); else player.maximize(); }
  });
  ipcMain.handle(IPC_CHANNELS.OFFLINE_PLAYER_ANTIDPI, async (event) => {
    assertOffline(event);
    await enableAntiDpi();
    return reconnect();
  });
  ipcMain.handle(IPC_CHANNELS.OFFLINE_PLAYER_OPEN, (event, trackId: unknown) => {
    assertMainRenderer(event, mainWindow);
    if (event.senderFrame !== mainWindow.webContents.mainFrame) return;
    if (trackId != null && (typeof trackId !== 'string' || !getCachedTracks().some(track => track.trackId === trackId))) return;
    openOfflinePlayer(typeof trackId === 'string' ? trackId : undefined);
  });
  return (disconnected) => openOfflinePlayer(undefined, disconnected);
}
