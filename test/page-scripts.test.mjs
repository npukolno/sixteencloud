import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { getExtrasScripts } from '../dist/renderer/overlays/extras.js';
import { getEqualizerOverlayScript } from '../dist/renderer/overlays/equalizer.js';
import { getGeoBypassOverlayScript } from '../dist/renderer/overlays/geo-bypass.js';
import { getPlayerToolsOverlayScript } from '../dist/renderer/overlays/player-tools.js';
import { getLyricsOverlayScript } from '../dist/renderer/overlays/lyrics.js';
import { getSidebarOverlayScript } from '../dist/renderer/overlays/sidebar.js';
import { getDownloaderOverlayScript } from '../dist/renderer/overlays/downloader.js';
import { getTitlebarScript } from '../dist/renderer/overlays/titlebar.js';
import { getImportOverlayScript } from '../dist/renderer/overlays/playlist-import.js';
import { getWinterSnowScript } from '../dist/renderer/overlays/winter-snow.js';

// Page scripts are template strings: an unescaped backslash or quote only
// shows up as a SyntaxError inside the page. Parse every one of them here.
function assertParses(name, source) {
  assert.equal(typeof source, 'string', name);
  assert.doesNotThrow(() => new Function(source), `${name} does not parse`);
}

test('every extra page script parses', () => {
  const scripts = getExtrasScripts();
  assert.ok(scripts.length > 0);
  for (const [name, source] of scripts) assertParses(name, source);
});

test('panel scripts touched by the UX work parse', () => {
  assertParses('equalizer', getEqualizerOverlayScript());
  assertParses('geo-bypass', getGeoBypassOverlayScript());
  assertParses('playlist-import', getImportOverlayScript());
  assertParses('player-tools', getPlayerToolsOverlayScript());
  assertParses('lyrics', getLyricsOverlayScript());
  assertParses('sidebar', getSidebarOverlayScript());
  assertParses('downloader', getDownloaderOverlayScript());
  assertParses('titlebar', getTitlebarScript());
});

test('winter snow honors the toggle and expires during an open session', () => {
  const deadline = new Date(2027, 0, 15).getTime();
  const row = { hidden: true };
  const toggle = { checked: false };
  const layers = new Set();
  const classes = new Set();
  const timers = new Map();
  const document = {
    documentElement: { classList: { add: name => classes.add(name), remove: name => classes.delete(name) } },
    getElementById: id => id === 'sc-set-winter-snow-row' ? row : toggle,
    addEventListener() {},
    removeEventListener() {},
    createElement() {
      return {
        get isConnected() { return layers.has(this); },
        style: { setProperty() {} },
        setAttribute() {},
        appendChild() {},
        remove() { layers.delete(this); },
      };
    },
    body: { appendChild: layer => layers.add(layer) },
  };
  let now = new Date(2026, 11, 12).getTime();
  let nextTimerId = 0;
  const context = {
    document,
    Date: { now: () => now },
    setTimeout(fn, ms) { timers.set(++nextTimerId, { fn, ms }); return nextTimerId; },
    clearTimeout: id => timers.delete(id),
  };
  const script = getWinterSnowScript();
  const setEnabled = runInNewContext(script, context);
  setEnabled(false);
  assert.equal(row.hidden, false);
  assert.equal(layers.size, 0);
  assert.ok(classes.has('sc-winter-season'));
  setEnabled(true);
  assert.equal(toggle.checked, true);
  assert.equal(layers.size, 1);
  setEnabled(false);
  assert.equal(layers.size, 0);
  setEnabled(true);
  for (const [id, timer] of timers) {
    assert.ok(timer.ms > 0 && timer.ms <= 2147483647);
    now += timer.ms;
    timers.delete(id);
    timer.fn();
  }
  assert.equal(now, deadline);
  assert.equal(layers.size, 0);
  assert.equal(row.hidden, true);
  assert.ok(!classes.has('sc-winter-season'));
  setEnabled(true);
  assert.equal(layers.size, 0);
  assert.equal(runInNewContext(script, context), undefined);
  assert.equal(timers.size, 0);
});

test('the shared playback snapshot picks up a player mounted after injection', () => {
  const timers = new Map();
  const watchers = new Map();
  const snapshots = [];
  const body = {};
  const selectors = new Map();
  let nextTimer = 0;
  class Observer {
    constructor(callback) { this.callback = callback; }
    observe(target) { watchers.set(target, this.callback); }
    disconnect() {
      for (const [target, callback] of watchers) if (callback === this.callback) watchers.delete(target);
    }
  }
  const window = {
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; },
    sixteenCloud: { sendTrackInfo: snapshot => snapshots.push(snapshot) },
  };
  const document = {
    body, querySelector: key => selectors.get(key) || null, querySelectorAll: () => [],
    addEventListener() {}, hidden: false,
  };
  const script = readFileSync(new URL('../dist/renderer/page/media-session.js', import.meta.url), 'utf8');
  runInNewContext(script, { window, document, navigator: {}, MutationObserver: Observer, clearTimeout: id => timers.delete(id) });
  assert.equal(window.__scPlayerState().title, '');

  const bar = { isConnected: true };
  let playing = true;
  const button = { classList: { contains: () => playing }, closest: () => button };
  selectors.set('.playControls', bar);
  selectors.set('.playControl, .playControls__play', button);
  selectors.set('.playbackSoundBadge__titleLink', { getAttribute: () => 'Live track', href: 'https://soundcloud.com/artist/track' });
  selectors.set('.playbackTimeline__progressWrapper', { getAttribute: key => key === 'aria-valuenow' ? '2' : '161' });
  const flush = () => {
    const timer = [...timers.entries()].find(([, event]) => event.ms === 80);
    assert.ok(timer, 'the DOM change should schedule a fast refresh');
    timers.delete(timer[0]);
    timer[1].fn();
  };
  watchers.get(body)([{ type: 'childList' }]);
  flush();
  assert.equal(snapshots.at(-1).title, 'Live track');
  assert.equal(snapshots.at(-1).position, 2);
  assert.equal(snapshots.at(-1).isPlaying, true);

  playing = false;
  watchers.get(bar)([{ type: 'attributes', target: button }]);
  flush();
  assert.equal(snapshots.at(-1).isPlaying, false);
});
