import { ipcMain, type BrowserWindow } from 'electron';
import { IPC_CHANNELS, emptyHistoryStats } from '../../shared/constants';
import { assertMainRenderer, safeSend } from './guard';
import { getHistoryFile, getStore } from './store';
import { subscribePlayback, type ActivePlayback } from '../playback';

export function historyPlaybackDelta(previous: ActivePlayback, current: ActivePlayback, elapsed: number): number {
  const delta = current.position - previous.position;
  return previous.isPlaying && elapsed >= 0 && elapsed <= 40 && delta > 0 &&
    delta <= elapsed * previous.playbackRate + 2 ? delta : 0;
}

export function setupHistoryIPC(mainWindow: BrowserWindow): void {
  const history = getHistoryFile();
  const store = getStore();
  let prior: { key: string; position: ActivePlayback; at: number; counted: boolean } | undefined;
  const off = subscribePlayback(snapshot => {
    if (store.get('history.enabled') === false) { prior = undefined; return; }
    if (!snapshot.title) { prior = undefined; return; }
    const key = `${snapshot.source}|${snapshot.trackId || snapshot.trackUrl || snapshot.artist + '|' + snapshot.title}`;
    const now = Date.now();
    const same = prior?.key === key ? prior : undefined;
    const restarted = same && same.position.duration > 0 && same.position.position >= same.position.duration - 2 && snapshot.position < 2;
    const delta = same && !restarted ? historyPlaybackDelta(same.position, snapshot, (now - same.at) / 1000) : 0;
    const counted = !restarted && !!same?.counted;
    const played = !counted && snapshot.isPlaying && snapshot.position > 0.25;
    prior = { key, position: snapshot, at: now, counted: counted || played };
    if (!played && !delta) return;
    history.record(played ? {
      title: snapshot.title, artist: snapshot.artist, artworkUrl: snapshot.artworkUrl, trackUrl: snapshot.trackUrl,
      timestamp: new Date(now).toISOString(), duration: snapshot.duration,
    } : undefined, delta, Number(store.get('history.maxTracks')));
    safeSend(mainWindow, IPC_CHANNELS.HISTORY_UPDATED, played);
  });
  mainWindow.once('closed', off);

  ipcMain.handle(IPC_CHANNELS.HISTORY_GET, (event) => {
    assertMainRenderer(event, mainWindow);
    return history.getTracks();
  });

  ipcMain.handle(IPC_CHANNELS.HISTORY_CLEAR, (event) => {
    assertMainRenderer(event, mainWindow);
    history.setTracks([]);
    // The panel statistics come from these lifetime counters, so clearing the
    // history has to reset them as well or the top numbers would linger.
    history.setStats(emptyHistoryStats() as unknown as Record<string, unknown>);
  });

  ipcMain.handle(IPC_CHANNELS.HISTORY_SEARCH, (event, query: string) => {
    assertMainRenderer(event, mainWindow);
    if (typeof query !== 'string' || query.length > 500) return [];
    const tracks = history.getTracks() as Array<{ title?: string; artist?: string } | null>;
    const q = query.toLowerCase();
    return tracks.filter(t => String(t?.title || '').toLowerCase().includes(q) || String(t?.artist || '').toLowerCase().includes(q));
  });
}
