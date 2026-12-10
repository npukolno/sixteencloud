import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

const require = createRequire(import.meta.url);
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-media-test-'));
const store = new Map();
const handlers = new Map();
const app = new EventEmitter();
app.getPath = () => dataDir;
const ipcMain = new EventEmitter();
ipcMain.handle = (channel, fn) => handlers.set(channel, fn);
let fetchMedia;
let playlistApi = {};
const electron = { app, ipcMain, net: { fetch: (...args) => fetchMedia(...args) } };
const nativeLoad = Module._load;
Module._load = function (name, parent, ...args) {
  if (name === 'electron') return electron;
  if (name === './ipc' && parent?.filename.endsWith('offline-cache.js')) {
    return { getStore: () => store, ...require('../dist/main/ipc/net.js') };
  }
  if (name === './store') return { getStore: () => store };
  if (name === './soundcloud-api' && parent?.filename.endsWith('downloader.js')) {
    return { ...nativeLoad.call(this, name, parent, ...args), storedOAuthToken: () => '', resolveTrackStream: async () => ({
      audioUrl: 'https://cf-media.sndcdn.com/queue', trackData: {},
    }), scResolve: (...args) => playlistApi.resolve(...args),
    scApiFetch: (...args) => playlistApi.fetch(...args),
    resolveTrackStreamById: (...args) => playlistApi.stream(...args) };
  }
  if (name.endsWith('logger')) return { logWarn() {}, logInfo() {} };
  return nativeLoad.call(this, name, parent, ...args);
};
let downloader, offline, offlinePlayer, lyrics;
try {
  downloader = require('../dist/main/ipc/downloader.js');
  offline = require('../dist/main/offline-cache.js');
  offlinePlayer = require('../dist/main/offline-player.js');
  lyrics = require('../dist/main/ipc/lyrics.js');
} finally {
  Module._load = nativeLoad;
}

test.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
const mediaUrl = id => 'https://cf-media.sndcdn.com/' + id;
const request = { trackId: 'artist/song', trackUrl: 'https://soundcloud.com/artist/song', title: 'Song', artist: 'Artist', quality: '128', artworkUrl: '' };
const browserWindow = () => Object.assign(new EventEmitter(), {
  isDestroyed: () => false, webContents: Object.assign(new EventEmitter(), { send() {}, mainFrame: { origin: 'https://soundcloud.com' } }),
});

test('playlist archives preserve previous files and choose unique names concurrently', async () => {
  const dir = fs.mkdtempSync(path.join(dataDir, 'playlist-'));
  const input = path.join(dir, 'fixture.mp3');
  fs.writeFileSync(input, 'ID3 audit audio');
  const previous = path.join(dir, 'Set.zip');
  fs.writeFileSync(previous, 'previous archive');
  const saved = await Promise.all([downloader.publishPlaylist([input], dir, 'Set'), downloader.publishPlaylist([input], dir, 'Set')]);
  assert.deepEqual(saved.map(file => path.basename(file)).sort(), ['Set (2).zip', 'Set (3).zip']);
  assert.equal(fs.readFileSync(previous, 'utf8'), 'previous archive');
  for (const file of saved) assert.equal(fs.readFileSync(file).subarray(0, 2).toString(), 'PK');
  assert.ok(!fs.readdirSync(dir).some(file => file.endsWith('.part')));
});

test('source audio downloads keep progressive bytes and their real extension', async () => {
  const dir = fs.mkdtempSync(path.join(dataDir, 'source-'));
  const bytes = Buffer.from('OggS example');
  fetchMedia = async () => new Response(bytes);
  const saved = await downloader.downloadAndConvertTrack({
    request: { ...request, quality: 'original' }, outputDir: dir, token: '',
    resolved: { audioUrl: mediaUrl('source.ogg'), trackData: {} },
  });
  assert.equal(path.extname(saved), '.ogg');
  assert.deepEqual(fs.readFileSync(saved), bytes);
});

test('a failed download preserves an existing file with the same name', async () => {
  const dir = fs.mkdtempSync(path.join(dataDir, 'failed-'));
  const old = path.join(dir, 'Artist - Song.mp3');
  fs.writeFileSync(old, 'existing file');
  fetchMedia = async () => new Response(null, { status: 503 });
  await assert.rejects(downloader.downloadAndConvertTrack({
    request, outputDir: dir, token: '', resolved: { audioUrl: mediaUrl('broken'), trackData: {} },
  }), /503/);
  assert.equal(fs.readFileSync(old, 'utf8'), 'existing file');
  assert.deepEqual(fs.readdirSync(dir), ['Artist - Song.mp3']);
});

test('two offline downloads keep both index entries, while a duplicate shares the transfer', async () => {
  const responses = new Map();
  fetchMedia = url => new Promise(resolve => responses.set(url, resolve));
  const track = id => ({ trackId: id, title: id, artist: 'Artist', artworkUrl: '', duration: 10, audioUrl: mediaUrl(id) });
  const first = offline.cacheTrack(track('cache-a'));
  const second = offline.cacheTrack(track('cache-b'));
  const duplicate = offline.cacheTrack(track('cache-a'));
  await Promise.resolve();
  assert.equal(responses.size, 2);
  responses.get(mediaUrl('cache-a'))(new Response('ID3 fixture-a'));
  assert.equal((await first).success, true);
  responses.get(mediaUrl('cache-b'))(new Response('ID3 fixture-b'));
  assert.equal((await second).success, true);
  assert.equal((await duplicate).success, true);
  assert.deepEqual(offline.getCachedTracks().map(track => track.trackId), ['cache-a', 'cache-b']);
  assert.equal(offline.offlineMedia(offline.offlineMediaId('cache-a')).size, 13);
});

test('an unavailable HLS destination cannot be published as offline audio', async () => {
  fetchMedia = async () => {
    const response = new Response('#EXTM3U\n#EXT-X-VERSION:3\n');
    Object.defineProperty(response, 'url', { value: 'https://example.invalid/playlist.m3u8' });
    return response;
  };
  const result = await offline.cacheTrack({ trackId: 'hls-track', title: 'HLS', artist: '', artworkUrl: '', duration: 0, audioUrl: mediaUrl('hls-track') });
  assert.equal(result.success, false);
  assert.match(result.error, /HLS stream URL/);
  assert.equal(offline.offlineMedia(offline.offlineMediaId('hls-track')), null);
});

test('offline cache startup reconstructs its index from saved media records', () => {
  store.set('offlineCache.tracks', []);
  offline.setupOfflineCache(browserWindow());
  assert.deepEqual(offline.getCachedTracks().map(track => track.trackId).sort(), ['cache-a', 'cache-b']);
});

test('offline audio accepts single byte ranges, including suffix ranges', () => {
  assert.deepEqual(offlinePlayer.parseMediaRange('bytes=4-30', 10), { start: 4, end: 9 });
  assert.deepEqual(offlinePlayer.parseMediaRange('bytes=-2', 10), { start: 8, end: 9 });
  assert.deepEqual(offlinePlayer.parseMediaRange('bytes=2-', 10), { start: 2, end: 9 });
  for (const range of ['bytes=-0', 'bytes=10-', 'bytes=3-1', 'bytes=0-1,4-5', 'bytes=-']) {
    assert.equal(offlinePlayer.parseMediaRange(range, 10), null);
  }
});

test('queue restores interrupted items, cancels active work and retries failures', async () => {
  const queueFile = path.join(dataDir, 'download-queue.json');
  fs.writeFileSync(queueFile, JSON.stringify({ paused: true, items: [{ request, status: 'downloading' }] }));
  const window = browserWindow();
  downloader.setupDownloaderIPC(window);
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const getQueue = () => handlers.get('download:queue-get')(event);
  const waitFor = async status => {
    for (let i = 0; i < 100 && getQueue().items[0].status !== status; i++) await delay(5);
    assert.equal(getQueue().items[0].status, status);
  };
  assert.equal(getQueue().paused, true);
  assert.equal(getQueue().items[0].status, 'pending');
  fetchMedia = (_url, { signal }) => new Promise((resolve, reject) => {
    if (signal.aborted) reject(signal.reason);
    else signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  await handlers.get('download:queue-resume')(event);
  await waitFor('downloading');
  await handlers.get('download:queue-cancel')(event, request.trackId);
  await waitFor('cancelled');
  fetchMedia = async () => new Response(null, { status: 503 });
  await handlers.get('download:queue-retry')(event, request.trackId);
  await waitFor('error');
  app.emit('will-quit');
  const saved = JSON.parse(fs.readFileSync(queueFile));
  assert.equal(saved.items[0].status, 'error');
  assert.match(saved.items[0].error, /503/);
});

test('SoundCloud distinguishes anonymous access, expired sign-in and regional restrictions', async () => {
  const { scApiFetch, soundCloudStatusError } = require('../dist/main/ipc/soundcloud-api.js');
  const calls = [];
  let anonymous = 200;
  fetchMedia = async (url, { headers }) => {
    if (url === 'https://soundcloud.com') return new Response('<script src="https://a-v2.sndcdn.com/assets/fixture.js"></script>');
    if (url.startsWith('https://a-v2.sndcdn.com/')) return new Response('client_id:"abcdefghijklmnopqrstuvwxyz123456"');
    const authorization = headers.get('Authorization');
    calls.push(authorization);
    return new Response(null, { status: authorization ? 401 : anonymous });
  };
  const url = cid => 'https://api-v2.soundcloud.com/tracks/1?client_id=' + cid;
  assert.equal((await scApiFetch(url, 'fixture')).status, 200);
  assert.deepEqual(calls, ['OAuth fixture', null]);
  anonymous = 404;
  assert.equal(soundCloudStatusError((await scApiFetch(url, 'fixture')).status).code, 'auth');
  anonymous = 451;
  assert.equal(soundCloudStatusError((await scApiFetch(url, 'fixture')).status).code, 'region');
  assert.equal(soundCloudStatusError(403).code, 'forbidden');
  assert.equal(soundCloudStatusError(404).code, 'unavailable');
  assert.equal(soundCloudStatusError(503).code, 'upstream');
});

test('an open private playlist uses its share token and retries only the failed tracks', async () => {
  const url = 'https://soundcloud.com/artist/sets/private';
  const dir = fs.mkdtempSync(path.join(dataDir, 'private-'));
  store.set('downloader.outputDir', dir);
  store.set('downloader.quality', 'original');
  const window = browserWindow();
  const reports = [];
  const streams = [];
  let fail = true;
  const playlist = { id: 9, title: 'Private set', secret_token: 'fixture-share',
    tracks: [{ id: 1, title: 'Available' }, { id: 2, title: 'Retry me' }] };
  window.webContents.getURL = () => url;
  window.webContents.executeJavaScript = async () => JSON.stringify(playlist);
  window.webContents.send = (channel, report) => { if (channel === 'download:complete') reports.push(report); };
  playlistApi = {
    resolve: async (_url, token) => {
      assert.equal(token, 'fixture-oauth');
      return { resp: new Response(null, { status: 404 }), data: null };
    },
    fetch: async (build, token) => {
      assert.equal(token, 'fixture-oauth');
      assert.equal(new URL(build('fixture-client')).searchParams.get('secret_token'), 'fixture-share');
      return Response.json(playlist);
    },
    stream: async (id, token) => {
      assert.equal(token, 'fixture-oauth');
      streams.push(id);
      if (id === 2 && fail) throw new Error('Temporary failure');
      return { audioUrl: mediaUrl(id), trackData: {} };
    },
  };
  fetchMedia = async () => new Response('ID3 fixture');
  downloader.setupDownloaderIPC(window);
  const request = handlers.get('download:playlist');
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  await request(event, url, 'fixture-oauth', false);
  assert.deepEqual(streams, [1, 2]);
  assert.equal(reports[0].total, 1);
  assert.deepEqual(reports[0].failures, [{ id: 2, title: 'Retry me', detail: 'Temporary failure' }]);
  assert.equal(path.basename(reports[0].zipPath), 'Private set.zip');
  fail = false;
  await request(event, url, 'fixture-oauth', true);
  assert.deepEqual(streams, [1, 2, 2]);
  assert.deepEqual(reports[1].failures, []);
  assert.equal(path.basename(reports[1].zipPath), 'Private set - retry.zip');
});

test('lyrics immediately return a matched synced result and abort outstanding providers', async () => {
  const window = browserWindow();
  lyrics.setupLyricsIPC(window);
  const pending = [];
  fetchMedia = (url, { signal }) => {
    if (url.includes('lrclib.net/api/get?')) {
      return Promise.resolve(Response.json({ trackName: 'Neon Skyline', artistName: 'Example Artist', duration: 209, plainLyrics: 'Hello there', syncedLyrics: '[00:01.00]Hello there' }));
    }
    return new Promise((resolve, reject) => {
      pending.push(signal);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  };
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const search = handlers.get('lyrics:fetch');
  const [a, b] = await Promise.all([
    search(event, 'Example Artist', 'Neon Skyline', 209, 'first'),
    search(event, 'Example Artist', 'Neon Skyline', 209, 'second'),
  ]);
  assert.equal(a.source, 'lrclib');
  assert.equal(a, b);
  assert.ok(pending.length > 0 && pending.every(signal => signal.aborted));
  window.emit('closed');
});

test('cancelling a lookup reaches active requests and lets the next lookup start', async () => {
  const window = browserWindow();
  lyrics.setupLyricsIPC(window);
  const active = [];
  fetchMedia = (_url, { signal }) => new Promise((resolve, reject) => {
    active.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const event = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
  const search = handlers.get('lyrics:fetch');
  const cancel = handlers.get('lyrics:cancel');
  const first = search(event, 'Another Artist', 'Different Song', 210, 'old');
  cancel(event, 'old');
  assert.deepEqual(await first, { lyrics: null });
  assert.ok(active.length > 0 && active.every(signal => signal.aborted));
  const count = active.length;
  const second = search(event, 'Another Artist', 'Different Song', 210, 'new');
  assert.ok(active.length > count);
  cancel(event, 'new');
  await second;
  window.emit('closed');
});

test('retiming shifts words, caps overlaps and keeps timestamps in track order', () => {
  const { retimeLines } = require('../dist/shared/lyricsync/timing.js');
  const { toLrc } = require('../dist/shared/lyricsync/pipeline.js');
  const lines = [
    { t: 1, end: 3, text: 'First', words: [[1.5, 'First']] },
    { t: 4, end: 5, text: 'Second', words: [[4.5, 'Second']] },
  ];
  const result = retimeLines(lines, [3, 4], 5);
  assert.deepEqual(result[0], { t: 3, end: 4, text: 'First', words: [[3.5, 'First']] });
  assert.equal(lines[0].t, 1);
  assert.throws(() => retimeLines(lines, [4, 3], 5), /in order/);
  assert.throws(() => retimeLines(lines, [1, 6], 5), /within the track/);
  assert.match(toLrc({ gaps: [], meta: { duration: 61 }, lines: [{ start: 59.999, text: 'First', words: [] }] }), /\[01:00\.00\]First/);
});
