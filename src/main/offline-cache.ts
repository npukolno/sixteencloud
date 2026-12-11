import { app, ipcMain, net, BrowserWindow } from 'electron';
import path from 'path';
import fs from 'fs';
import { createHash, randomBytes } from 'crypto';
import { IPC_CHANNELS } from '../shared/constants';
import { logInfo, logWarn } from './logger';
import { assertMainRenderer, getStore, resolveTrackStream, streamResponseToFile } from './ipc';
import { prepareAudioInput, runDownloadFfmpeg } from './ipc/downloader';
import { readFileHead } from './ipc/net';
import { isHlsPlaylistBuffer } from './ipc/validators';
import { isAllowedMediaUrl, isTrustedSoundCloudUrl } from '../shared/security';
import type { TrackInfo } from '../shared/types';
import { planEviction } from './offline-cache-policy';

export interface CachedTrack {
  trackId: string;
  title: string;
  artist: string;
  artworkUrl: string;
  duration: number;
  cachedAt: string;
  fileSize: number;
  pinned?: boolean;
}

export function getCachedTracks(): CachedTrack[] {
  const store = getStore();
  const value = store?.get('offlineCache.tracks');
  return Array.isArray(value) ? value.filter(track => typeof track?.trackId === 'string') as CachedTrack[] : [];
}

const CACHE_DIR_NAME = 'offline-cache';

function getCacheDir(): string {
  const baseDir = process.platform === 'linux' ? app.getPath('sessionData') : app.getPath('userData');
  const dir = path.join(baseDir, CACHE_DIR_NAME);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getCachedFilePath(trackId: string): string {
  return path.join(getCacheDir(), `${offlineMediaId(trackId)}.mp3`);
}

export function offlineMediaId(trackId: string): string {
  return createHash('sha256').update(trackId).digest('hex');
}

export function offlineMedia(id: string): { file: string; size: number; mime: string } | null {
  if (!/^[a-f0-9]{64}$/.test(id)) return null;
  const file = path.join(getCacheDir(), `${id}.mp3`);
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile() || !stat.size) return null;
    const head = readFileHead(file, 16);
    if (isHlsPlaylistBuffer(head)) return null;
    const signature = head.toString('ascii', 0, 4);
    const mime = signature === 'OggS' ? 'audio/ogg'
      : signature === 'RIFF' && head.toString('ascii', 8, 12) === 'WAVE' ? 'audio/wav'
      : signature === 'fLaC' ? 'audio/flac'
      : head.toString('ascii', 4, 8) === 'ftyp' ? 'audio/mp4' : 'audio/mpeg';
    return { file, size: stat.size, mime };
  } catch { return null; }
}

function reconcileCache(): void {
  const tracks = getCachedTracks();
  const dir = getCacheDir();
  const recovered = new Map(tracks.map(track => [track.trackId, track]));
  for (const name of fs.readdirSync(dir)) {
    if (!/^[a-f0-9]{64}\.mp3\.json$/.test(name)) continue;
    try {
      const file = path.join(dir, name);
      if (fs.statSync(file).size > 16_384) continue;
      const entry = JSON.parse(fs.readFileSync(file, 'utf8')) as CachedTrack;
      if (typeof entry.trackId !== 'string' || typeof entry.title !== 'string' ||
          offlineMediaId(entry.trackId) !== name.slice(0, 64)) continue;
      if (!recovered.has(entry.trackId)) recovered.set(entry.trackId, entry);
    } catch { /* an incomplete record can be recovered by saving the track again */ }
  }
  const available = [...recovered.values()].flatMap(track => {
    const media = offlineMedia(offlineMediaId(track.trackId));
    if (!media) return [];
    return [{ ...track, fileSize: media.size }];
  });
  if (available.length !== tracks.length ||
    available.some((track, index) => track.trackId !== tracks[index].trackId || track.fileSize !== tracks[index].fileSize)) {
    getStore().set('offlineCache.tracks', available);
  }
}

function removeCachedMedia(trackId: string): void {
  const file = getCachedFilePath(trackId);
  for (const candidate of [file + '.json', file]) {
    try { fs.unlinkSync(candidate); } catch { /* it may already be gone */ }
  }
}

export function setOfflinePinned(id: string, pinned: boolean): boolean {
  const tracks = getCachedTracks();
  const target = tracks.find(track => offlineMediaId(track.trackId) === id);
  if (!target) return false;
  const updated = { ...target, pinned };
  const file = getCachedFilePath(target.trackId) + '.json';
  try {
    fs.writeFileSync(file + '.tmp', JSON.stringify(updated), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  } catch (error) {
    try { fs.unlinkSync(file + '.tmp'); } catch { /* no staged metadata */ }
    throw error;
  }
  getStore().set('offlineCache.tracks', tracks.map(track => track === target ? updated : track));
  enforceSizeLimit();
  return true;
}

function getTotalCacheSize(): number {
  const tracks = getCachedTracks();
  return tracks.reduce((sum, t) => sum + (t.fileSize || 0), 0);
}

function enforceSizeLimit(): void {
  const store = getStore();
  if (!store) return;
  const maxBytes = ((store.get('offlineCache.maxSizeMB') as number) || 500) * 1024 * 1024;
  const { keep, evict } = planEviction(getCachedTracks(), maxBytes);
  if (evict.length === 0) return;
  for (const oldest of evict) {
    removeCachedMedia(oldest.trackId);
    logInfo(`[OfflineCache] Evicted (oldest first): ${oldest.title}`);
  }
  store.set('offlineCache.tracks', keep);
}

interface OfflineCacheRequest {
  trackId: string;
  title: string;
  artist: string;
  artworkUrl: string;
  duration: number;
  audioUrl: string;
}

type TrackMetadata = Omit<OfflineCacheRequest, 'audioUrl'>;
type CacheResult = { success: boolean; message?: string; error?: string };
const cacheJobs = new Map<string, { controller: AbortController; result: Promise<CacheResult> }>();

function isValidCacheRequest(data: OfflineCacheRequest): boolean {
  return !!data &&
    typeof data.trackId === 'string' && data.trackId.length > 0 && data.trackId.length <= 256 &&
    typeof data.title === 'string' && data.title.length <= 500 &&
    typeof data.artist === 'string' && data.artist.length <= 500 &&
    typeof data.audioUrl === 'string' && isAllowedMediaUrl(data.audioUrl) &&
    (!data.artworkUrl || isAllowedMediaUrl(data.artworkUrl));
}

export function cacheTrack(data: OfflineCacheRequest): Promise<CacheResult> {
  if (!isValidCacheRequest(data)) return Promise.reject(new Error('Invalid offline cache request'));
  return cacheOnce(data.trackId, async () => data);
}

export function cacheTrackFromUrl(trackUrl: string, track: TrackMetadata): Promise<CacheResult> {
  return cacheOnce(track.trackId, async (signal) => {
    const { audioUrl, trackData } = await resolveTrackStream(trackUrl, undefined, signal);
    const durationMs = Number((trackData as { duration?: unknown }).duration) || 0;
    return {
      ...track, audioUrl,
      title: track.title || String(trackData.title || '').slice(0, 500),
      artist: track.artist || String(trackData.user?.username || '').slice(0, 500),
      duration: track.duration || durationMs / 1000,
    };
  });
}

async function cacheOnce(trackId: string, resolve: (signal: AbortSignal) => Promise<OfflineCacheRequest>): Promise<CacheResult> {
  const current = cacheJobs.get(trackId);
  if (current) return current.result;
  if (getCachedTracks().some(track => track.trackId === trackId) && offlineMedia(offlineMediaId(trackId))) {
    return { success: true, message: 'Already cached' };
  }
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10 * 60_000)]);
  const result = (async () => {
    try { return await saveTrack(await resolve(signal), signal); }
    catch (err) {
      const error = (err as Error).message;
      logWarn('[OfflineCache] Cache failed:', error);
      return { success: false, error };
    } finally { cacheJobs.delete(trackId); }
  })();
  cacheJobs.set(trackId, { controller, result });
  return result;
}

async function saveTrack(data: OfflineCacheRequest, signal: AbortSignal): Promise<CacheResult> {
  const store = getStore();
  if (!store) throw new Error('Store not initialized');
  if (!isValidCacheRequest(data)) throw new Error('Invalid offline cache request');
  const filePath = getCachedFilePath(data.trackId);
  const tempFilePath = `${filePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  const converted = tempFilePath + '.mp3';
  const metadata = tempFilePath + '.json';

  try {
    const resp = await net.fetch(data.audioUrl, { signal });
    if (!resp.ok) throw new Error(`Download failed: ${resp.status}`);

    // Do not download a file that can never fit in the configured cache.
    const configuredLimitMB = Number(store.get('offlineCache.maxSizeMB')) || 500;
    const cacheLimitBytes = Math.max(50, Math.min(2048, configuredLimitMB)) * 1024 * 1024;
    const limit = Math.min(500 * 1024 * 1024, cacheLimitBytes);
    let fileSize = await streamResponseToFile(resp, tempFilePath, limit);
    let staged = tempFilePath;
    if (isHlsPlaylistBuffer(readFileHead(tempFilePath, 16))) {
      const input = await prepareAudioInput(tempFilePath, resp.url || data.audioUrl, { maxBytes: limit, signal });
      try {
        await runDownloadFfmpeg([
          '-v', 'error', '-nostdin', ...input.args,
          '-map', '0:a:0', '-c:a', 'libmp3lame', '-b:a', '128k', '-fs', String(limit), '-n', converted,
        ], signal);
      } finally {
        input.cleanup();
      }
      fileSize = fs.statSync(converted).size;
      staged = converted;
    }
    const currentLimit = (Number(store.get('offlineCache.maxSizeMB')) || 500) * 1024 * 1024;
    const pinnedSize = getCachedTracks().filter(track => track.pinned && track.trackId !== data.trackId).reduce((n, track) => n + track.fileSize, 0);
    if (fileSize <= 0 || pinnedSize + fileSize > currentLimit || (staged === converted && fileSize >= limit)) throw new Error('Audio is empty or exceeds the space available in the cache');
    const entry: CachedTrack = {
      trackId: data.trackId,
      title: data.title,
      artist: data.artist,
      artworkUrl: data.artworkUrl,
      duration: Number.isFinite(data.duration) ? Math.max(0, data.duration) : 0,
      cachedAt: new Date().toISOString(),
      fileSize,
    };
    signal.throwIfAborted();
    fs.writeFileSync(metadata, JSON.stringify(entry), { flag: 'wx' });
    fs.renameSync(metadata, filePath + '.json');
    fs.renameSync(staged, filePath);
    const updatedTracks = [...getCachedTracks().filter(track => track.trackId !== data.trackId), entry];
    store.set('offlineCache.tracks', updatedTracks);

    enforceSizeLimit();

    logInfo(`[OfflineCache] Cached: ${data.artist} - ${data.title} (${(fileSize / 1024 / 1024).toFixed(1)}MB)`);
    return { success: true };
  } finally {
    for (const file of [tempFilePath, converted, metadata]) {
      try { fs.unlinkSync(file); } catch { /* absent or already moved */ }
    }
  }
}

/** Derive a stable track id from a SoundCloud page URL. */
function trackIdFromUrl(trackUrl: string): string {
  try {
    return new URL(trackUrl).pathname.replace(/^\/+/, '').slice(0, 256);
  } catch {
    return '';
  }
}

export function setupOfflineCache(_win: BrowserWindow): void {
  try { reconcileCache(); enforceSizeLimit(); }
  catch (err) { logWarn('[OfflineCache] Could not reconcile the cache:', String(err)); }
  getStore()?.onDidChange?.('offlineCache', (next, previous) => {
    if (next?.maxSizeMB !== previous?.maxSizeMB) enforceSizeLimit();
  });
  // Cache a track
  ipcMain.handle(IPC_CHANNELS.OFFLINE_CACHE_TRACK, async (event, data: OfflineCacheRequest) => {
    assertMainRenderer(event, _win);
    return cacheTrack(data);
  });

  // Remove from cache
  ipcMain.handle(IPC_CHANNELS.OFFLINE_CACHE_REMOVE, async (event, trackId: string) => {
    assertMainRenderer(event, _win);
    if (typeof trackId !== 'string' || trackId.length > 256) return;
    const store = getStore();
    if (!store) return;

    cacheJobs.get(trackId)?.controller.abort();
    const tracks = getCachedTracks();
    store.set('offlineCache.tracks', tracks.filter(t => t.trackId !== trackId));

    removeCachedMedia(trackId);
    logInfo(`[OfflineCache] Removed: ${trackId}`);
  });

  // List cached tracks
  ipcMain.handle(IPC_CHANNELS.OFFLINE_CACHE_LIST, async (event) => {
    assertMainRenderer(event, _win);
    const store = getStore();
    if (!store) return [];
    return getCachedTracks();
  });

  // Clear all
  ipcMain.handle(IPC_CHANNELS.OFFLINE_CACHE_CLEAR, async (event) => {
    assertMainRenderer(event, _win);
    const store = getStore();
    if (!store) return;

    for (const job of cacheJobs.values()) job.controller.abort();
    const tracks = getCachedTracks();
    for (const t of tracks) {
      removeCachedMedia(t.trackId);
    }
    store.set('offlineCache.tracks', []);
    logInfo('[OfflineCache] Cleared all');
  });

  // Status
  ipcMain.handle(IPC_CHANNELS.OFFLINE_CACHE_STATUS, async (event) => {
    assertMainRenderer(event, _win);
    const store = getStore();
    if (!store) return { count: 0, sizeMB: 0, maxSizeMB: 500 };

    const tracks = getCachedTracks();
    const totalSize = getTotalCacheSize();
    return {
      count: tracks.length,
      sizeMB: Math.round(totalSize / 1024 / 1024 * 10) / 10,
      maxSizeMB: (store.get('offlineCache.maxSizeMB') as number) || 500,
    };
  });

  // Auto-cache tracks as they play. The renderer polls track info every few
  // seconds, so dedupe by track id and skip anything already on disk.
  let lastAutoCacheId = '';
  ipcMain.on(IPC_CHANNELS.TRACK_INFO, (event, rawInfo: TrackInfo) => {
    try { assertMainRenderer(event, _win); } catch { return; }
    if (!rawInfo || typeof rawInfo !== 'object') return;
    const store = getStore();
    if (!store) return;
    if (!store.get('offlineCache.enabled') || !store.get('offlineCache.autoCache')) return;
    if (rawInfo.isPlaying !== true) return;

    const trackUrl = typeof rawInfo.trackUrl === 'string' ? rawInfo.trackUrl : '';
    if (!isTrustedSoundCloudUrl(trackUrl)) return;
    const trackId = (typeof rawInfo.trackId === 'string' && rawInfo.trackId)
      ? rawInfo.trackId
      : trackIdFromUrl(trackUrl);
    if (!trackId || trackId.length > 256 || trackId === lastAutoCacheId) return;

    lastAutoCacheId = trackId;
    void cacheTrackFromUrl(trackUrl, {
      trackId,
      title: typeof rawInfo.title === 'string' ? rawInfo.title.slice(0, 500) : '',
      artist: typeof rawInfo.artist === 'string' ? rawInfo.artist.slice(0, 500) : '',
      artworkUrl: typeof rawInfo.artworkUrl === 'string' && isAllowedMediaUrl(rawInfo.artworkUrl) ? rawInfo.artworkUrl : '',
      duration: typeof rawInfo.duration === 'number' ? rawInfo.duration : 0,
    }).catch(err => logWarn('[OfflineCache] Auto-cache failed:', String(err)));
  });
}
