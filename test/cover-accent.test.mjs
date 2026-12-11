import test from 'node:test';
import assert from 'node:assert/strict';
import { dominantAccent } from '../dist/shared/cover-accent.js';

function image(pixels, order = 'bgra') {
  const buf = new Uint8Array(pixels.length * 4);
  pixels.forEach(([r, g, b, a = 255], i) => {
    buf.set(order === 'bgra' ? [b, g, r, a] : [r, g, b, a], i * 4);
  });
  return buf;
}

test('cover accent picks the dominant hue and reads BGRA by default', () => {
  const px = [...Array(60).fill([200, 40, 30]), ...Array(20).fill([30, 60, 200]), ...Array(20).fill([10, 10, 10])];
  assert.equal(dominantAccent(image(px)), '#c8281e');
  assert.equal(dominantAccent(image(px, 'rgba'), 'rgba'), '#c8281e');
});

test('cover accent prefers a vivid area over a larger dull one', () => {
  const px = [...Array(50).fill([120, 110, 95]), ...Array(30).fill([20, 200, 90])];
  assert.equal(dominantAccent(image(px)), '#14c85a');
});

test('cover accent keeps colourless covers grey and skips transparency', () => {
  assert.equal(dominantAccent(image([...Array(10).fill([100, 100, 100]), ...Array(10).fill([200, 200, 200])])), '#969696');
  assert.equal(dominantAccent(image([[255, 0, 0, 0], [0, 0, 255, 0]])), null);
  assert.equal(dominantAccent(new Uint8Array(0)), null);
});
