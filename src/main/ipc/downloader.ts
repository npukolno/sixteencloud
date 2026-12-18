import { app, dialog, ipcMain, session, type BrowserWindow } from 'electron';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { execFile } from 'child_process';
import type { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { ZipFile } from 'yazl';
import { IPC_CHANNELS, SOUNDCLOUD_API_V2 } from '../../shared/constants';
import type { DownloadRequest } from '../../shared/types';
import { isAllowedMediaUrl, isTrustedSoundCloudUrl } from '../../shared/security';
import { logInfo, logWarn } from '../logger';
import { assertMainRenderer, safeSend } from './guard';
import { eFetch, readFileHead, readResponseBuffer, streamResponseToFile } from './net';
import {
  resolveTrackStream, resolveTrackStreamById, scApiFetch, scResolve, soundCloudStatusError, storedOAuthToken, withClientId,
  type ResolvedTrackStream, type ScTrackData,
} from './soundcloud-api';
import { getStore } from './store';
import { coverArtUrl, escapeFfmpegMeta, isHlsPlaylistBuffer, safeFileName, validateDownloadRequest } from './validators';
import { localHlsInputArgs, localizeHls } from '../hls-local';
import { findOnPath } from '../exec-path';

const MAX_AUDIO_BYTES = 500 * 1024 * 1024;
const MAX_COVER_BYTES = 20 * 1024 * 1024;
const PLAYLIST_CONCURRENCY = 3;
const LIKES_PAGE_LIMIT = 50; // pages of 200 = 10k likes

type Quality = DownloadRequest['quality'];

// Converting needs a real ffmpeg. The bundled ffmpeg-static binary can be
// missing or built for another platform, so fall back to a system ffmpeg
// before giving up on the download. Empty when there is none on Windows.
export function resolveFfmpegPath(): string {
  let staticPath = '';
  try {
    staticPath = (require('ffmpeg-static') as string) || '';
  } catch { /* ffmpeg-static not installed */ }
  const candidates = [process.env.SIXTEENCLOUD_FFMPEG, staticPath, '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg']
    .filter((c): c is string => !!c);
  // Electron's fs sees files inside app.asar, but lyricsync uses spawn and needs
  // the real executable that electron-builder unpacks alongside the archive.
  const appPath = app.getAppPath();
  for (const candidate of candidates) {
    const executable = appPath.endsWith('.asar') && candidate.startsWith(appPath + path.sep)
      ? `${appPath}.unpacked${candidate.slice(appPath.length)}`
      : candidate;
    try { if (fs.existsSync(executable)) return executable; } catch { /* try next */ }
  }
  // Never a bare name on Windows: its search would try the current directory first.
  return findOnPath('ffmpeg') || (process.platform === 'win32' ? '' : 'ffmpeg');
}

/** The folder downloads really go to: the chosen one, else <system Music folder>/SixteenCloud. */
function resolveOutputDir(): string {
  return (getStore().get('downloader.outputDir') || path.join(app.getPath('music'), 'SixteenCloud')) as string;
}

function defaultOutputDir(): string {
  const dir = resolveOutputDir();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function configuredQuality(): Quality {
  const q = getStore().get('downloader.quality');
  return q === 'original' ? q : '128';
}

function unlinkQuiet(file: string | null): void {
  if (!file) return;
  try { fs.unlinkSync(file); } catch { /* already gone */ }
}

export function runDownloadFfmpeg(args: string[], signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(resolveFfmpegPath(), args, { maxBuffer: 8 * 1024 * 1024, signal, windowsHide: true }, (error, _stdout, stderr) => {
      if (!error) { resolve(); return; }
      const detail = String(stderr || '').trim().split('\n').slice(-3).join(' | ');
      reject(Object.assign(error, { message: detail ? `${error.message}: ${detail}` : error.message }));
    });
  });
}

async function fetchMediaToFile(url: string, file: string, maxBytes: number, signal?: AbortSignal): Promise<number> {
  const resp = await eFetch(url, { signal });
  if (!resp.ok) throw soundCloudStatusError(resp.status);
  return streamResponseToFile(resp, file, maxBytes);
}

async function fetchMediaText(url: string, maxBytes: number, signal?: AbortSignal): Promise<string> {
  const resp = await eFetch(url, { signal });
  if (!resp.ok) throw soundCloudStatusError(resp.status);
  return (await readResponseBuffer(resp, maxBytes)).toString('utf8');
}

export interface AudioInput {
  /** ffmpeg arguments that read the audio. */
  args: string[];
  /** Remove the downloaded HLS segments; call once ffmpeg is done. */
  cleanup: () => void;
}

/**
 * ffmpeg input for a fetched stream. An HLS playlist is first made local:
 * its segments come through the app session like every other request (DoH,
 * anti-DPI, geo proxy) and ffmpeg reads only those files.
 */
export async function prepareAudioInput(file: string, url: string, opts: {
  maxBytes: number;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}): Promise<AudioInput> {
  if (!isHlsPlaylistBuffer(readFileHead(file, 16))) return { args: ['-protocol_whitelist', 'file', '-i', file], cleanup: () => {} };
  if (!isAllowedMediaUrl(url)) throw new Error('Invalid HLS stream URL');
  const dir = fs.mkdtempSync(path.join(app.getPath('temp'), 'sixteencloud-hls-'));
  const cleanup = () => {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { logWarn('[HLS] could not remove', dir, String(e)); }
  };
  try {
    const playlist = await localizeHls({
      playlist: fs.readFileSync(file, 'utf8'), playlistUrl: url, dir,
      fetchToFile: fetchMediaToFile, fetchText: fetchMediaText,
      maxBytes: opts.maxBytes, signal: opts.signal, onProgress: opts.onProgress,
    });
    return { args: localHlsInputArgs(playlist), cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/** Publish a finished file without replacing an existing file, even on a concurrent download. */
export function publishDownload(staged: string, dir: string, base: string, extension = '.mp3'): string {
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? '' : ` (${number})`;
    const destination = path.join(dir, `${base}${suffix}${extension}`);
    try {
      try { fs.linkSync(staged, destination); }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== 'ENOTSUP' && code !== 'EPERM' && code !== 'EOPNOTSUPP') throw error;
        fs.copyFileSync(staged, destination, fs.constants.COPYFILE_EXCL);
      }
      return destination;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
}

export async function publishPlaylist(files: string[], dir: string, base: string): Promise<string> {
  const staged = path.join(dir, `.${base}.${crypto.randomUUID()}.part`);
  const zip = new ZipFile();
  try {
    for (const file of files) zip.addFile(file, path.basename(file), { compress: false });
    const input = zip.outputStream as Readable;
    const written = pipeline(input, fs.createWriteStream(staged, { flags: 'wx' }));
    zip.on('error', error => input.destroy(error));
    zip.end();
    await written;
    return publishDownload(staged, dir, base, '.zip');
  } finally {
    unlinkQuiet(staged);
  }
}

export function sourceAudioExtension(head: Buffer): string | null {
  const marker = head.toString('ascii', 0, 4);
  if (marker === 'OggS') return '.ogg';
  if (marker === 'fLaC') return '.flac';
  if (marker === 'RIFF' && head.toString('ascii', 8, 12) === 'WAVE') return '.wav';
  if (head.toString('ascii', 4, 8) === 'ftyp') return '.m4a';
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return '.aac';
  if (marker.startsWith('ID3') || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0)) return '.mp3';
  return null;
}

export interface ConvertOptions {
  request: DownloadRequest;
  outputDir: string;
  /** File name without extension; defaults to "artist - title". */
  baseName?: string;
  /** Skip /resolve when the caller already has the stream. */
  resolved?: ResolvedTrackStream;
  token?: string;
  signal?: AbortSignal;
  onStage?: (percent: number, status: 'downloading' | 'converting' | 'tagging') => void;
}

/**
 * Fetch one track and save the source audio or a tagged MP3 with cover art.
 * Audio is streamed to disk.
 * HLS-only tracks need ffmpeg; progressive MP3 bytes are saved as they are
 * when ffmpeg is unavailable or fails.
 */
export async function downloadAndConvertTrack(opts: ConvertOptions): Promise<string> {
  const { request, outputDir } = opts;
  const timeout = AbortSignal.timeout(10 * 60_000);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout;
  const onStage = opts.onStage || (() => {});
  const token = opts.token ?? storedOAuthToken();
  const baseName = opts.baseName || safeFileName(`${request.artist} - ${request.title}`);
  const nonce = crypto.randomBytes(4).toString('hex');
  const tempFile = path.join(outputDir, `${baseName}.${nonce}.tmp`);
  const original = request.quality === 'original';
  const extension = original ? '.mka' : '.mp3';
  const converted = path.join(outputDir, `${baseName}.${nonce}.partial${extension}`);
  let coverFile: string | null = null;
  let input: AudioInput | null = null;

  onStage(10, 'downloading');
  const { audioUrl, trackData } = opts.resolved || await resolveTrackStream(request.trackUrl, token, signal);
  onStage(30, 'downloading');

  try {
    const audioResp = await eFetch(audioUrl, { signal });
    if (!audioResp.ok) throw soundCloudStatusError(audioResp.status);
    await streamResponseToFile(audioResp, tempFile, MAX_AUDIO_BYTES);
    // SoundCloud serves HLS-only for many tracks: then the fetched bytes are
    // an m3u8 playlist, and prepareAudioInput fetches its segments.
    const head = readFileHead(tempFile, 16);
    const isHls = isHlsPlaylistBuffer(head);
    const inputExtension = isHls ? null : sourceAudioExtension(head);
    if (original && inputExtension) {
      signal.throwIfAborted();
      return publishDownload(tempFile, outputDir, baseName, inputExtension);
    }
    input = await prepareAudioInput(tempFile, audioResp.url || audioUrl, {
      maxBytes: MAX_AUDIO_BYTES, signal,
      onProgress: (done, total) => onStage(30 + Math.round((40 * done) / total), 'downloading'),
    });
    onStage(70, 'converting');

    if (!original && request.artworkUrl) {
      try {
        const coverSignal = AbortSignal.timeout(5000);
        const coverResp = await eFetch(coverArtUrl(request.artworkUrl), { signal: signal ? AbortSignal.any([coverSignal, signal]) : coverSignal });
        if (coverResp.ok) {
          const candidate = path.join(outputDir, `${baseName}.${nonce}.cover.jpg`);
          fs.writeFileSync(candidate, await readResponseBuffer(coverResp, MAX_COVER_BYTES));
          coverFile = candidate;
        }
      } catch { /* no cover, keep going */ }
    }

    signal?.throwIfAborted();
    const args = ['-hide_banner', '-nostats', '-nostdin', '-loglevel', 'error', ...input.args];
    if (coverFile) args.push('-i', coverFile, '-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v:0', 'attached_pic');
    const year = String(trackData.release_date || trackData.created_at || '').substring(0, 4);
    if (original) args.push('-map', '0:a:0', '-c:a', 'copy');
    else args.push('-c:a', 'libmp3lame', '-b:a', `${request.quality}k`, '-id3v2_version', '3');
    args.push(
      '-metadata', `title=${escapeFfmpegMeta(request.title)}`,
      '-metadata', `artist=${escapeFfmpegMeta(request.artist)}`,
      '-metadata', `album=${escapeFfmpegMeta(request.album || request.artist)}`,
    );
    if (trackData.genre) args.push('-metadata', `genre=${escapeFfmpegMeta(trackData.genre)}`);
    if (year) args.push('-metadata', `date=${year}`);
    if (request.trackNumber) args.push('-metadata', `track=${request.trackNumber}`);
    args.push('-n', converted);

    let staged = converted;
    try {
      await runDownloadFfmpeg(args, signal);
    } catch (err: any) {
      signal?.throwIfAborted();
      if (inputExtension !== '.mp3' || original || request.quality === '320') {
        throw new Error(`Could not convert this track: ${err?.message || err}`);
      }
      logWarn(`[Downloader] ffmpeg failed (${err?.code || err?.message}), saving the original stream untagged`);
      staged = tempFile;
    }
    signal?.throwIfAborted();
    onStage(95, 'tagging');
    return publishDownload(staged, outputDir, baseName, extension);
  } finally {
    input?.cleanup();
    unlinkQuiet(tempFile);
    unlinkQuiet(converted);
    unlinkQuiet(coverFile);
  }
}

/** Run tasks with at most `limit` in flight. */
async function runPool<T>(items: T[], limit: number, worker: (item: T, index: number) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      await worker(items[index], index);
    }
  });
  await Promise.all(lanes);
}

/** Append " (2)", " (3)"... so two tracks with the same name do not clobber each other. */
function uniqueNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const key = name.toLowerCase();
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    return n === 1 ? name : `${name} (${n})`;
  });
}

interface LikesPage {
  collection?: Array<{ track?: { permalink_url?: string; title?: string; user?: { username?: string }; artwork_url?: string | null } }>;
  next_href?: string | null;
}

/** Validate a SoundCloud `next_href` and give it our current client_id. */
function nextPageUrl(nextHref: unknown): ((cid: string) => string) | null {
  if (typeof nextHref !== 'string' || !isTrustedSoundCloudUrl(nextHref)) return null;
  const url = new URL(nextHref);
  url.searchParams.delete('client_id');
  const base = url.toString();
  return (cid) => withClientId(base, cid);
}

type PlaylistTrack = ScTrackData & { id: number };
interface PlaylistData { id?: number; title?: string; secret_token?: string; track_count?: number; tracks?: PlaylistTrack[] }

export function setupDownloaderIPC(mainWindow: BrowserWindow): void {
  const store = getStore();

  function finishDownload(request: DownloadRequest, outputFile: string): void {
    const history = (store.get('downloader.history') || []) as Array<{ title: string; artist: string; date: string; path: string }>;
    history.push({ title: request.title, artist: request.artist, date: new Date().toISOString().split('T')[0], path: outputFile });
    store.set('downloader.history', history);
    safeSend(mainWindow, IPC_CHANNELS.DOWNLOAD_PROGRESS, { trackId: request.trackId, percent: 100, status: 'complete' });
    safeSend(mainWindow, IPC_CHANNELS.DOWNLOAD_COMPLETE, { trackId: request.trackId, filePath: outputFile });
  }

  async function downloadSingle(request: DownloadRequest, signal?: AbortSignal): Promise<void> {
    const outputFile = await downloadAndConvertTrack({
      request,
      outputDir: defaultOutputDir(),
      signal,
      onStage: (percent, status) => safeSend(mainWindow, IPC_CHANNELS.DOWNLOAD_PROGRESS, { trackId: request.trackId, percent, status }),
    });
    finishDownload(request, outputFile);
  }

  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_TRACK, async (event, rawRequest: unknown) => {
    assertMainRenderer(event, mainWindow);
    try {
      await downloadSingle(validateDownloadRequest(rawRequest));
    } catch (err) {
      const trackId = rawRequest && typeof rawRequest === 'object' && 'trackId' in rawRequest
        ? String((rawRequest as { trackId?: unknown }).trackId || '') : '';
      safeSend(mainWindow, IPC_CHANNELS.DOWNLOAD_COMPLETE, { trackId, error: String(err) });
    }
  });

  // Canonical track metadata for the downloader panel: the modern track page
  // has no static title markup, so the panel asks the API instead.
  ipcMain.handle(IPC_CHANNELS.DOWNLOADER_RESOLVE, async (event, trackUrl: unknown) => {
    assertMainRenderer(event, mainWindow);
    if (typeof trackUrl !== 'string' || !isTrustedSoundCloudUrl(trackUrl)) throw new Error('Invalid track URL');
    const { resp, data } = await scResolve<ScTrackData>(trackUrl);
    if (!resp.ok || !data) throw soundCloudStatusError(resp.status);
    return {
      id: typeof data.id === 'number' ? data.id : null,
      title: typeof data.title === 'string' ? data.title : '',
      artist: data.user && typeof data.user.username === 'string' ? data.user.username : '',
      artworkUrl: typeof data.artwork_url === 'string' ? data.artwork_url : '',
      genre: data.genre || '',
      year: String(data.release_date || data.created_at || '').substring(0, 4),
    };
  });

  // --- Queue -----------------------------------------------------------------
  interface QueueItem { request: DownloadRequest; status: 'pending' | 'downloading' | 'done' | 'error' | 'cancelled'; error?: string }
  const downloadQueue: QueueItem[] = [];
  const queueFile = path.join(app.getPath('userData'), 'download-queue.json');
  const queueLimit = 10_000;
  let queuePaused = false;
  let active: { item: QueueItem; controller: AbortController } | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let closing = false;

  try {
    const data = JSON.parse(fs.readFileSync(queueFile, 'utf8'));
    queuePaused = data.paused === true;
    const seen = new Set<string>();
    for (const item of Array.isArray(data.items) ? data.items.slice(0, queueLimit) : []) {
      try {
        const request = validateDownloadRequest(item.request);
        if (seen.has(request.trackId)) continue;
        seen.add(request.trackId);
        const status = item.status === 'error' || item.status === 'cancelled' ? item.status : 'pending';
        downloadQueue.push({ request, status, error: typeof item.error === 'string' ? item.error.slice(0, 1000) : undefined });
      } catch { /* skip an invalid saved entry */ }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') logWarn('[Downloader] Queue restore failed:', String(err));
  }

  function flushQueue(): void {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = undefined;
    const temp = queueFile + '.tmp';
    try {
      fs.writeFileSync(temp, JSON.stringify({ paused: queuePaused, items: downloadQueue.filter(q => q.status !== 'done') }), { mode: 0o600 });
      fs.renameSync(temp, queueFile);
    } catch (err) {
      unlinkQuiet(temp);
      logWarn('[Downloader] Queue save failed:', String(err));
    }
  }

  const queueState = () => ({
      items: downloadQueue.map(q => ({ trackId: q.request.trackId, title: q.request.title, artist: q.request.artist, status: q.status, error: q.error })),
      paused: queuePaused,
  });

  function sendQueueState(): void {
    if (!saveTimer && !closing) saveTimer = setTimeout(flushQueue, 150);
    safeSend(mainWindow, IPC_CHANNELS.DOWNLOAD_QUEUE_STATE, queueState());
  }

  function enqueue(request: DownloadRequest): boolean {
    const existing = downloadQueue.find(q => q.request.trackId === request.trackId);
    if (existing) {
      if (existing.status === 'pending' || existing === active?.item) return false;
      Object.assign(existing, { request, status: 'pending', error: undefined });
    } else {
      if (downloadQueue.length >= queueLimit) {
        const done = downloadQueue.findIndex(q => q.status === 'done');
        if (done === -1) return false;
        downloadQueue.splice(done, 1);
      }
      downloadQueue.push({ request, status: 'pending' });
    }
    return true;
  }

  async function processQueue(): Promise<void> {
    if (active || queuePaused || closing) return;
    const next = downloadQueue.find(q => q.status === 'pending');
    if (!next) return;
    const controller = new AbortController();
    active = { item: next, controller };
    next.status = 'downloading';
    sendQueueState();
    try {
      await downloadSingle(next.request, controller.signal);
      next.status = 'done';
    } catch (err) {
      if (controller.signal.aborted) {
        next.status = closing ? 'pending' : 'cancelled';
      } else {
        logWarn(`[Downloader] Queue item failed: ${err}`);
        next.status = 'error';
        next.error = String((err as Error)?.message || err).slice(0, 1000);
      }
    } finally {
      active = null;
      sendQueueState();
      void processQueue();
    }
  }

  app.once('will-quit', () => {
    closing = true;
    active?.controller.abort();
    flushQueue();
  });
  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_QUEUE_GET, (event) => {
    assertMainRenderer(event, mainWindow);
    return queueState();
  });
  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_QUEUE_CANCEL, (event, trackId: unknown) => {
    assertMainRenderer(event, mainWindow);
    if (active && active.item.request.trackId === trackId) active.controller.abort();
  });
  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_QUEUE_RETRY, (event, trackId: unknown) => {
    assertMainRenderer(event, mainWindow);
    const item = downloadQueue.find(q => q.request.trackId === trackId);
    if (!item || (item.status !== 'error' && item.status !== 'cancelled')) return;
    item.status = 'pending';
    item.error = undefined;
    sendQueueState();
    void processQueue();
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_QUEUE_ADD, async (event, rawRequest: unknown) => {
    assertMainRenderer(event, mainWindow);
    if (!enqueue(validateDownloadRequest(rawRequest))) return;
    sendQueueState();
    void processQueue();
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_QUEUE_REMOVE, async (event, trackId: string) => {
    assertMainRenderer(event, mainWindow);
    if (typeof trackId !== 'string' || trackId.length > 256) return;
    const idx = downloadQueue.findIndex(q => q.request.trackId === trackId);
    if (idx !== -1 && downloadQueue[idx] !== active?.item) {
      downloadQueue.splice(idx, 1);
      sendQueueState();
    }
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_QUEUE_PAUSE, async (event) => {
    assertMainRenderer(event, mainWindow);
    queuePaused = true;
    sendQueueState();
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_QUEUE_RESUME, async (event) => {
    assertMainRenderer(event, mainWindow);
    queuePaused = false;
    sendQueueState();
    void processQueue();
  });
  void processQueue();

  // Every liked track goes into the queue; SoundCloud pages likes via next_href.
  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_LIKED, async (event) => {
    assertMainRenderer(event, mainWindow);
    const token = storedOAuthToken();
    if (!token) throw new Error('auth: OAuth token required');
    const quality = configuredQuality();
    let pageUrl: ((cid: string) => string) | null = (cid) => `${SOUNDCLOUD_API_V2}/me/likes?limit=200&offset=0&client_id=${cid}`;
    let added = 0;
    for (let page = 0; pageUrl && page < LIKES_PAGE_LIMIT; page++) {
      const resp = await scApiFetch(pageUrl, token);
      if (!resp.ok) {
        if (page === 0) throw soundCloudStatusError(resp.status);
        logWarn(`[Downloader] Likes page ${page + 1} failed (${resp.status}), stopping`);
        break;
      }
      const data = await resp.json() as LikesPage;
      for (const item of data.collection || []) {
        const track = item.track;
        if (!track?.permalink_url || !isTrustedSoundCloudUrl(track.permalink_url)) continue;
        const ok = enqueue({
          trackUrl: track.permalink_url,
          trackId: track.permalink_url.replace('https://soundcloud.com/', ''),
          title: track.title || 'Unknown',
          artist: track.user?.username || 'Unknown',
          artworkUrl: track.artwork_url || '',
          quality,
        });
        if (ok) added++;
      }
      pageUrl = nextPageUrl(data.next_href);
    }
    logInfo(`[Downloader] Queued ${added} liked tracks`);
    sendQueueState();
    if (added > 0) void processQueue();
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_GET_DIR, (event) => {
    assertMainRenderer(event, mainWindow);
    return resolveOutputDir();
  });

  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_SET_DIR, async (event) => {
    assertMainRenderer(event, mainWindow);
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openDirectory'], title: 'Select download directory', defaultPath: resolveOutputDir(),
    });
    if (!result.canceled && result.filePaths.length > 0) {
      store.set('downloader.outputDir', result.filePaths[0]);
      return result.filePaths[0];
    }
    return resolveOutputDir();
  });

  // --- Playlist → zip ----------------------------------------------------------
  /** OAuth token: stored one, else what the page passed, else the session cookie. */
  async function playlistToken(pageToken?: string): Promise<string> {
    const stored = storedOAuthToken();
    if (stored) return stored;
    if (pageToken) return pageToken;
    try {
      const cookies = await session.defaultSession.cookies.get({ url: 'https://soundcloud.com', name: 'oauth_token' });
      if (cookies.length > 0) return cookies[0].value;
    } catch { /* no cookie jar access */ }
    return '';
  }

  /** Private playlists 404 through /resolve; the open page still has them in its hydration data. */
  async function playlistFromPage(playlistUrl: string, token: string): Promise<PlaylistData | null> {
    if (mainWindow.isDestroyed()) return null;
    const current = mainWindow.webContents.getURL();
    if (!isTrustedSoundCloudUrl(current)) return null;
    const pagePath = (url: string) => new URL(url).pathname.replace(/\/+$/, '');
    if (pagePath(current) !== pagePath(playlistUrl)) return null;
    const pageData = await mainWindow.webContents.executeJavaScript(`
      (function() {
        try {
          var el = document.querySelector('#__sc_hydration');
          if (el) {
            var data = JSON.parse(el.textContent || '[]');
            var pl = data.find(function(e) { return e.hydratable === 'playlist'; });
            if (pl && pl.data) return JSON.stringify(pl.data);
          }
        } catch (e) {}
        return null;
      })();
    `).catch(() => null);
    if (typeof pageData !== 'string') return null;
    let playlist = JSON.parse(pageData) as PlaylistData;
    logInfo(`[Playlist] From page hydration: ${(playlist.tracks || []).length} tracks, secret token: ${playlist.secret_token ? 'yes' : 'no'}`);
    if (typeof playlist.secret_token === 'string' && Number.isSafeInteger(playlist.id)) {
      const resp = await scApiFetch(
        (cid) => `${SOUNDCLOUD_API_V2}/playlists/${playlist.id}?secret_token=${encodeURIComponent(playlist.secret_token!)}&client_id=${cid}`,
        token,
      );
      if (resp.ok) playlist = await resp.json() as PlaylistData;
    }
    return playlist;
  }

  /** Large playlists come back with "mini" tracks (id only); fill them in 50 at a time. */
  async function hydrateMiniTracks(tracks: PlaylistTrack[], token: string): Promise<void> {
    const mini = tracks.filter(t => !t.title);
    for (let b = 0; b < mini.length; b += 50) {
      const batch = mini.slice(b, b + 50);
      try {
        const resp = await scApiFetch((cid) => `${SOUNDCLOUD_API_V2}/tracks?ids=${batch.map(t => t.id).join(',')}&client_id=${cid}`, token);
        if (!resp.ok) { logInfo(`[Playlist] Track batch ${b / 50 + 1} answered ${resp.status}`); continue; }
        const full = new Map((await resp.json() as PlaylistTrack[]).map(ft => [ft.id, ft]));
        for (const t of batch) { const f = full.get(t.id); if (f) Object.assign(t, f); }
      } catch (e: any) {
        logInfo(`[Playlist] Track batch fetch failed: ${e?.message}`);
      }
    }
  }

  const failedPlaylists = new Map<string, Set<number>>();
  const activePlaylists = new Set<string>();
  ipcMain.handle(IPC_CHANNELS.DOWNLOAD_PLAYLIST, async (event, playlistUrl: string, pageToken?: string, retry = false) => {
    assertMainRenderer(event, mainWindow);
    if (typeof playlistUrl !== 'string' || playlistUrl.length > 2048 || !isTrustedSoundCloudUrl(playlistUrl)) {
      throw new Error('Playlist URL must be an HTTPS SoundCloud URL');
    }
    if (pageToken !== undefined && (typeof pageToken !== 'string' || pageToken.length > 4096)) throw new Error('Invalid page token');
    if (typeof retry !== 'boolean') throw new Error('Invalid playlist action');
    const failedIds = retry ? failedPlaylists.get(playlistUrl) : undefined;
    if (retry && !failedIds) throw new Error('No failed tracks to retry');
    if (activePlaylists.has(playlistUrl)) return;
    activePlaylists.add(playlistUrl);
    logInfo('[Playlist] Starting playlist download');

    let tempDir: string | null = null;
    try {
      const token = await playlistToken(pageToken);
      logInfo(`[Playlist] OAuth token available: ${token ? 'yes' : 'no'}`);

      const { resp, data } = await scResolve<PlaylistData>(playlistUrl, token);
      let playlist = data;
      if (!resp.ok) {
        if (![401, 403, 404, 410].includes(resp.status)) throw soundCloudStatusError(resp.status);
        logInfo(`[Playlist] Resolve failed (${resp.status}), trying page hydration...`);
        playlist = await playlistFromPage(playlistUrl, token).catch((e: any) => { logInfo(`[Playlist] Page extraction failed: ${e?.message}`); return null; });
        if (!playlist) throw soundCloudStatusError(resp.status);
      }
      if (!playlist) throw new Error('Resolve returned no playlist');

      const entries = Array.isArray(playlist.tracks) ? playlist.tracks : [];
      const slots = entries.flatMap((track, index) => track && Number.isSafeInteger(track.id) && track.id > 0 &&
        (!failedIds || failedIds.has(track.id)) ? [{ track, number: index + 1 }] : []);
      const tracks = slots.map(({ track }) => track);
      logInfo(`[Playlist] Resolved ${tracks.length} tracks (track_count: ${playlist.track_count ?? '?'})`);
      await hydrateMiniTracks(tracks, token);

      const outputDir = defaultOutputDir();
      const playlistName = safeFileName(playlist.title || 'playlist', 100);
      tempDir = fs.mkdtempSync(path.join(outputDir, '.sixteencloud-playlist-'));

      const quality = configuredQuality();
      const album = playlist.title || 'SoundCloud';
      const requests: DownloadRequest[] = tracks.map((track, i) => ({
        trackUrl: track.permalink_url || `https://soundcloud.com/track/${track.id}`,
        trackId: String(track.id),
        title: track.title || `Track ${slots[i].number}`,
        artist: track.user?.username || 'Unknown',
        artworkUrl: track.artwork_url || '',
        quality,
        album,
        trackNumber: slots[i].number,
      }));
      const names = uniqueNames(requests.map(r => safeFileName(`${r.artist} - ${r.title}`)));
      const results: Array<string | null> = new Array(tracks.length).fill(null);
      let completed = 0;
      const failures: Array<{ id: number; title: string; detail: string }> = [];

      const progress = (i: number, percent: number, status: string, extra: Record<string, unknown> = {}) => {
        safeSend(mainWindow, IPC_CHANNELS.DOWNLOAD_PROGRESS, {
          trackId: 'playlist-' + tracks[i].id, percent, status,
          playlistIndex: i, playlistTotal: tracks.length, playlistCompleted: completed,
          trackName: requests[i].title + ' — ' + requests[i].artist,
          ...extra,
        });
      };

      const dir = tempDir;
      await runPool(tracks, PLAYLIST_CONCURRENCY, async (track, i) => {
        progress(i, 0, 'downloading');
        try {
          const resolved = await resolveTrackStreamById(track.id, token);
          results[i] = await downloadAndConvertTrack({
            request: requests[i], outputDir: dir, baseName: names[i], resolved, token,
            onStage: (percent, status) => progress(i, percent, status),
          });
          completed++;
          progress(i, 100, 'complete');
          logInfo(`[Playlist] Track ${i + 1}/${tracks.length} done`);
        } catch (err) {
          completed++;
          logInfo(`[Playlist] Track ${i + 1}/${tracks.length} error: ${err}`);
          failures.push({ id: track.id, title: requests[i].title, detail: String((err as Error)?.message || err).slice(0, 500) });
          progress(i, 0, 'error', { error: String((err as Error)?.message || err) });
        }
      });

      const files = results.filter((f): f is string => !!f && fs.existsSync(f));
      if (failures.length) {
        if (!failedPlaylists.has(playlistUrl) && failedPlaylists.size >= 100) failedPlaylists.delete(failedPlaylists.keys().next().value!);
        failedPlaylists.set(playlistUrl, new Set(failures.map(failure => failure.id)));
      } else failedPlaylists.delete(playlistUrl);
      let zipPath: string | undefined;
      if (files.length > 0) {
        safeSend(mainWindow, IPC_CHANNELS.DOWNLOAD_PROGRESS, {
          trackId: 'playlist-zip', percent: 99, status: 'zipping',
          playlistIndex: tracks.length - 1, playlistTotal: tracks.length, playlistCompleted: completed,
          trackName: playlistName + '.zip',
        });
        zipPath = await publishPlaylist(files, outputDir, retry ? playlistName + ' - retry' : playlistName);
      }

      logInfo(`[Playlist] All done! ${files.length}/${tracks.length} tracks`);
      safeSend(mainWindow, IPC_CHANNELS.DOWNLOAD_COMPLETE, {
        playlistDone: true, playlistUrl, zipPath, total: files.length, failed: failures.length,
        firstError: failures[0]?.detail || '', failures: failures.slice(0, 200),
      });
    } catch (err) {
      logInfo(`[Playlist] Fatal error: ${err}`);
      safeSend(mainWindow, IPC_CHANNELS.DOWNLOAD_COMPLETE, { playlistDone: true, playlistUrl, error: String(err) });
    } finally {
      activePlaylists.delete(playlistUrl);
      if (tempDir) {
        try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch (e: any) { logWarn(`[Playlist] Temp cleanup failed: ${e?.message}`); }
      }
    }
  });
}
