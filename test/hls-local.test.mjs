import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localHlsInputArgs, localizeHls } from '../dist/main/hls-local.js';

const BASE = 'https://cf-hls-media.sndcdn.com/playlist/abc/aac.m3u8';

function harness(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-hls-test-'));
  const fetched = [];
  const fetchToFile = async (url, file) => { fetched.push(url); fs.writeFileSync(file, 'x'); return 1; };
  const fetchText = async () => '#EXTM3U\n#EXTINF:5,\nseg-b.ts\n';
  return { dir, fetched, run: (playlist) => localizeHls({ playlist, playlistUrl: BASE, dir, fetchToFile, fetchText, maxBytes: 1000, ...extra }) };
}

test('HLS playlists are rewritten to files fetched through the app session', async () => {
  const h = harness();
  const out = await h.run([
    '#EXTM3U', '#EXT-X-KEY:METHOD=AES-128,URI="https://cf-hls-media.sndcdn.com/key/1"',
    '#EXT-X-MAP:URI="init.mp4"', '#EXTINF:10,', 'media/0.m4s?Policy=x', '#EXTINF:10,', '/playlist/abc/1.m4s', '#EXT-X-ENDLIST',
  ].join('\n'));
  const text = fs.readFileSync(out, 'utf8');
  assert.deepEqual(h.fetched, [
    'https://cf-hls-media.sndcdn.com/key/1',
    'https://cf-hls-media.sndcdn.com/playlist/abc/init.mp4',
    'https://cf-hls-media.sndcdn.com/playlist/abc/media/0.m4s?Policy=x',
    'https://cf-hls-media.sndcdn.com/playlist/abc/1.m4s',
  ]);
  assert.match(text, /URI="key-00000\.key"/);
  assert.match(text, /URI="init-00001\.mp4"/);
  assert.match(text, /^seg-00002\.m4s$/m);
  assert.doesNotMatch(text, /https?:/);
  assert.deepEqual(localHlsInputArgs(out).slice(0, 2), ['-protocol_whitelist', 'file,crypto']);
});

test('HLS entries outside the CDN or pointing at local files are refused', async () => {
  await assert.rejects(harness().run('#EXTM3U\n#EXTINF:5,\nfile:///etc/passwd\n'), /outside the SoundCloud CDN/);
  await assert.rejects(harness().run('#EXTM3U\n#EXTINF:5,\nhttps://evil.example/a.ts\n'), /outside the SoundCloud CDN/);
  await assert.rejects(harness().run('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="file:///c:/key"\n#EXTINF:5,\na.ts\n'), /outside/);
  await assert.rejects(harness().run('#EXTM3U\n#EXT-X-ENDLIST\n'), /no segments/);
});

test('a master playlist follows its first variant; the byte limit holds', async () => {
  const h = harness();
  const out = await h.run('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nvariant.m3u8\n');
  assert.deepEqual(h.fetched, ['https://cf-hls-media.sndcdn.com/playlist/abc/seg-b.ts']);
  assert.match(fs.readFileSync(out, 'utf8'), /seg-00000\.ts/);
  const big = harness({ fetchToFile: async (_u, file) => { fs.writeFileSync(file, 'x'); return 600; } });
  await assert.rejects(big.run('#EXTM3U\n#EXTINF:5,\na.ts\n#EXTINF:5,\nb.ts\n'), /byte limit/);
});
