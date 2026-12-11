import test from 'node:test';
import assert from 'node:assert/strict';
import { contrastRatio, readableTextOn, relativeLuminance } from '../dist/shared/contrast.js';

test('text on an accent takes whichever colour contrasts more', () => {
  assert.equal(readableTextOn('#ff5500'), '#0b0c0e');
  assert.equal(readableTextOn('#8fbde1'), '#0b0c0e');
  assert.equal(readableTextOn('#e0b040'), '#0b0c0e');
  assert.equal(readableTextOn('#1d4ed8'), '#ffffff');
  assert.equal(readableTextOn('#000'), '#ffffff');
});

test('contrast ratios match WCAG', () => {
  assert.equal(Math.round(contrastRatio('#ffffff', '#000000') * 10) / 10, 21);
  assert.equal(Math.round(contrastRatio('#ff5500', '#ffffff') * 100) / 100, 3.21);
  assert.equal(relativeLuminance('nope'), null);
  assert.ok(contrastRatio('#878d99', '#1e2128') >= 4.5, 'subtle text stays AA on raised surfaces');
});
