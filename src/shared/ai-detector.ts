// Local AI-generated track detector based on Spectral Fakeprints
// (ISMIR 2025 / lofcz/ai-music-detector, MIT). Pure module (no electron
// imports) so tests can load it under plain Node.

export const AI_SAMPLE_RATE = 16000;
export const AI_N_FFT = 8192;
export const AI_HOP_LENGTH = 4096;
export const AI_BIN_START = 512;  // 1000 Hz at 16 kHz / 8192
export const AI_BIN_END = 4096;   // 8000 Hz (inclusive -> 3585 bins)
export const AI_NUM_BINS = AI_BIN_END - AI_BIN_START + 1;
export const AI_MIN_SECONDS = 25;
export const AI_DEFAULT_THRESHOLD = 0.7;

const DB_MIN = -45.0;
const DB_POWER_MIN = 1e-10;
const DB_POWER_MAX = 1e6;
const MIN_FILTER_SIZE = 10;
const FAKEPRINT_MAX_DB = 5.0;
const FAKEPRINT_EPS = 1e-6;
const EXPECTED_FLOAT_COUNT = 1 + AI_NUM_BINS;

export interface FakeprintModel {
  bias: number;
  weights: Float32Array;
}

// Precomputed Hann window and radix-2 FFT tables for N = 8192.
const HANN = new Float64Array(AI_N_FFT);
for (let i = 0; i < AI_N_FFT; i++) {
  HANN[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / AI_N_FFT));
}

const BIT_REV = new Uint32Array(AI_N_FFT);
{
  const bits = Math.log2(AI_N_FFT);
  for (let i = 0; i < AI_N_FFT; i++) {
    let x = i;
    let r = 0;
    for (let b = 0; b < bits; b++) {
      r = (r << 1) | (x & 1);
      x >>= 1;
    }
    BIT_REV[i] = r;
  }
}

const COS_TABLE = new Float64Array(AI_N_FFT >> 1);
const SIN_TABLE = new Float64Array(AI_N_FFT >> 1);
for (let i = 0; i < (AI_N_FFT >> 1); i++) {
  const angle = (-2 * Math.PI * i) / AI_N_FFT;
  COS_TABLE[i] = Math.cos(angle);
  SIN_TABLE[i] = Math.sin(angle);
}

function fftInPlace(re: Float64Array, im: Float64Array): void {
  const n = AI_N_FFT;
  for (let i = 0; i < n; i++) {
    const j = BIT_REV[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = n / size;
    for (let i = 0; i < n; i += size) {
      let k = 0;
      for (let j = i; j < i + half; j++) {
        const l = j + half;
        const wr = COS_TABLE[k];
        const wi = SIN_TABLE[k];
        const tr = wr * re[l] - wi * im[l];
        const ti = wr * im[l] + wi * re[l];
        re[l] = re[j] - tr;
        im[l] = im[j] - ti;
        re[j] += tr;
        im[j] += ti;
        k += step;
      }
    }
  }
}

function reflectIndex(idx: number, len: number): number {
  if (len <= 1) return 0;
  let i = idx;
  const period = 2 * (len - 1);
  if (i < 0) i = -i;
  if (i >= period) i %= period;
  if (i >= len) i = period - i;
  return i;
}

/** Match scipy.ndimage.minimum_filter1d(..., size=10, mode='reflect'). */
function minimumFilter1d(input: Float64Array, size: number): Float64Array {
  const len = input.length;
  const out = new Float64Array(len);
  const left = Math.floor(size / 2);
  const right = size - 1 - left;
  for (let i = 0; i < len; i++) {
    let mn = Infinity;
    for (let d = -left; d <= right; d++) {
      let j = i + d;
      if (j < 0) j = -j - 1;
      else if (j >= len) j = 2 * len - 1 - j;
      if (j < 0) j = 0;
      else if (j >= len) j = len - 1;
      const v = input[j];
      if (v < mn) mn = v;
    }
    out[i] = mn;
  }
  return out;
}

/** Parse binary Float32LE weights file: [bias, w_0, ..., w_3584]. */
export function parseFakeprintWeights(data: Uint8Array): FakeprintModel {
  if (data.byteLength !== EXPECTED_FLOAT_COUNT * 4) {
    throw new Error(`Invalid fakeprint weights length: expected ${EXPECTED_FLOAT_COUNT * 4}, got ${data.byteLength}`);
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const bias = view.getFloat32(0, true);
  const weights = new Float32Array(AI_NUM_BINS);
  for (let i = 0; i < AI_NUM_BINS; i++) {
    weights[i] = view.getFloat32(4 * (i + 1), true);
  }
  return { bias, weights };
}

/** Extract normalized 3585-bin spectral fakeprint from mono 16 kHz float PCM. */
export function extractFakeprint(pcm: Float32Array): Float32Array | null {
  const len = pcm.length;
  if (len < AI_N_FFT) return null;

  const pad = AI_N_FFT >> 1;
  const paddedLen = len + 2 * pad;
  const numFrames = Math.floor((paddedLen - AI_N_FFT) / AI_HOP_LENGTH) + 1;
  if (numFrames <= 0) return null;

  const re = new Float64Array(AI_N_FFT);
  const im = new Float64Array(AI_N_FFT);
  const avgDb = new Float64Array(AI_NUM_BINS);

  for (let frame = 0; frame < numFrames; frame++) {
    const start = frame * AI_HOP_LENGTH - pad;
    for (let i = 0; i < AI_N_FFT; i++) {
      const sampleIdx = start + i;
      const s = sampleIdx >= 0 && sampleIdx < len ? pcm[sampleIdx] : pcm[reflectIndex(sampleIdx, len)];
      re[i] = s * HANN[i];
      im[i] = 0;
    }
    fftInPlace(re, im);
    for (let k = 0; k < AI_NUM_BINS; k++) {
      const bin = AI_BIN_START + k;
      let p = re[bin] * re[bin] + im[bin] * im[bin];
      if (p < DB_POWER_MIN) p = DB_POWER_MIN;
      else if (p > DB_POWER_MAX) p = DB_POWER_MAX;
      avgDb[k] += 10 * Math.log10(p);
    }
  }

  const invFrames = 1 / numFrames;
  for (let k = 0; k < AI_NUM_BINS; k++) {
    avgDb[k] *= invFrames;
  }

  const envelope = minimumFilter1d(avgDb, MIN_FILTER_SIZE);
  const residue = new Float32Array(AI_NUM_BINS);
  let maxVal = 0;
  for (let k = 0; k < AI_NUM_BINS; k++) {
    const env = envelope[k] < DB_MIN ? DB_MIN : envelope[k];
    let r = avgDb[k] - env;
    if (r < 0) r = 0;
    else if (r > FAKEPRINT_MAX_DB) r = FAKEPRINT_MAX_DB;
    residue[k] = r;
    if (r > maxVal) maxVal = r;
  }

  const denom = maxVal + FAKEPRINT_EPS;
  for (let k = 0; k < AI_NUM_BINS; k++) {
    residue[k] /= denom;
  }
  return residue;
}

/** Return probability in [0, 1] that the 16 kHz mono PCM is AI-generated. */
export function predictAiProbability(pcm: Float32Array, model: FakeprintModel): number | null {
  const fp = extractFakeprint(pcm);
  if (!fp) return null;
  let logit = model.bias;
  const w = model.weights;
  for (let i = 0; i < AI_NUM_BINS; i++) {
    logit += fp[i] * w[i];
  }
  if (logit >= 0) {
    const z = Math.exp(-logit);
    return 1 / (1 + z);
  }
  const z = Math.exp(logit);
  return z / (1 + z);
}

/**
 * Trim an HLS media playlist to only the first `maxSeconds` of audio so the
 * detector downloads a few hundred KB instead of the whole track. Master
 * playlists (#EXT-X-STREAM-INF) are returned unchanged so localizeHls can
 * follow the first variant.
 */
export function trimHlsPlaylistByDuration(playlist: string, maxSeconds: number): string {
  if (/^#EXT-X-STREAM-INF/m.test(playlist)) return playlist;
  const rawLines = playlist.split(/\r?\n/);
  const out: string[] = [];
  let accumulated = 0;
  let pendingDuration = 0;
  let sawSegment = false;
  let truncated = false;

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i].trim();
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const m = /^#EXTINF:([0-9]+(?:\.[0-9]+)?)/.exec(line);
      pendingDuration = m ? Number(m[1]) : 0;
      if (sawSegment && accumulated >= maxSeconds) {
        truncated = true;
        break;
      }
      out.push(line);
      continue;
    }
    if (line.startsWith('#')) {
      if (line === '#EXT-X-ENDLIST') {
        out.push(line);
        break;
      }
      out.push(line);
      continue;
    }
    // Segment URI
    out.push(line);
    sawSegment = true;
    accumulated += pendingDuration > 0 ? pendingDuration : 10;
    pendingDuration = 0;
    if (accumulated >= maxSeconds) {
      truncated = true;
      break;
    }
  }

  if (truncated && out[out.length - 1] !== '#EXT-X-ENDLIST') {
    out.push('#EXT-X-ENDLIST');
  }
  return out.join('\n');
}
