import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire, Module } from 'node:module';
import path from 'node:path';

test('native app icons return to normal when the app wakes after the winter deadline', t => {
  const require = createRequire(import.meta.url);
  const { WINTER_SEASON_END } = require('../dist/shared/winter-season.js');
  const powerMonitor = new EventEmitter();
  const winter = { isEmpty: () => false };
  const windowIcons = [];
  const trayIcons = [];
  const window = { isDestroyed: () => false, setIcon: icon => windowIcons.push(icon) };
  const tray = { isDestroyed: () => false, setImage: icon => trayIcons.push(icon) };
  const originalLoad = Module._load;
  const electron = {
    app: {},
    nativeImage: {
      createFromPath(file) {
        assert.equal(path.basename(path.dirname(file)), 'winter-icons');
        return winter;
      },
    },
    powerMonitor,
  };
  let setupSeasonalIcon, seasonalShortcutIcon;
  try {
    Module._load = (request, ...args) => request === 'electron' ? electron : originalLoad(request, ...args);
    ({ setupSeasonalIcon, seasonalShortcutIcon } = require('../dist/main/seasonal-icon.js'));
  } finally {
    Module._load = originalLoad;
  }

  const exe = 'C:/Apps/SixteenCloud.exe';
  const icon = 'C:/Apps/resources/winter.ico';
  const stock = { target: exe, icon: exe.toLowerCase(), iconIndex: 0 };
  const choose = (changes, winter) => seasonalShortcutIcon({ ...stock, ...changes }, exe, icon, winter);
  assert.equal(choose({}, true), icon);
  assert.equal(choose({ icon }, true), undefined);
  assert.equal(choose({ icon }, false), exe);
  assert.equal(choose({ target: 'C:/Other/SixteenCloud.exe' }, true), undefined);
  assert.equal(choose({ icon: 'custom.ico' }, true), undefined);
  assert.equal(choose({ icon: 'custom.ico' }, false), undefined);
  assert.equal(choose({ iconIndex: 2 }, true), undefined);

  let now = new Date(2026, 11, 12).getTime();
  t.mock.method(Date, 'now', () => now);
  setupSeasonalIcon(window, tray);
  assert.deepEqual(trayIcons, [winter]);
  if (process.platform !== 'darwin') assert.deepEqual(windowIcons, [winter]);

  now = WINTER_SEASON_END;
  powerMonitor.emit('resume');
  assert.equal(path.basename(path.dirname(trayIcons.at(-1))), 'icons');
  if (process.platform !== 'darwin') assert.equal(windowIcons.at(-1), trayIcons.at(-1));
  assert.equal(powerMonitor.listenerCount('resume'), 0);

  setupSeasonalIcon(window, tray);
  assert.equal(trayIcons.length, 2);
});
