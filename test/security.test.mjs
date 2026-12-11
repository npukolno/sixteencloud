import test from 'node:test';
import { assertMainRenderer } from '../dist/main/ipc/guard.js';
import assert from 'node:assert/strict';
import {
  isTrustedSoundCloudUrl,
  isTrustedOAuthUrl,
  isAllowedMediaUrl,
  isSafeExternalUrl,
  isPagePermissionAllowed,
  filterRemoteAdDomains,
  parseAdDomainList,
  mainWindowOpenDecision,
  mainWindowNavigateDecision,
} from '../dist/shared/security.js';

test('SoundCloud URL validation rejects lookalike hosts and insecure schemes', () => {
  assert.equal(isTrustedSoundCloudUrl('https://soundcloud.com/artist/track'), true);
  assert.equal(isTrustedSoundCloudUrl('https://api.soundcloud.com/tracks/1'), true);
  assert.equal(isTrustedSoundCloudUrl('https://evil-soundcloud.com/artist/track'), false);
  assert.equal(isTrustedSoundCloudUrl('http://soundcloud.com/artist/track'), false);
  assert.equal(isTrustedSoundCloudUrl('javascript:alert(1)'), false);
});

test('OAuth and media URL validation are HTTPS-only', () => {
  assert.equal(isTrustedOAuthUrl('https://accounts.google.com/o/oauth2'), true);
  assert.equal(isTrustedOAuthUrl('https://accounts.google.com.evil.test/'), false);
  assert.equal(isAllowedMediaUrl('https://cf-media.sndcdn.com/track.mp3'), true);
  assert.equal(isAllowedMediaUrl('https://evil.test/track.mp3'), false);
  assert.equal(isSafeExternalUrl('https://example.test/path'), true);
  assert.equal(isSafeExternalUrl('file:///etc/passwd'), false);
});
test('file and settings IPC require the trusted top frame', () => {
  const mainFrame = { origin: 'https://soundcloud.com' };
  const webContents = { mainFrame };
  const window = { webContents };
  assert.doesNotThrow(() => assertMainRenderer({ sender: webContents, senderFrame: mainFrame }, window));
  assert.throws(() => assertMainRenderer({ sender: webContents, senderFrame: { origin: mainFrame.origin } }, window));
  assert.throws(() => assertMainRenderer({ sender: webContents, senderFrame: null }, window));
  const otherWindow = { mainFrame: { origin: 'https://soundcloud.com' } };
  assert.throws(() => assertMainRenderer({ sender: otherWindow, senderFrame: otherWindow.mainFrame }, window), /Unauthorized/);
  mainFrame.origin = 'https://example.test';
  assert.throws(() => assertMainRenderer({ sender: webContents, senderFrame: mainFrame }, window));
});

test('page permissions: a short whitelist, SoundCloud main frame only', () => {
  assert.equal(isPagePermissionAllowed('notifications', 'https://soundcloud.com', true), true);
  assert.equal(isPagePermissionAllowed('clipboard-sanitized-write', 'https://soundcloud.com/discover', true), true);
  assert.equal(isPagePermissionAllowed('notifications', 'https://soundcloud.com', false), false);
  assert.equal(isPagePermissionAllowed('notifications', 'https://ads.example', true), false);
  for (const p of ['media', 'geolocation', 'clipboard-read', 'hid', 'openExternal', 'unknown']) {
    assert.equal(isPagePermissionAllowed(p, 'https://soundcloud.com', true), false, p);
  }
});

test('a remote ad list can never block SoundCloud, its CDNs or sign-in', () => {
  assert.deepEqual(
    filterRemoteAdDomains(['ads.example', 'soundcloud.com', 'api-v2.soundcloud.com', 'cloud', 'soundcloud.cloud', 'com',
      'sndcdn.com', 'cloudflare.com', 'Tracker.Example.', 'bad host', 42, 'google.com', 'doubleclick.net']),
    ['ads.example', 'tracker.example', 'doubleclick.net'],
  );
});

test('ad lists: plain, hosts, adblock rules and JSON are read; essentials and junk are dropped', () => {
  const text = [
    '# comment', '! adblock comment', '', 'ads.example', 'ads.example', 'Tracker.Example',
    '0.0.0.0 hosts.example  # inline', '127.0.0.1 localhost', '||rule.example^', '||opt.example^$third-party',
    '@@||allowed.example^', 'soundcloud.com', 'sndcdn.com', 'not a domain',
  ].join('\r\n');
  assert.deepEqual(parseAdDomainList(text), ['ads.example', 'tracker.example', 'hosts.example', 'rule.example']);
  assert.deepEqual(parseAdDomainList('{"domains":["a.example","soundcloud.com"]}'), ['a.example']);
  assert.deepEqual(parseAdDomainList('{"list":["b.example"]}'), ['b.example']);
  assert.deepEqual(parseAdDomainList('["c.example", 7]'), ['c.example']);
  assert.deepEqual(parseAdDomainList('{"broken": '), []);
  assert.deepEqual(parseAdDomainList('<html>404: Not Found</html>'), []);
});

test('main window navigation guard: SoundCloud stays, sign-in pops up, the rest goes to the browser', () => {
  assert.equal(mainWindowOpenDecision('about:blank'), 'auth-blank');
  assert.equal(mainWindowOpenDecision('https://soundcloud.com/discover'), 'load-in-main');
  assert.equal(mainWindowOpenDecision('https://accounts.google.com/o/oauth2/auth'), 'oauth-popup');
  assert.equal(mainWindowOpenDecision('https://example.com/'), 'external');
  assert.equal(mainWindowOpenDecision('file:///C:/Windows/notepad.exe'), 'deny');
  assert.equal(mainWindowOpenDecision('javascript:alert(1)'), 'deny');
  assert.equal(mainWindowNavigateDecision('https://soundcloud.com/you/likes'), 'allow');
  assert.equal(mainWindowNavigateDecision('https://soundcloud.com.evil.example/'), 'external');
  assert.equal(mainWindowNavigateDecision('https://accounts.google.com/'), 'external');
  assert.equal(mainWindowNavigateDecision('sixteencloud://x'), 'deny');
  assert.equal(mainWindowNavigateDecision('http://soundcloud.com/'), 'external');
});
