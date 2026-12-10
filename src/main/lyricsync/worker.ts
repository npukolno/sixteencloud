// lyricsync worker: runs in its own process (Electron utilityProcess, or a Node child in tests)
// so a crash, an out-of-memory or a hang can never take the app down, and cancel = kill.
// Decode and separate vocals, then align the supplied lyrics.

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import { deserialize, serialize } from 'v8';
import type { LogProbs } from '../../shared/lyricsync/ctc';
import { bilingualEmissions, ensemble, maskSilence, type Part } from '../../shared/lyricsync/ensemble';
import { repeatFeatures, voicedMask } from '../../shared/lyricsync/dsp';
import { alignLyrics, toLrc, type AlignResult } from '../../shared/lyricsync/pipeline';
import type { ModelLanguage, Vocab } from '../../shared/lyricsync/text';
import { gigaEmissions, separateVocals, xlsrEmissions, type Ort } from './engine';

export type Stage = 'decode' | 'runtime' | 'separate' | 'emissions' | 'align';
export interface JobSpec {
  audio: string;              // local file (or an HLS playlist file when hls=true)
  hls?: boolean;
  lines: string[];
  lang: ModelLanguage | 'mixed';
  models: Array<{ lang: ModelLanguage; dir: string }>;
  anchors?: { lines: Array<[number, number]>; words: Array<[string, number]> };
  runtimeDir: string;
  backend: 'native' | 'wasm';
  separatorDir: string;
  ffmpeg: string;
  threads: number;
  maxSeconds?: number;
  startSeconds?: number;
  acousticCache?: string;
  meta?: { title?: string; artist?: string };
}
export type WorkerMsg =
  | { type: 'progress'; stage: Stage; frac: number; overall: number }
  | { type: 'log'; message: string }
  | { type: 'result'; lang: JobSpec['lang']; result: AlignResult; lrc: string; timings: Record<string, number>; backend: string }
  | { type: 'error'; code: string; message: string };

// share of the total time per stage (measured on a 6-core CPU)
const WEIGHT: Record<Stage, [number, number]> = {
  decode: [0, 0.02], runtime: [0.02, 0.04], separate: [0.04, 0.72], emissions: [0.72, 0.97], align: [0.97, 1],
};

class JobError extends Error { constructor(public code: string, msg: string) { super(msg); } }

const port: any = (process as any).parentPort;
function send(m: WorkerMsg): void {
  if (port) port.postMessage(m); else if (process.send) process.send(m);
}
function ffmpegDecode(ff: string, input: string, hls: boolean, channels: number, rate: number, maxSeconds: number, start: number): Promise<Float32Array> {
  const args = ['-v', 'error', '-nostdin'];
  if (hls) args.push('-protocol_whitelist', 'file,http,https,tcp,tls,crypto', '-f', 'hls');
  else args.push('-protocol_whitelist', 'file');
  if (start > 0) args.push('-ss', String(start));
  args.push('-i', input, '-t', String(maxSeconds), '-vn', '-f', 'f32le', '-ac', String(channels), '-ar', String(rate), '-');
  return runFfmpeg(ff, args, null);
}

function runFfmpeg(ff: string, args: string[], stdin: Buffer | null): Promise<Float32Array> {
  return new Promise((resolve, reject) => {
    const p = spawn(ff, args, { stdio: [stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true });
    const chunks: Buffer[] = [];
    let err = '';
    p.stdout!.on('data', (c: Buffer) => chunks.push(c));
    p.stderr!.on('data', (c: Buffer) => { err = (err + c.toString()).slice(-2000); });
    p.on('error', (e) => reject(new JobError('decode', `ffmpeg: ${e.message}`)));
    p.on('close', (code) => {
      if (code !== 0) { reject(new JobError('decode', `ffmpeg exited ${code}: ${err.trim().split('\n').slice(-2).join(' | ')}`)); return; }
      const buf = Buffer.concat(chunks);
      resolve(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.length / 4)).slice());
    });
    if (stdin) { p.stdin!.on('error', () => { /* reported by close */ }); p.stdin!.end(stdin); }
  });
}

function loadOrt(dir: string, backend: 'native' | 'wasm', threads: number): Ort {
  if (backend === 'native') return require(path.join(dir, 'node_modules', 'onnxruntime-node'));
  const ort = require(path.join(dir, 'node_modules', 'onnxruntime-web', 'dist', 'ort.node.min.js'));
  ort.env.wasm.numThreads = threads;
  ort.env.wasm.wasmPaths = path.join(dir, 'node_modules', 'onnxruntime-web', 'dist') + path.sep;
  return ort;
}

function readXlsrVocab(file: string, lang: string): Vocab {
  const v = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, number>;
  const blank = v['<pad>'] ?? v['[PAD]'];
  if (blank === undefined || v['|'] === undefined) throw new JobError('model', 'unexpected vocabulary');
  return { lang, variant: 'xlsr', vocab: v, blank, delim: v['|'] };
}

function readGigaVocab(file: string): Vocab {
  const v: Record<string, number> = {};
  for (const ln of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!ln.trim()) continue;
    const i = ln.lastIndexOf(' ');
    v[ln.slice(0, i)] = Number(ln.slice(i + 1));
  }
  const blank = v['<blk>'];
  delete v['<blk>'];
  v['|'] = v['▁']; delete v['▁'];
  v['ё'] = v['е'];                                       // no ё in the GigaAM alphabet
  return { lang: 'ru', variant: 'giga', vocab: v, blank, delim: v['|'] };
}

interface AcousticResult { vocal: Float32Array; lp: LogProbs; spec: Vocab; dur: number }
const MAX_ACOUSTIC_BYTES = 128 * 1024 * 1024;

function readAcoustics(file?: string): AcousticResult | null {
  if (!file) return null;
  try {
    if (fs.statSync(file).size > MAX_ACOUSTIC_BYTES) return null;
    const value = deserialize(fs.readFileSync(file)) as AcousticResult;
    if (!(value.vocal instanceof Float32Array) || !(value.lp?.data instanceof Float32Array) ||
      !Number.isFinite(value.dur) || value.dur < 5 || value.dur > 900 ||
      value.lp.T * value.lp.V !== value.lp.data.length || !value.spec?.vocab) return null;
    fs.utimesSync(file, new Date(), new Date());
    return value;
  } catch { return null; }
}

function saveAcoustics(file: string | undefined, result: AcousticResult): void {
  if (!file || result.vocal.byteLength + result.lp.data.byteLength > MAX_ACOUSTIC_BYTES) return;
  const dir = path.dirname(file);
  const staged = file + '.tmp';
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(staged, serialize(result), { mode: 0o600 });
    fs.renameSync(staged, file);
    const entries = fs.readdirSync(dir).filter(name => /^[a-f0-9]{64}\\.bin$/.test(name))
      .map(name => path.join(dir, name)).filter(other => other !== file)
      .map(other => ({ file: other, time: fs.statSync(other).mtimeMs })).sort((a, b) => b.time - a.time);
    for (const entry of entries.slice(2)) fs.unlinkSync(entry.file);
  } catch {
    try { fs.unlinkSync(staged); } catch { /* a cache write is optional */ }
  }
}

function offsetLyrics(result: AlignResult, offset: number): void {
  if (!offset) return;
  result.meta.duration += offset;
  for (const line of result.lines) {
    line.start += offset;
    line.end += offset;
    for (const word of line.words) { word.start += offset; word.end += offset; }
  }
  for (const gap of result.gaps) { gap[0] += offset; gap[1] += offset; }
  for (const key of Object.keys(result.meta.anchors)) result.meta.anchors[key] += offset;
  for (const key of Object.keys(result.meta.repeat_anchors)) result.meta.repeat_anchors[key] += offset;
  for (const repeat of result.meta.unwritten_repeats || []) {
    repeat.refStart += offset;
    repeat.at = repeat.at.map(time => time + offset);
  }
}

async function analyzeAudio(job: JobSpec, progress: (stage: Stage, frac: number, force?: boolean) => void,
  tick: (key: string, start: number) => void, cancel: () => void): Promise<AcousticResult> {
  const maxS = job.maxSeconds ?? 900;
  const start = job.startSeconds ?? 0;

  let t0 = performance.now();
  progress('decode', 0, true);
  const mix = await ffmpegDecode(job.ffmpeg, job.audio, !!job.hls, 1, 16000, maxS, start);
  if (mix.length < 16000 * 5) throw new JobError('decode', 'audio is shorter than 5 seconds or could not be read');
  const dur = mix.length / 16000;
  let st: Float32Array | null = await ffmpegDecode(job.ffmpeg, job.audio, !!job.hls, 2, 44100, maxS, start);
  const N = st.length / 2;
  const L = new Float32Array(N), R = new Float32Array(N);
  for (let i = 0; i < N; i++) { L[i] = st[2 * i]; R[i] = st[2 * i + 1]; }
  st = null;
  tick('decode_s', t0);
  progress('decode', 1, true);

  t0 = performance.now();
  progress('runtime', 0, true);
  let ort: Ort;
  try { ort = loadOrt(job.runtimeDir, job.backend, job.threads); } catch (e: any) {
    throw new JobError('runtime', `engine failed to load: ${e?.message || e}`);
  }
  const opts = job.backend === 'native'
    // No arena (peak memory 3.0 -> 1.9 GB) and no memory pattern: with it, the second run of a session that
    // returns a large tensor (MDX) crashes the process under Electron's V8 sandbox.
    ? { intraOpNumThreads: job.threads, interOpNumThreads: 1, graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false }
    : { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const open = async (file: string) => {
    try { return await ort.InferenceSession.create(file, opts); } catch (e: any) {
      const m = String(e?.message || e);
      throw new JobError(/alloc|memory/i.test(m) ? 'memory' : 'model', `model ${path.basename(file)}: ${m}`);
    }
  };
  tick('runtime_s', t0);
  progress('runtime', 1, true);

  t0 = performance.now();
  progress('separate', 0, true);
  const sep = await open(path.join(job.separatorDir, 'UVR-MDX-NET-Voc_FT.onnx'));
  const [vl, vr] = await separateVocals(ort, sep, L, R, (f) => progress('separate', f), cancel);
  await sep.release?.();
  const inter = new Float32Array(2 * N);
  for (let i = 0; i < N; i++) { inter[2 * i] = vl[i]; inter[2 * i + 1] = vr[i]; }
  const vocal = await runFfmpeg(job.ffmpeg, ['-v', 'error', '-f', 'f32le', '-ac', '2', '-ar', '44100', '-i', 'pipe:0',
    '-f', 'f32le', '-ac', '1', '-ar', '16000', 'pipe:1'], Buffer.from(inter.buffer));
  (global as any).gc?.();
  tick('separate_s', t0);
  progress('separate', 1, true);

  t0 = performance.now();
  progress('emissions', 0, true);
  const parts: Part[] = [];
  for (const { lang, dir } of job.models) {
    const index = parts.length;
    const report = (f: number) => progress('emissions', (index + f) / job.models.length);
    const vocab = readXlsrVocab(path.join(dir, 'xlsr.vocab.json'), lang);
    const xs = await open(path.join(dir, 'xlsr.onnx'));
    const lp = await xlsrEmissions(ort, xs, vocal, true, (f) => report(f * (lang === 'ru' ? 0.6 : 1)), cancel);
    await xs.release?.();
    const part = { lp, vocab };
    if (lang === 'ru') {
      const gvoc = readGigaVocab(path.join(dir, 'giga.vocab.txt'));
      const gs = await open(path.join(dir, 'giga.onnx'));
      const g1 = await gigaEmissions(ort, gs, vocal, (f) => report(0.6 + 0.2 * f), cancel);
      const g2 = await gigaEmissions(ort, gs, mix, (f) => report(0.8 + 0.2 * f), cancel);
      await gs.release?.();
      part.lp = ensemble([part, { lp: g1, vocab: gvoc }, { lp: g2, vocab: gvoc }], vocal).lp;
    }
    parts.push(part);
  }
  const [first, second] = parts;
  const { lp, vocab: spec } = second ? bilingualEmissions(first, second) : first;
  tick('emissions_s', t0);
  progress('emissions', 1, true);

  return { vocal, lp, spec, dur };
}

async function run(job: JobSpec): Promise<void> {
  let lastSent = 0;
  let peakRss = process.memoryUsage.rss();
  const progress = (stage: Stage, frac: number, force = false) => {
    const now = Date.now();
    if (!force && now - lastSent < 250 && frac < 1) return;
    peakRss = Math.max(peakRss, process.memoryUsage.rss());
    lastSent = now;
    const [a, b] = WEIGHT[stage];
    send({ type: 'progress', stage, frac, overall: a + (b - a) * Math.max(0, Math.min(1, frac)) });
  };
  const T: Record<string, number> = {};
  const tick = (k: string, t0: number) => { T[k] = Math.round((performance.now() - t0) / 100) / 10; };
  const cancel = () => { /* the parent kills the process to cancel */ };
  const cached = readAcoustics(job.acousticCache);
  const acoustics = cached || await analyzeAudio(job, progress, tick, cancel);
  if (cached) T.acoustics_cached = 1;
  else saveAcoustics(job.acousticCache, acoustics);
  const { vocal, lp, spec, dur } = acoustics;
  const t0 = performance.now();
  progress('align', 0, true);
  const voiced = voicedMask(vocal, lp.T, -35, 2);
  maskSilence(lp, voiced, spec.blank);
  let result: AlignResult;
  try {
    result = alignLyrics({
      logp: lp, spec, lines: job.lines, vocal, feats: repeatFeatures(vocal), voiced, dur,
      anchors: job.anchors ? { lines: new Map(job.anchors.lines), words: new Map(job.anchors.words) } : undefined,
    });
  } catch (e: any) {
    throw new JobError('align', String(e?.message || e));
  }
  offsetLyrics(result, job.startSeconds || 0);
  tick('align_s', t0);
  progress('align', 1, true);
  const lrc = toLrc(result, { title: job.meta?.title, artist: job.meta?.artist, tag: `SixteenCloud lyricsync ${job.lang}` });
  T.peak_rss_mib = Math.round(Math.max(peakRss, process.memoryUsage.rss()) / (1024 * 1024));
  send({ type: 'result', result, lang: job.lang, lrc, timings: T, backend: job.backend });
}

function onMessage(raw: any): void {
  const m = raw && raw.data !== undefined && raw.type === undefined ? raw.data : raw;
  if (!m || m.type !== 'run') return;
  run(m.job as JobSpec).then(() => setTimeout(() => process.exit(0), 50)).catch((e: any) => {
    const code = e instanceof JobError ? e.code : (/memory|alloc/i.test(String(e?.message)) ? 'memory' : 'internal');
    send({ type: 'error', code, message: String(e?.message || e) });
    setTimeout(() => process.exit(1), 50);
  });
}

if (port) port.on('message', onMessage);
else process.on('message', onMessage);
