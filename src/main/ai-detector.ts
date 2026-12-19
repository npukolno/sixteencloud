import { app, ipcMain, type BrowserWindow } from 'electron';
import { execFile } from 'child_process';
import fs from 'fs';
import path from 'path';
import { IPC_CHANNELS } from '../shared/constants';
import {
  AI_DEFAULT_THRESHOLD,
  AI_SAMPLE_RATE,
  parseFakeprintWeights,
  predictAiProbability,
  trimHlsPlaylistByDuration,
  type FakeprintModel,
} from '../shared/ai-detector';
import { isAllowedMediaUrl } from '../shared/security';
import { localHlsInputArgs, localizeHls } from './hls-local';
import { assertMainRenderer, safeSend } from './ipc/guard';
import { resolveFfmpegPath } from './ipc/downloader';
import { eFetch, readResponseBuffer, streamResponseToFile } from './ipc/net';
import { resolveTrackStream, soundCloudStatusError, storedOAuthToken } from './ipc/soundcloud-api';
import { getStore } from './ipc/store';
import { isHlsPlaylistBuffer } from './ipc/validators';
import { logInfo, logWarn } from './logger';
import { dispatchPlayback, subscribePlayback, type ActivePlayback } from './playback';

const SCAN_WINDOW_SECONDS = 45;
const HLS_TRIM_SECONDS = 48;
const SCAN_DEBOUNCE_MS = 1500;
const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const MAX_HLS_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_PROGRESSIVE_BYTES = 1_500_000;
const MIN_DECODED_SECONDS = 20;
const MAX_CACHE_ENTRIES = 500;
const MAX_CONSECUTIVE_SKIPS = 25;

export type AiTrackStatus = 'idle' | 'scanning' | 'ai' | 'human' | 'unknown';

interface CachedVerdict {
  status: 'ai' | 'human' | 'unknown';
  prob: number | null;
}

export interface AiCurrentPayload {
  path: string;
  title: string;
  status: AiTrackStatus;
  prob: number | null;
  allowed: boolean;
  skipped?: boolean;
}

export interface AiStatePayload {
  enabled: boolean;
  skipAi: boolean;
  current: AiCurrentPayload | null;
  aiPaths: Record<string, number>;
}

let model: FakeprintModel | null | undefined;
let mainWin: BrowserWindow | null = null;
let currentPlayback: ActivePlayback | null = null;
let currentPath = '';
let currentTitle = '';
let activeStatus: AiTrackStatus = 'idle';
let activeProb: number | null = null;
let activeAbort: AbortController | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let pendingAutoSkipPath = '';
const skippedInChain = new Set<string>();

const verdictCache = new Map<string, CachedVerdict>();
const allowlist = new Set<string>();

function loadModelOnce(): FakeprintModel | null {
  if (model !== undefined) return model;
  try {
    const file = path.join(__dirname, '../../assets/ai-fakeprints.bin');
    const raw = fs.readFileSync(file);
    model = parseFakeprintWeights(raw);
    logInfo('[AI Detector] loaded fakeprint weights');
  } catch (err: any) {
    logWarn('[AI Detector] could not load weights:', err?.message || err);
    model = null;
  }
  return model;
}

function trackPathOf(url: string): string {
  if (!url) return '';
  try {
    const u = new URL(url);
    return u.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function isDetectEnabled(): boolean {
  const store = getStore();
  if (!store) return false;
  return !!(store.get('player.aiDetect') || store.get('player.skipAi'));
}

function isAutoSkipEnabled(): boolean {
  const store = getStore();
  return !!store?.get('player.skipAi');
}

function rememberVerdict(trackPath: string, verdict: CachedVerdict): void {
  if (verdictCache.has(trackPath)) verdictCache.delete(trackPath);
  verdictCache.set(trackPath, verdict);
  if (verdictCache.size > MAX_CACHE_ENTRIES) {
    const oldest = verdictCache.keys().next().value;
    if (oldest) verdictCache.delete(oldest);
  }
}

function buildAiPaths(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [p, v] of verdictCache) {
    if (v.status === 'ai' && !allowlist.has(p) && typeof v.prob === 'number') {
      out[p] = v.prob;
    }
  }
  return out;
}

function getStatePayload(skipped = false): AiStatePayload {
  const enabled = isDetectEnabled();
  const skipAi = isAutoSkipEnabled();
  const allowed = currentPath ? allowlist.has(currentPath) : false;
  const current: AiCurrentPayload | null = currentPath
    ? {
        path: currentPath,
        title: currentTitle,
        status: enabled ? activeStatus : 'idle',
        prob: enabled ? activeProb : null,
        allowed,
        ...(skipped ? { skipped: true } : {}),
      }
    : null;
  return {
    enabled,
    skipAi,
    current,
    aiPaths: enabled ? buildAiPaths() : {},
  };
}

function pushState(skipped = false): void {
  if (!mainWin || mainWin.isDestroyed()) return;
  safeSend(mainWin, IPC_CHANNELS.AI_STATE, getStatePayload(skipped));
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

/** Read at most `maxBytes` of a progressive audio stream into `filePath`. */
async function fetchPrefixToFile(url: string, filePath: string, maxBytes: number, signal?: AbortSignal): Promise<void> {
  const resp = await eFetch(url, {
    headers: { Range: `bytes=0-${maxBytes - 1}` },
    signal,
  });
  if (!resp.ok && resp.status !== 206) throw soundCloudStatusError(resp.status);
  if (!resp.body) {
    const buf = Buffer.from(await resp.arrayBuffer());
    fs.writeFileSync(filePath, buf.subarray(0, maxBytes));
    return;
  }
  const reader = resp.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      signal?.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      const buf = Buffer.from(part.value);
      const take = Math.min(buf.length, maxBytes - total);
      chunks.push(take === buf.length ? buf : buf.subarray(0, take));
      total += take;
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  fs.writeFileSync(filePath, Buffer.concat(chunks, total));
}

function decodeLocalInputToPcm16k(inputArgs: string[], signal?: AbortSignal): Promise<Float32Array> {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) return Promise.reject(new Error('ffmpeg binary not found'));
  const args = [
    '-v', 'error',
    ...inputArgs,
    '-t', String(SCAN_WINDOW_SECONDS),
    '-af', `aresample=${AI_SAMPLE_RATE}:cutoff=0.99,pan=mono|c0=0.5*c0+0.5*c1`,
    '-f', 'f32le',
    '-acodec', 'pcm_f32le',
    '-',
  ];
  return new Promise((resolve, reject) => {
    execFile(
      ffmpeg,
      args,
      {
        encoding: 'buffer',
        maxBuffer: 12 * 1024 * 1024,
        signal,
        windowsHide: true,
        timeout: 25_000,
      },
      (err, stdout) => {
        if (err) { reject(err); return; }
        const buf = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout);
        const aligned = buf.byteLength - (buf.byteLength % 4);
        const copy = new Uint8Array(aligned);
        buf.copy(copy, 0, 0, aligned);
        resolve(new Float32Array(copy.buffer));
      },
    );
  });
}

async function decodeTrackSample(trackUrl: string, signal: AbortSignal): Promise<Float32Array> {
  const { audioUrl } = await resolveTrackStream(trackUrl, storedOAuthToken(), signal);
  if (!isAllowedMediaUrl(audioUrl)) throw new Error('Untrusted media URL');

  const tmpDir = fs.mkdtempSync(path.join(app.getPath('temp'), 'sixteencloud-ai-'));
  try {
    // Sniff whether the stream URL is an HLS playlist or a progressive file.
    const looksHls = /\.m3u8(?:$|\?)/i.test(audioUrl) || /\/playlist\b/i.test(audioUrl);
    if (looksHls) {
      const playlistText = await fetchMediaText(audioUrl, MAX_PLAYLIST_BYTES, signal);
      if (isHlsPlaylistBuffer(Buffer.from(playlistText.slice(0, 64), 'utf8'))) {
        const trimmed = trimHlsPlaylistByDuration(playlistText, HLS_TRIM_SECONDS);
        const localPlaylist = await localizeHls({
          playlist: trimmed,
          playlistUrl: audioUrl,
          dir: tmpDir,
          fetchToFile: fetchMediaToFile,
          fetchText: fetchMediaText,
          maxBytes: MAX_HLS_TOTAL_BYTES,
          signal,
          concurrency: 4,
        });
        return await decodeLocalInputToPcm16k(localHlsInputArgs(localPlaylist), signal);
      }
    }

    const sampleFile = path.join(tmpDir, 'sample.bin');
    await fetchPrefixToFile(audioUrl, sampleFile, MAX_PROGRESSIVE_BYTES, signal);
    const head = Buffer.alloc(16);
    const fd = fs.openSync(sampleFile, 'r');
    try { fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }

    if (isHlsPlaylistBuffer(head)) {
      const playlistText = fs.readFileSync(sampleFile, 'utf8');
      const trimmed = trimHlsPlaylistByDuration(playlistText, HLS_TRIM_SECONDS);
      const localPlaylist = await localizeHls({
        playlist: trimmed,
        playlistUrl: audioUrl,
        dir: tmpDir,
        fetchToFile: fetchMediaToFile,
        fetchText: fetchMediaText,
        maxBytes: MAX_HLS_TOTAL_BYTES,
        signal,
        concurrency: 4,
      });
      return await decodeLocalInputToPcm16k(localHlsInputArgs(localPlaylist), signal);
    }

    return await decodeLocalInputToPcm16k(['-protocol_whitelist', 'file', '-i', sampleFile], signal);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* best-effort cleanup */ }
  }
}

function maybeAutoSkip(trackPath: string, title: string, prob: number): boolean {
  if (!mainWin || mainWin.isDestroyed()) return false;
  if (!isAutoSkipEnabled()) return false;
  if (allowlist.has(trackPath)) return false;
  if (!currentPlayback || currentPath !== trackPath) return false;

  // Stop if we looped back to a track already skipped in this chain (all-AI
  // playlist, Repeat 1, or the user pressed Previous to revisit it).
  if (skippedInChain.has(trackPath)) {
    pendingAutoSkipPath = '';
    return false;
  }
  if (skippedInChain.size >= MAX_CONSECUTIVE_SKIPS) {
    pendingAutoSkipPath = '';
    logInfo('[AI Detector] auto-skip paused after consecutive limit');
    return false;
  }

  // Track may still be buffering right after a skip; defer until playback starts.
  if (!currentPlayback.isPlaying) {
    pendingAutoSkipPath = trackPath;
    return false;
  }

  pendingAutoSkipPath = '';
  skippedInChain.add(trackPath);
  logInfo(`[AI Detector] auto-skipping AI track (${Math.round(prob * 100)}%): ${title || trackPath}`);
  dispatchPlayback(mainWin, 'next');
  return true;
}

function cancelPendingScan(): void {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  if (activeAbort) {
    activeAbort.abort();
    activeAbort = null;
  }
}

async function analyzeTrack(playback: ActivePlayback, trackPath: string, immediate = false): Promise<void> {
  cancelPendingScan();

  if (!isDetectEnabled() || !trackPath || !playback.trackUrl) {
    activeStatus = 'idle';
    activeProb = null;
    pushState();
    return;
  }

  const cached = verdictCache.get(trackPath);
  if (cached) {
    activeStatus = cached.status;
    activeProb = cached.prob;
    if (cached.status !== 'ai' || allowlist.has(trackPath)) {
      skippedInChain.clear();
      pendingAutoSkipPath = '';
    }
    const skipped = cached.status === 'ai' && cached.prob !== null
      ? maybeAutoSkip(trackPath, playback.title, cached.prob)
      : false;
    pushState(skipped);
    return;
  }

  if (playback.duration > 0 && playback.duration < MIN_DECODED_SECONDS) {
    const shortVerdict: CachedVerdict = { status: 'unknown', prob: null };
    rememberVerdict(trackPath, shortVerdict);
    activeStatus = 'unknown';
    activeProb = null;
    pushState();
    return;
  }

  if (!immediate) {
    // Wait briefly so rapid Next/Prev skipping does not hit SoundCloud's /resolve API.
    activeStatus = 'idle';
    activeProb = null;
    pushState();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      if (currentPath === trackPath && currentPlayback) {
        void analyzeTrack(currentPlayback, trackPath, true);
      }
    }, SCAN_DEBOUNCE_MS);
    return;
  }

  const loaded = loadModelOnce();
  if (!loaded) {
    activeStatus = 'unknown';
    activeProb = null;
    pushState();
    return;
  }

  const controller = new AbortController();
  activeAbort = controller;
  activeStatus = 'scanning';
  activeProb = null;
  pushState();

  const startedAt = Date.now();
  try {
    const pcm = await decodeTrackSample(playback.trackUrl, controller.signal);
    if (controller.signal.aborted || currentPath !== trackPath) return;

    const seconds = pcm.length / AI_SAMPLE_RATE;
    if (seconds < MIN_DECODED_SECONDS) {
      rememberVerdict(trackPath, { status: 'unknown', prob: null });
      activeStatus = 'unknown';
      activeProb = null;
      pushState();
      return;
    }

    const prob = predictAiProbability(pcm, loaded);
    if (controller.signal.aborted || currentPath !== trackPath) return;

    const status: 'ai' | 'human' | 'unknown' = prob === null
      ? 'unknown'
      : prob >= AI_DEFAULT_THRESHOLD ? 'ai' : 'human';
    rememberVerdict(trackPath, { status, prob });
    activeStatus = status;
    activeProb = prob;

    const pct = prob === null ? 'n/a' : `${(prob * 100).toFixed(1)}%`;
    logInfo(`[AI Detector] ${status.toUpperCase()} (${pct}, ${Date.now() - startedAt}ms) ${playback.title || trackPath}`);

    if (status !== 'ai' || allowlist.has(trackPath)) {
      skippedInChain.clear();
      pendingAutoSkipPath = '';
    }
    const skipped = status === 'ai' && prob !== null
      ? maybeAutoSkip(trackPath, playback.title, prob)
      : false;
    pushState(skipped);
  } catch (err: any) {
    if (controller.signal.aborted || err?.name === 'AbortError') return;
    logWarn(`[AI Detector] scan failed for ${trackPath}:`, err?.message || err);
    if (currentPath === trackPath) {
      activeStatus = 'unknown';
      activeProb = null;
      pushState();
    }
  } finally {
    if (activeAbort === controller) activeAbort = null;
  }
}

export function setupAiDetector(win: BrowserWindow): void {
  mainWin = win;

  const unsubscribePlayback = subscribePlayback((snapshot) => {
    if (snapshot.source !== 'soundcloud') return;
    currentPlayback = snapshot;
    const nextPath = trackPathOf(snapshot.trackUrl);
    if (snapshot.title) currentTitle = snapshot.title;
    if (nextPath !== currentPath) {
      pendingAutoSkipPath = '';
      currentPath = nextPath;
      void analyzeTrack(snapshot, nextPath, skippedInChain.size > 0);
      return;
    }
    if (
      snapshot.isPlaying
      && pendingAutoSkipPath === currentPath
      && activeStatus === 'ai'
      && activeProb !== null
    ) {
      const skipped = maybeAutoSkip(currentPath, currentTitle, activeProb);
      if (skipped) pushState(true);
    }
  });

  const store = getStore();
  const unsubscribeStore = store?.onDidChange('player', () => {
    if (!isAutoSkipEnabled()) {
      skippedInChain.clear();
      pendingAutoSkipPath = '';
    }
    if (!isDetectEnabled()) {
      cancelPendingScan();
      activeStatus = 'idle';
      activeProb = null;
      pushState();
      return;
    }
    if (currentPlayback && currentPath && (activeStatus === 'idle' || activeStatus === 'unknown') && !debounceTimer && !activeAbort) {
      void analyzeTrack(currentPlayback, currentPath, true);
    } else {
      pushState();
    }
  });

  win.once('closed', () => {
    unsubscribePlayback();
    unsubscribeStore?.();
  });

  ipcMain.handle(IPC_CHANNELS.AI_GET_STATE, (event) => {
    assertMainRenderer(event, win);
    return getStatePayload();
  });

  ipcMain.handle(IPC_CHANNELS.AI_ALLOW_TRACK, (event, trackPath: unknown, allowed: unknown) => {
    assertMainRenderer(event, win);
    if (typeof trackPath !== 'string' || !trackPath.startsWith('/') || trackPath.length > 512) return;
    const clean = trackPath.replace(/\/+$/, '');
    if (allowed !== false) allowlist.add(clean);
    else allowlist.delete(clean);
    pushState();
  });
}

export function destroyAiDetector(): void {
  cancelPendingScan();
  mainWin = null;
}
