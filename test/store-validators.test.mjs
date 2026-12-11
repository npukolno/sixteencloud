import test from 'node:test';
import assert from 'node:assert/strict';
import { STORE_KEYS, validateStoreKey, validateStoreValue, validateOfflineQuickRequest } from '../dist/main/ipc/validators.js';

test('settings.ambient is a whitelisted boolean', () => {
  assert.equal(STORE_KEYS.has('settings.ambient'), true);
  assert.doesNotThrow(() => validateStoreKey('settings.ambient'));
  assert.doesNotThrow(() => validateStoreValue('settings.ambient', false));
  assert.throws(() => validateStoreValue('settings.ambient', 'yes'));
});

test('offline quick-save accepts only SoundCloud track pages and sanitises metadata', () => {
  const ok = validateOfflineQuickRequest({
    trackUrl: 'https://soundcloud.com/artist/track?in=artist/sets/x',
    title: '  Title ',
    artist: 'Artist',
    artworkUrl: 'https://i1.sndcdn.com/artworks-1-t500x500.jpg',
    duration: 215.4,
  });
  assert.deepEqual(ok, {
    trackUrl: 'https://soundcloud.com/artist/track?in=artist/sets/x',
    trackId: 'artist/track',
    title: 'Title',
    artist: 'Artist',
    artworkUrl: 'https://i1.sndcdn.com/artworks-1-t500x500.jpg',
    duration: 215.4,
  });
  const odd = validateOfflineQuickRequest({ trackUrl: 'https://soundcloud.com/a/b', artworkUrl: 'https://evil.example/x.jpg', duration: -1, title: 7 });
  assert.equal(odd.artworkUrl, '');
  assert.equal(odd.duration, 0);
  assert.equal(odd.title, '');
  assert.throws(() => validateOfflineQuickRequest({ trackUrl: 'http://soundcloud.com/a/b' }));
  assert.throws(() => validateOfflineQuickRequest({ trackUrl: 'https://soundcloud.com.evil.example/a/b' }));
  assert.throws(() => validateOfflineQuickRequest({ trackUrl: 'https://soundcloud.com/artist' }));
  assert.throws(() => validateOfflineQuickRequest(null));
});

test('writing a parent key validates every field like a child write', () => {
  assert.throws(() => validateStoreValue('settings', { accentColor: 'red;}' }));
  assert.throws(() => validateStoreValue('geoBypass', { proxyUrl: 'ftp://x' }));
  assert.throws(() => validateStoreValue('player', { speed: 99 }));
  assert.throws(() => validateStoreValue('settings', { unknownField: 1 }));
  assert.throws(() => validateStoreValue('adblocker', { blockedCount: 5 }));
  assert.throws(() => validateStoreValue('network', { dohMode: 'nope' }));
  assert.throws(() => validateStoreValue('discordRp', { enabled: 'x' }));
  assert.throws(() => validateStoreValue('settings', 'nope'));
  assert.doesNotThrow(() => validateStoreValue('settings', {
    startMinimized: false, launchOnStartup: false, accentColor: '#ff5500', autoUpdate: true, keybinds: {},
  }));
  assert.doesNotThrow(() => validateStoreValue('discordRp', { enabled: true, showTime: false }));
});

test('flags, lists and themes are type-checked', () => {
  for (const key of ['settings.launchOnStartup', 'settings.startMinimized', 'settings.autoUpdate', 'discordRp.enabled',
    'geoBypass.enabled', 'offlineCache.enabled', 'offlineCache.autoCache', 'history.enabled', 'firstLaunch']) {
    assert.doesNotThrow(() => validateStoreValue(key, true), key);
    assert.throws(() => validateStoreValue(key, 'yes'), undefined, key);
  }
  assert.doesNotThrow(() => validateStoreValue('adblocker.customRules', ['ads.example']));
  assert.throws(() => validateStoreValue('adblocker.whitelist', 'ads.example'));
  assert.throws(() => validateStoreValue('adblocker.customRules', [1]));
  assert.doesNotThrow(() => validateStoreValue('geoBypass.spoofCountry', 'DE'));
  assert.throws(() => validateStoreValue('geoBypass.spoofCountry', 'de;'));
  assert.doesNotThrow(() => validateStoreValue('themes.custom', { custom_1: { name: 'Mine', palette: { bg: '#112233' } } }));
  assert.throws(() => validateStoreValue('themes.custom', { custom_1: { name: 'Mine', palette: { bg: 'red;}' } } }));
  assert.throws(() => validateStoreValue('customCss.code', 42));
});
