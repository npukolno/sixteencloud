import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  AI_NUM_BINS,
  AI_SAMPLE_RATE,
  extractFakeprint,
  parseFakeprintWeights,
  predictAiProbability,
  trimHlsPlaylistByDuration,
} from '../dist/shared/ai-detector.js';

test('bundled fakeprint weights parse and score audio buffers', () => {
  const raw = fs.readFileSync(path.resolve('assets/ai-fakeprints.bin'));
  const model = parseFakeprintWeights(raw);
  assert.equal(model.weights.length, AI_NUM_BINS);
  assert.ok(Number.isFinite(model.bias));

  assert.throws(() => parseFakeprintWeights(new Uint8Array(16)), /Invalid fakeprint weights length/);

  // Buffer shorter than one FFT window returns null.
  assert.equal(extractFakeprint(new Float32Array(1000)), null);
  assert.equal(predictAiProbability(new Float32Array(1000), model), null);

  // 30 s synthetic sine sweep produces a valid probability in [0, 1].
  const pcm = new Float32Array(AI_SAMPLE_RATE * 30);
  for (let i = 0; i < pcm.length; i++) {
    pcm[i] = 0.25 * Math.sin((2 * Math.PI * 440 * i) / AI_SAMPLE_RATE);
  }
  const prob = predictAiProbability(pcm, model);
  assert.equal(typeof prob, 'number');
  assert.ok(prob >= 0 && prob <= 1, `expected probability in [0, 1], got ${prob}`);
});

test('trimHlsPlaylistByDuration keeps headers and only enough segments for the window', () => {
  const segments = Array.from({ length: 20 }, (_, i) => `#EXTINF:10.0,\nhttps://cf-hls-media.sndcdn.com/media/seg-${i}.m4s`).join('\n');
  const playlist = [
    '#EXTM3U',
    '#EXT-X-VERSION:7',
    '#EXT-X-TARGETDURATION:10',
    '#EXT-X-MAP:URI="https://cf-hls-media.sndcdn.com/media/init.mp4"',
    segments,
    '#EXT-X-ENDLIST',
  ].join('\n');

  const trimmed = trimHlsPlaylistByDuration(playlist, 45);
  assert.ok(trimmed.includes('#EXT-X-MAP:URI='), 'init section preserved');
  assert.ok(trimmed.endsWith('#EXT-X-ENDLIST'), 'endlist appended');
  const segLines = trimmed.split('\n').filter((l) => l.startsWith('https://'));
  assert.equal(segLines.length, 5, '5 x 10s segments cover 45s window');

  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=128000\nhttps://cf-hls-media.sndcdn.com/media/variant.m3u8';
  assert.equal(trimHlsPlaylistByDuration(master, 45), master);
});
