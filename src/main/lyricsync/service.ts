// lyricsync in the app: pack installs, one sync job at a time in a separate process,
// saved syncs, and the IPC surface of the Sync tab. Every stage has a timeout or a
// watchdog and reports a readable error, so nothing can hang the UI.

import { app, dialog, net, utilityProcess, type BrowserWindow, type UtilityProcess } from 'electron';
import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ipcMain } from 'electron';
import { IPC_CHANNELS } from '../../shared/constants';
import { detectLang, modelsForLyrics, parseLyrics, suspiciousLines } from '../../shared/lyricsync/text';
import { logWarn } from '../logger';
import { prepareAudioInput, resolveFfmpegPath } from '../ipc/downloader';
import { assertMainRenderer, safeSend } from '../ipc/guard';
import { setLocalLyricsProvider, updateLyricsPref } from '../ipc/lyrics';
import { eFetch, readFileHead, streamResponseToFile } from '../ipc/net';
import { resolveTrackStream, SoundCloudError } from '../ipc/soundcloud-api';
import { getStore } from '../ipc/store';
import { isHlsPlaylistBuffer, safeFileName } from '../ipc/validators';
import { Library, lyricsKey, type LyricsEntry, type SyncEntry } from './library';
import { LANGUAGES, SEPARATOR, packSize, runtimePack, wasmPack, type Lang, type Pack } from './manifest';
import { dirSize, freeSpace, installPack, isInstalled, packDir, PackError, removePack, type FetchFn } from './models';
import type { JobSpec, Stage, WorkerMsg } from './worker';
import { toLrc, type AlignResult } from '../../shared/lyricsync/pipeline';
import { MAX_SYNC_SECONDS, readSyncSegment, retimeLines, type SyncSegment } from '../../shared/lyricsync/timing';

const WATCHDOG_MS = 180_000;          // no word from the worker this long = stuck
const MAX_AUDIO_BYTES = 300 * 1024 * 1024;

type PublicPack = 'engine' | Lang;
const PUBLIC_PACKS: readonly PublicPack[] = ['engine', 'ru', 'en'];
type WorkerResult = Extract<WorkerMsg, { type: 'result' }>;

function libraryChoice(entry: LyricsEntry) {
  return 'lrc' in entry
    ? { lyrics: entry.lines.map((line) => line.text).join('\n'), syncedLyrics: entry.lrc, source: 'sixteen' }
    : { lyrics: entry.text, source: 'sixteen' };
}

interface JobState {
  id: string;
  stage: 'fetch' | Stage;
  overall: number;
  startedAt: number;
  child: UtilityProcess | null;
  controller: AbortController;
  note?: 'wasm';
  title: string;
  artist: string;
}

export interface StartRequest {
  source: { kind: 'sc'; url: string; title: string; artist: string } | { kind: 'file'; path: string; title?: string; artist?: string };
  text: string;
  lang?: 'auto' | Lang;
  anchors?: Record<string, number>;
  segment?: SyncSegment;
}

function threadsFor(): number {
  const n = os.cpus().length || 2;
  return Math.max(1, Math.min(8, n >= 8 ? Math.floor(n / 2) : n - 1));
}

function runFfmpeg(args: string[], signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(resolveFfmpegPath(), args, { maxBuffer: 4 * 1024 * 1024, timeout: 5 * 60_000, windowsHide: true, signal }, (err, _o, stderr) => {
      if (err) reject(new Error(`${err.message}: ${String(stderr || '').trim().split('\n').slice(-2).join(' | ')}`)); else resolve();
    });
  });
}

export function setupLyricsyncIPC(mainWindow: BrowserWindow): void {
  const base = path.join(app.getPath('userData'), 'lyricsync');
  const tmpDir = path.join(base, 'tmp');
  const lib = new Library(path.join(base, 'library'));
  const store = getStore() as any;
  const fetchFn: FetchFn = (url, init) => net.fetch(url, { headers: init?.headers, signal: init?.signal } as any) as unknown as Promise<Response>;

  // leftovers of a crash or a killed app
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* in use */ }

  const emit = (payload: Record<string, unknown>) => safeSend(mainWindow, IPC_CHANNELS.LSYNC_EVENT, payload);

  function backend(): 'native' | 'wasm' {
    return store.get('lyricsync.backend') === 'wasm' || runtimePack().id === 'runtime-wasm' ? 'wasm' : 'native';
  }
  function runtime(): Pack { return backend() === 'wasm' ? wasmPack() : runtimePack(); }
  function packsFor(p: PublicPack): Pack[] { return p === 'engine' ? [runtime(), SEPARATOR] : [LANGUAGES[p]]; }

  // ---- packs --------------------------------------------------------------------
  let install: { packs: PublicPack[]; ctl: AbortController; done: number; total: number; speed: number } | null = null;

  function packStatus() {
    return PUBLIC_PACKS.map((id) => {
      const ps = packsFor(id);
      const missing = ps.filter((p) => !isInstalled(base, p));
      return {
        id, installed: !missing.length,
        size: ps.reduce((s, p) => s + packSize(p), 0),
        downloadSize: missing.reduce((s, p) => s + packSize(p), 0),
        onDisk: ps.reduce((s, p) => s + dirSize(packDir(base, p)), 0),
        installing: !!install && install.packs.includes(id),
      };
    });
  }

  async function installSet(ids: PublicPack[]): Promise<void> {
    if (install) throw new Error('busy');
    const packs = ids.flatMap(packsFor).filter((p) => !isInstalled(base, p));
    const total = packs.reduce((s, p) => s + packSize(p), 0);
    const free = freeSpace(base);
    if (free !== null && free < total * 1.15 + 200e6) {
      throw Object.assign(new Error('not enough disk space'), { code: 'disk', need: total, free });
    }
    const ctl = new AbortController();
    install = { packs: ids, ctl, done: 0, total, speed: 0 };
    let before = 0;
    try {
      for (const p of packs) {
        await installPack(base, p, fetchFn, ctl.signal, (pr) => {
          if (!install) return;
          install.done = before + pr.done; install.speed = pr.speed;
          emit({ kind: 'install', done: install.done, total, speed: pr.speed, file: pr.file });
        });
        before += packSize(p);
      }
    } finally {
      install = null;
    }
    emit({ kind: 'install-done', packs: packStatus() });
  }

  // ---- library <-> lyrics panel ----------------------------------------------------
  const fmtDate = (iso: string) => { try { return new Date(iso).toLocaleDateString(); } catch { return ''; } };
  try {
    lib.migratePlainLyrics((entry, oldLrc) => {
      const pref = updateLyricsPref('get', entry.key) as { choice?: { source?: string; syncedLyrics?: string; lyrics?: string } } | null;
      const choice = pref?.choice;
      if ((choice?.source === 'sixteen' && oldLrc && choice.syncedLyrics === oldLrc) ||
          (choice?.source === 'whisper' && choice.lyrics === entry.text)) {
        updateLyricsPref('setChoice', entry.key, entry.text ? libraryChoice(entry) : null);
      }
    });
  } catch (e) { logWarn('[lyricsync] could not migrate saved lyrics:', String(e)); }
  setLocalLyricsProvider((key) => lib.byKey(key).map((e) => ({
    id: e.id,
    label: `${[e.artist, e.title].filter(Boolean).join(' — ')} · ${fmtDate(e.createdAt)}${'segment' in e && e.segment ? ` · ${e.segment.start}–${e.segment.start + e.segment.duration} s` : ''}`,
    ...libraryChoice(e),
  })).filter((version) => version.lyrics));

  // ---- jobs -----------------------------------------------------------------------
  let job: JobState | null = null;
  let last: { view: ReturnType<typeof resultView>; result: WorkerResult; req: StartRequest; savedId?: string } | null = null;
  const pickedAudio = new Set<string>();
  let preview: AbortController | null = null;

  function resultView(j: JobState, req: StartRequest, res: WorkerResult) {
    return {
      id: j.id, lang: res.lang, title: j.title, artist: j.artist, segment: req.segment,
      key: lyricsKey(j.artist, j.title), url: req.source.kind === 'sc' ? req.source.url : undefined,
      took: (Date.now() - j.startedAt) / 1000, timings: res.timings, backend: res.backend, saved: false,
      res: summarize(res.result), lrc: res.lrc,
    };
  }

  async function fetchAudio(j: JobState, url: string): Promise<{ file: string }> {
    fs.mkdirSync(tmpDir, { recursive: true });
    const signal = j.controller.signal;
    const { audioUrl } = await resolveTrackStream(url, undefined, AbortSignal.any([signal, AbortSignal.timeout(30_000)]));
    const raw = path.join(tmpDir, `${j.id}.src`);
    const resp = await eFetch(audioUrl, { signal });
    if (!resp.ok) throw Object.assign(new Error(`audio download failed: HTTP ${resp.status}`), { code: 'fetch' });
    await streamResponseToFile(resp, raw, MAX_AUDIO_BYTES);
    if (!isHlsPlaylistBuffer(readFileHead(raw, 16))) return { file: raw };
    // HLS: fetch the segments through the app session, then join them into one local file
    const input = await prepareAudioInput(raw, resp.url || audioUrl, { maxBytes: MAX_AUDIO_BYTES, signal });
    const out = path.join(tmpDir, `${j.id}.mka`);
    try {
      await runFfmpeg(['-v', 'error', '-nostdin', ...input.args, '-vn', '-c:a', 'copy', '-y', out], signal);
    } catch {
      signal.throwIfAborted();
      const wav = path.join(tmpDir, `${j.id}.wav`);
      await runFfmpeg(['-v', 'error', '-nostdin', ...input.args, '-vn', '-ac', '2', '-ar', '44100', '-y', wav], signal);
      return { file: wav };
    } finally {
      input.cleanup();
    }
    return { file: out };
  }

  function runWorker(j: JobState, spec: JobSpec): Promise<WorkerResult> {
    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(path.join(__dirname, 'worker.js'), [], { serviceName: 'SixteenCloud lyricsync', stdio: 'pipe' });
      j.child = child;
      // The analysis keeps most cores busy for minutes; at normal priority it
      // competes with the player, the page and the compositor and the whole
      // app stutters. Low priority costs it almost nothing on an idle machine.
      child.once('spawn', () => {
        try { if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not permitted: keep default */ }
      });
      let lastMsg = Date.now(), settled = false, stderr = '';
      child.stderr?.on('data', (c: Buffer) => { stderr = (stderr + c.toString()).slice(-1500); });
      const finish = (err: Error | null, res?: WorkerResult) => {
        if (settled) return;
        settled = true;
        clearInterval(dog);
        try { child.kill(); } catch { /* already gone */ }
        j.child = null;
        if (err) reject(err); else resolve(res!);
      };
      const dog = setInterval(() => {
        if (Date.now() - lastMsg > WATCHDOG_MS) finish(Object.assign(new Error('the analysis stopped responding'), { code: 'stalled' }));
      }, 5000);
      child.on('message', (m: WorkerMsg) => {
        lastMsg = Date.now();
        if (m.type === 'progress') {
          j.stage = m.stage; j.overall = m.overall;
          emit({ kind: 'job', id: j.id, stage: m.stage, overall: m.overall, elapsed: (Date.now() - j.startedAt) / 1000 });
        } else if (m.type === 'result') finish(null, m);
        else if (m.type === 'error') finish(Object.assign(new Error(m.message), { code: m.code }));
      });
      child.on('exit', (code) => {
        if (j.controller.signal.aborted) finish(Object.assign(new Error('cancelled'), { code: 'cancelled' }));
        else finish(Object.assign(new Error(`analysis process ended (${code})${stderr ? ': ' + stderr.trim().split('\n').slice(-1)[0] : ''}`),
          { code: /memory|alloc/i.test(stderr) ? 'memory' : 'crashed' }));
      });
      child.postMessage({ type: 'run', job: spec });
    });
  }

  async function start(req: StartRequest): Promise<{ id: string }> {
    if (job) throw Object.assign(new Error('another sync is running'), { code: 'busy' });
    const segment = readSyncSegment(req.segment);
    if (segment.start === 0 && segment.duration === MAX_SYNC_SECONDS) req.segment = undefined;
    const lines = parseLyrics(req.text);
    if (lines.length < 2 || lines.length > 400) {
      throw Object.assign(new Error('the text is empty or too long'), { code: 'text' });
    }
    const detected = req.lang && req.lang !== 'auto' ? req.lang : detectLang(lines);
    const lang = detected === 'uk' ? 'ru' : detected;
    const models = modelsForLyrics(lang, (id) => isInstalled(base, LANGUAGES[id]));
    const required: PublicPack[] = ['engine', ...models];
    const missing = required.filter((p) => !packsFor(p).every((x) => isInstalled(base, x)));
    if (missing.length) throw Object.assign(new Error('models are not downloaded'), { code: 'packs', missing });

    const title = req.source.kind === 'sc' ? req.source.title : (req.source.title || path.basename(req.source.path).replace(/\.[^.]+$/, ''));
    const artist = req.source.kind === 'sc' ? req.source.artist : (req.source.artist || '');
    const j: JobState = { id: crypto.randomBytes(6).toString('hex'), stage: 'fetch', overall: 0, startedAt: Date.now(), child: null, controller: new AbortController(), title, artist };
    const signal = j.controller.signal;
    job = j;
    last = null;
    emit({ kind: 'job', id: j.id, stage: 'fetch', overall: 0, elapsed: 0 });
    (async () => {
      try {
        let audio: string;
        let sourceVersion = req.source.kind === 'sc' ? req.source.url : req.source.path;
        if (req.source.kind === 'sc') {
          try { audio = (await fetchAudio(j, req.source.url)).file; }
          catch (e: any) {
            if (e instanceof SoundCloudError) throw e;
            throw Object.assign(new Error(String(e?.message || e)), { code: 'fetch' });
          }
        } else {
          audio = req.source.path;
          const stat = fs.statSync(audio, { throwIfNoEntry: false });
          if (!stat?.isFile()) throw Object.assign(new Error('file not found'), { code: 'fetch' });
          sourceVersion = JSON.stringify([audio, stat.size, stat.mtimeMs]);
        }
        signal.throwIfAborted();
        const anchors = { lines: [] as Array<[number, number]>, words: [] as Array<[string, number]> };
        for (const [k, v] of Object.entries(req.anchors || {})) {
          if (typeof v !== 'number' || !Number.isFinite(v)) continue;
          const [li, wi] = k.split(':').map(Number);
          if (!Number.isInteger(li) || li < 1 || v < segment.start || v > segment.start + segment.duration) continue;
          if (wi && wi > 1) anchors.words.push([`${li - 1}:${wi - 1}`, v - segment.start]); else anchors.lines.push([li - 1, v - segment.start]);
        }
        const mk = (b: 'native' | 'wasm'): JobSpec => ({
          audio, runtimeDir: packDir(base, b === 'wasm' ? wasmPack() : runtimePack()), backend: b,
          separatorDir: packDir(base, SEPARATOR), ffmpeg: resolveFfmpegPath(), threads: threadsFor(),
          maxSeconds: segment.duration, startSeconds: segment.start, meta: { title, artist },
          acousticCache: path.join(tmpDir, 'acoustic', crypto.createHash('sha256')
            .update(JSON.stringify([sourceVersion, segment, models, b])).digest('hex') + '.bin'),
          lines, lang, anchors, models: models.map((id) => ({ lang: id, dir: packDir(base, LANGUAGES[id]) })),
        });
        let res: WorkerResult;
        try {
          res = await runWorker(j, mk(backend()));
        } catch (e: any) {
          if (e?.code !== 'runtime' || backend() === 'wasm' || signal.aborted) throw e;
          // the native engine does not load on this machine: switch to WebAssembly for good
          logWarn('[lyricsync] native runtime failed, switching to wasm:', e?.message);
          j.note = 'wasm';
          emit({ kind: 'job', id: j.id, stage: 'runtime', overall: 0.02, elapsed: (Date.now() - j.startedAt) / 1000, note: j.note });
          if (!isInstalled(base, wasmPack())) await installPack(base, wasmPack(), fetchFn, signal, () => {});
          signal.throwIfAborted();
          store.set('lyricsync.backend', 'wasm');
          res = await runWorker(j, mk('wasm'));
        }
        signal.throwIfAborted();
        last = { view: resultView(j, req, res), result: res, req };
        emit({ kind: 'job-done', view: last.view });
      } catch (e: any) {
        const code = signal.aborted ? 'cancelled' : e?.code || 'internal';
        emit({ kind: 'job-error', id: j.id, code, message: String(e?.message || e) });
        if (code !== 'cancelled') logWarn('[lyricsync] job failed:', code, e?.message);
      } finally {
        if (req.source.kind === 'sc') {
          for (const ext of ['src', 'mka', 'wav']) {
            try { fs.rmSync(path.join(tmpDir, `${j.id}.${ext}`), { force: true }); } catch { /* in use */ }
          }
        }
        if (job === j) job = null;
      }
    })();
    return { id: j.id };
  }

  function summarize(r: AlignResult) {
    return {
      lines: r.lines.map((l) => ({ i: l.i, text: l.text, start: l.start, end: l.end, match: l.match, guessed: l.conf === -9, words: l.words.map((w) => [w.start, w.w]) })),
      gaps: r.gaps,
      recognition: r.meta.recognition,
      missing: r.meta.missing_lines || [],
      repeats: Object.keys(r.meta.repeat_anchors).map(Number),
      duration: r.meta.duration,
    };
  }

  function currentDraft(id: string): Omit<SyncEntry, 'id' | 'createdAt'> {
    if (!last || last.view.id !== id) throw new Error('No matching lyrics sync');
    const { result: output, req, view } = last;
    return {
      key: view.key, title: view.title, artist: view.artist, url: view.url, lang: view.lang, text: req.text,
      duration: output.result.meta.duration, lrc: output.lrc, recognition: output.result.meta.recognition, anchors: req.anchors, segment: req.segment,
      lines: output.result.lines.map(l => ({ t: l.start, end: l.end, text: l.text, match: l.match, guessed: l.conf === -9, words: l.words.map(w => [w.start, w.w]) })),
    };
  }

  function withTimings<T extends Omit<SyncEntry, 'id' | 'createdAt'>>(entry: T, starts: unknown): T {
    const lines = retimeLines(entry.lines, starts, entry.duration);
    if (lines === entry.lines || lines.every((line, i) => line === entry.lines[i])) return entry;
    const gaps: Array<[number, number]> = [];
    for (const gap of entry.lrc.matchAll(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*$/gm)) {
      const start = Number(gap[1]) * 60 + Number(gap[2]);
      if (!lines.some(line => start >= line.t && start <= line.end)) gaps.push([start, start]);
    }
    const lrc = toLrc({
      lines: lines.map(line => ({ start: line.t, text: line.text, words: line.words.map(([start, w]) => ({ start, w })) })),
      gaps, meta: { duration: entry.duration },
    }, { title: entry.title, artist: entry.artist, enhanced: /\]\s*<\d+:\d/.test(entry.lrc) });
    return { ...entry, lines, lrc };
  }

  function applyDraft(entry: Omit<SyncEntry, 'id' | 'createdAt'>): void {
    if (!last) return;
    last.result.lrc = entry.lrc;
    last.result.result.lines.forEach((line, index) => {
      const edit = entry.lines[index];
      const delta = edit.t - line.start;
      line.start = edit.t;
      line.end = edit.end;
      line.words.forEach((word, i) => {
        word.start = edit.words[i][0];
        word.end = Math.max(word.start, Math.min(edit.end, word.end + delta));
      });
    });
    last.view.lrc = entry.lrc;
    last.view.res = summarize(last.result.result);
  }

  function syncEntry(id: unknown): SyncEntry {
    const entry = typeof id === 'string' ? lib.get(id) : null;
    if (!entry || !('lrc' in entry) || typeof entry.lrc !== 'string' || !('lines' in entry) || !Array.isArray(entry.lines)) {
      throw new Error('No matching timed lyrics');
    }
    return entry as SyncEntry;
  }

  // ---- IPC ------------------------------------------------------------------------
  const H = (ch: string, fn: (...a: any[]) => unknown) => ipcMain.handle(ch, async (event, ...a) => {
    assertMainRenderer(event, mainWindow);
    return fn(...a);
  });

  H(IPC_CHANNELS.LSYNC_STATUS, () => ({
    packs: packStatus(),
    install: install ? { packs: install.packs, done: install.done, total: install.total, speed: install.speed } : null,
    job: job ? { id: job.id, stage: job.stage, overall: job.overall, elapsed: (Date.now() - job.startedAt) / 1000, title: job.title, artist: job.artist, note: job.note } : null,
    last: last?.view ?? null,
    disk: { used: dirSize(base), free: freeSpace(base), dir: base },
    hw: { cores: os.cpus().length, threads: threadsFor(), ramGb: Math.round(os.totalmem() / 1e9 * 10) / 10, freeRamGb: Math.round(os.freemem() / 1e9 * 10) / 10, backend: backend(), platform: `${process.platform}/${process.arch}` },
  }));
  H(IPC_CHANNELS.LSYNC_INSTALL, async (ids: unknown) => {
    const list = [...new Set((Array.isArray(ids) ? ids : []).filter((x): x is PublicPack => PUBLIC_PACKS.includes(x)))];
    if (!list.length) throw new Error('nothing to install');
    if (install) throw new Error('busy');
    installSet(list).catch((e: any) => {
      const code = e instanceof PackError ? e.code : (e?.code || 'network');
      emit({ kind: 'install-error', code, message: String(e?.message || e), need: e?.need, free: e?.free, packs: packStatus() });
    });
    return true;
  });
  H(IPC_CHANNELS.LSYNC_CANCEL_INSTALL, () => { install?.ctl.abort(); return true; });
  H(IPC_CHANNELS.LSYNC_REMOVE, (id: unknown) => {
    if (!PUBLIC_PACKS.includes(id as PublicPack)) throw new Error('unknown pack');
    if (job || install) throw new Error('busy');
    for (const p of packsFor(id as PublicPack)) removePack(base, p);
    if (id === 'engine') { removePack(base, wasmPack()); removePack(base, runtimePack()); }
    return packStatus();
  });
  H(IPC_CHANNELS.LSYNC_START, (req: unknown) => {
    const r = req as StartRequest & { mode?: unknown };
    if (!r || (r.source?.kind !== 'sc' && r.source?.kind !== 'file')) throw new Error('bad request');
    if ((r.mode !== undefined && r.mode !== 'align') || typeof r.text !== 'string' || r.text.length > 100_000) throw new Error('bad request');
    if (r.lang !== undefined && !['auto', 'ru', 'en'].includes(r.lang)) throw new Error('bad language');
    if (r.source.kind === 'sc' && (typeof r.source.url !== 'string' || !/^https:\/\/(m\.)?soundcloud\.com\//.test(r.source.url))) throw new Error('bad track url');
    if (r.source.kind === 'file' && !pickedAudio.has(r.source.path)) throw new Error('Choose an audio file first');
    return start(r).catch((e: any) => ({ error: { code: e?.code || 'internal', message: String(e?.message || e), missing: e?.missing } }));
  });
  H(IPC_CHANNELS.LSYNC_CANCEL, () => {
    if (!job) return false;
    job.controller.abort();
    try { job.child?.kill(); } catch { /* gone */ }
    return true;
  });
  H(IPC_CHANNELS.LSYNC_CHECK_TEXT, (text: unknown) => {
    if (typeof text !== 'string' || text.length > 100_000) throw new Error('bad text');
    const lines = parseLyrics(text);
    return { lines: lines.length, lang: lines.length ? detectLang(lines) : null, suspicious: suspiciousLines(text).slice(0, 5) };
  });
  H(IPC_CHANNELS.LSYNC_SAVE, (opts: unknown) => {
    const o = (opts || {}) as { id?: string; title?: string; artist?: string; url?: string; key?: string; apply?: boolean; starts?: unknown };
    if (!last || last.view.id !== o.id) throw new Error('nothing to save');
    const title = String(o.title || '').slice(0, 300), artist = String(o.artist || '').slice(0, 300);
    const key = typeof o.key === 'string' && o.key ? o.key.slice(0, 600) : lyricsKey(artist, title);
    const draft = withTimings(currentDraft(o.id!), o.starts);
    const saved = lib.save({ ...draft, key, title, artist, url: typeof o.url === 'string' ? o.url.slice(0, 500) : undefined });
    applyDraft(saved);
    last.savedId = saved.id;
    last.view.saved = true;
    if (o.apply === true || (!saved.segment && o.apply !== false)) {
      try { updateLyricsPref('setChoice', key, libraryChoice(saved)); } catch (e: any) { logWarn('[lyricsync] set choice failed:', e?.message); }
    }
    emit({ kind: 'saved', id: saved.id, key });
    return { id: saved.id, key, view: last.view };
  });
  H(IPC_CHANNELS.LSYNC_EDIT_SAVED, (id: unknown, starts: unknown) => {
    const before = syncEntry(id);
    const updated = withTimings(before, starts);
    if (updated !== before) {
      lib.updateTimings(updated);
      const pref = updateLyricsPref('get', before.key) as { choice?: { source?: string; syncedLyrics?: string } } | null;
      if (pref?.choice?.source === 'sixteen' && pref.choice.syncedLyrics === before.lrc) updateLyricsPref('setChoice', updated.key, libraryChoice(updated));
      if (last?.savedId === updated.id) applyDraft(updated);
    }
    return { entry: updated, view: last?.view };
  });
  H(IPC_CHANNELS.LSYNC_EXPORT, async (id: unknown, saved: unknown, starts: unknown) => {
    if (typeof id !== 'string') throw new Error('Invalid lyrics id');
    const draft = withTimings(saved === true ? syncEntry(id) : currentDraft(id), starts);
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: safeFileName([draft.artist, draft.title].filter(Boolean).join(' - ') || 'Lyrics') + '.lrc',
      filters: [{ name: 'LRC', extensions: ['lrc'] }],
    });
    if (result.canceled || !result.filePath) return false;
    await fs.promises.writeFile(result.filePath, draft.lrc, 'utf8');
    return true;
  });
  H(IPC_CHANNELS.LSYNC_PREVIEW, (source: unknown, start: unknown) => {
    if (typeof source !== 'string' || !pickedAudio.has(source) || typeof start !== 'number' ||
        !Number.isFinite(start) || start < 0 || start > 86400) throw new Error('Choose a preview file and valid time');
    preview?.abort();
    const controller = new AbortController();
    preview = controller;
    return new Promise<string>((resolve, reject) => {
      execFile(resolveFfmpegPath(), ['-v', 'error', '-nostdin', '-ss', String(start), '-protocol_whitelist', 'file',
        '-i', source, '-t', '4', '-vn', '-ac', '1', '-b:a', '96k', '-f', 'mp3', 'pipe:1'],
      { encoding: 'buffer', signal: controller.signal, windowsHide: true, timeout: 8000, maxBuffer: 128 * 1024 },
      (error, stdout) => {
        if (preview === controller) preview = null;
        if (error || stdout.length < 500) reject(new Error('Could not preview this part of the audio'));
        else resolve(stdout.toString('base64'));
      });
    });
  });
  H(IPC_CHANNELS.LSYNC_LIBRARY, () => lib.list());
  H(IPC_CHANNELS.LSYNC_GET, (id: unknown) => (typeof id === 'string' ? lib.get(id) : null));
  H(IPC_CHANNELS.LSYNC_DELETE, (id: unknown) => {
    if (typeof id !== 'string') throw new Error('bad id');
    const e = lib.get(id);
    lib.remove(id);
    if (last?.savedId === id) {
      last.savedId = undefined;
      last.view.saved = false;
    }
    // a deleted sync must not stay chosen in the Lyrics panel
    if (e) {
      try {
        const pref = updateLyricsPref('get', e.key) as { choice?: { source?: string; lyrics?: string; syncedLyrics?: string } } | null;
        const chosen = libraryChoice(e);
        if (pref?.choice?.source === chosen.source && pref.choice.lyrics === chosen.lyrics && pref.choice.syncedLyrics === chosen.syncedLyrics) {
          updateLyricsPref('setChoice', e.key, null);
        }
      } catch { /* ignore */ }
    }
    return lib.list();
  });
  H(IPC_CHANNELS.LSYNC_PICK_FILE, async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Audio', extensions: ['mp3', 'm4a', 'aac', 'ogg', 'opus', 'flac', 'wav', 'webm', 'mka'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    pickedAudio.add(r.filePaths[0]);
    return { path: r.filePaths[0], name: path.basename(r.filePaths[0]) };
  });

  app.on('before-quit', () => {
    preview?.abort();
    install?.ctl.abort();
    job?.controller.abort();
    try { job?.child?.kill(); } catch { /* gone */ }
  });
}
