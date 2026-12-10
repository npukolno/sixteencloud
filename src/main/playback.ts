import { ipcMain, type BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '../shared/constants';
import { clickScript, pauseScript, playScript } from '../shared/sc-selectors';
import { isAllowedMediaUrl, isTrustedSoundCloudUrl } from '../shared/security';
import type { PlayerSnapshot } from '../shared/types';
import { assertMainRenderer } from './ipc/guard';
import { runInPage } from './page';

type Source = 'soundcloud' | 'offline';
export type Transport = 'play-pause' | 'play' | 'pause' | 'prev' | 'next';
export type OfflineCommand = Transport | 'seek' | 'seek-by' | 'mute' | 'volume' | 'volume-step' | 'focus';
export type ActivePlayback = PlayerSnapshot & { source: Source };
const listeners = new Set<(snapshot: ActivePlayback) => void>();
const states: Partial<Record<Source, ActivePlayback>> = {};
let selected: Source = 'soundcloud';
let offline: BrowserWindow | null = null;

export function subscribePlayback(callback: (snapshot: ActivePlayback) => void): () => void {
  listeners.add(callback);
  const current = states[selected];
  if (current) callback(current);
  return () => { listeners.delete(callback); };
}

export function sendOfflineCommand(command: OfflineCommand, value?: number): boolean {
  if (selected !== 'offline' || !offline || offline.isDestroyed()) return false;
  if (command === 'focus') { offline.show(); offline.focus(); }
  else offline.webContents.send(IPC_CHANNELS.OFFLINE_PLAYER_COMMAND, command, value);
  return true;
}

export function dispatchPlayback(win: BrowserWindow, command: Transport): void {
  if (sendOfflineCommand(command) || win.isDestroyed()) return;
  const script = command === 'play' ? playScript() : command === 'pause' ? pauseScript() :
    clickScript(command === 'next' ? 'NEXT' : command === 'prev' ? 'PREV' : 'PLAY');
  void runInPage(win, script).catch(() => {});
}

function normalize(source: Source, value: unknown): ActivePlayback | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<PlayerSnapshot>;
  const text = (entry: unknown, max = 500) => typeof entry === 'string' ? entry.trim().slice(0, max) : '';
  const number = (entry: unknown, max: number) => typeof entry === 'number' && Number.isFinite(entry) ? Math.max(0, Math.min(max, entry)) : 0;
  const duration = number(raw.duration, 86400);
  const currentTime = number(raw.currentTime, duration || 86400);
  const trackUrl = text(raw.trackUrl, 2048);
  const artworkUrl = text(raw.artworkUrl, 2048);
  return {
    source, title: text(raw.title), artist: text(raw.artist), duration, currentTime, position: currentTime,
    trackUrl: isTrustedSoundCloudUrl(trackUrl) ? trackUrl : '', trackId: text(raw.trackId, 256),
    artworkUrl: isAllowedMediaUrl(artworkUrl) ? artworkUrl : '', isPlaying: raw.isPlaying === true,
    isLiked: raw.isLiked === true, volume: number(raw.volume ?? 1, 1), playbackRate: number(raw.playbackRate, 4) || 1,
  };
}

function publish(win: BrowserWindow, source: Source, raw: unknown): void {
  const snapshot = normalize(source, raw);
  if (!snapshot) return;
  const previous = states[source];
  states[source] = snapshot;
  if (source !== selected) {
    if (!snapshot.isPlaying || (previous?.isPlaying && previous.trackId === snapshot.trackId && previous.trackUrl === snapshot.trackUrl)) return;
    dispatchPlayback(win, 'pause');
    selected = source;
  }
  for (const listener of listeners) listener(snapshot);
}

export function setupPlayback(main: BrowserWindow): void {
  const online = (event: Electron.IpcMainEvent, value: unknown) => {
    try { assertMainRenderer(event, main); } catch { return; }
    publish(main, 'soundcloud', value);
  };
  const local = (event: Electron.IpcMainEvent, value: unknown) => {
    if (!offline || event.sender !== offline.webContents || event.senderFrame !== offline.webContents.mainFrame ||
      event.senderFrame?.origin !== 'sixteencloud-offline://library') return;
    publish(main, 'offline', value);
  };
  ipcMain.on(IPC_CHANNELS.TRACK_INFO, online);
  ipcMain.on(IPC_CHANNELS.OFFLINE_PLAYER_STATE, local);
  main.once('closed', () => {
    ipcMain.removeListener(IPC_CHANNELS.TRACK_INFO, online);
    ipcMain.removeListener(IPC_CHANNELS.OFFLINE_PLAYER_STATE, local);
  });
}

export function attachOfflinePlayback(win: BrowserWindow): void {
  offline = win;
  win.once('closed', () => {
    if (offline !== win) return;
    offline = null;
    delete states.offline;
    if (selected === 'offline') {
      selected = 'soundcloud';
      const current = states.soundcloud ?? normalize('soundcloud', {})!;
      for (const listener of listeners) listener(current);
    }
  });
}
