import test from 'node:test';
import assert from 'node:assert/strict';
import { sniffImageMime, BG_DIM_RANGE, BG_BLUR_RANGE } from '../dist/shared/theme-background.js';
import { STORE_KEYS, validateStoreValue } from '../dist/main/ipc/validators.js';
import { PROFILE_KEYS } from '../dist/main/ipc/profile-backup.js';

const bytes = (...b) => Uint8Array.from(b);

test('background pictures are recognised by their leading bytes, not the name', () => {
  assert.equal(sniffImageMime(bytes(0xff, 0xd8, 0xff, 0xe0)), 'image/jpeg');
  assert.equal(sniffImageMime(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)), 'image/png');
  assert.equal(sniffImageMime(new TextEncoder().encode('GIF89a....')), 'image/gif');
  assert.equal(sniffImageMime(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ')), 'image/webp');
  assert.equal(sniffImageMime(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')), null);
  assert.equal(sniffImageMime(new TextEncoder().encode('RIFF\0\0\0\0WAVEfmt ')), null);
  assert.equal(sniffImageMime(bytes(0xff, 0xd8)), null);
});

test('background dim and blur are whitelisted, bounded numbers that survive a profile backup', () => {
  for (const [key, range] of [['themes.bgDim', BG_DIM_RANGE], ['themes.bgBlur', BG_BLUR_RANGE]]) {
    assert.equal(STORE_KEYS.has(key), true);
    assert.equal(PROFILE_KEYS.includes(key), true);
    assert.doesNotThrow(() => validateStoreValue(key, range.min));
    assert.doesNotThrow(() => validateStoreValue(key, range.max));
    assert.throws(() => validateStoreValue(key, range.max + 1));
    assert.throws(() => validateStoreValue(key, -1));
    assert.throws(() => validateStoreValue(key, '10'));
    assert.throws(() => validateStoreValue(key, Number.NaN));
  }
  assert.doesNotThrow(() => validateStoreValue('themes', { active: 'default', custom: {}, bgDim: 30, bgBlur: 8 }));
});
