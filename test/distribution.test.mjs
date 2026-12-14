import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { usesDesktopUpdater } from '../dist/shared/update-policy.js';

test('only Windows and unmanaged AppImages use electron-updater', () => {
  assert.equal(usesDesktopUpdater('win32', {}), true);
  assert.equal(usesDesktopUpdater('darwin', {}), false);
  assert.equal(usesDesktopUpdater('linux', {}), false);
  assert.equal(usesDesktopUpdater('linux', { APPIMAGE: '/app' }), true);
  for (const key of ['SNAP', 'FLATPAK_ID', 'SIXTEENCLOUD_MANAGED']) {
    assert.equal(usesDesktopUpdater('linux', { APPIMAGE: '/app', [key]: '1' }), false);
  }
});

test('distribution uses versioned release files and rejects incomplete inputs', t => {
  const root = mkdtempSync(join(tmpdir(), 'sc-manifests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const version = JSON.parse(readFileSync('package.json')).version;
  const prefix = 'SixteenCloud.Setup.' + version;
  const read = file => readFileSync(join(root, file), 'utf8');
  const generate = () => execFileSync(process.execPath, ['scripts/distribution.mjs', 'all', root, root], { stdio: 'pipe' });
  const hash = ext => createHash('sha256').update(ext).digest('hex');
  for (const ext of ['rpm', 'deb', 'pacman', 'exe', 'exe.blockmap', 'zip', 'zip.blockmap', 'AppImage', 'linux-x64.tar.gz']) {
    writeFileSync(join(root, prefix + '.' + ext), ext);
  }
  for (const name of ['latest.yml', 'latest-linux.yml']) writeFileSync(join(root, name), name);
  assert.throws(generate, /latest-mac.yml/);
  writeFileSync(join(root, 'latest-mac.yml'), '');
  assert.throws(generate, /Empty release file/);
  writeFileSync(join(root, 'latest-mac.yml'), 'mac');
  generate();
  assert.equal(read('SHA256SUMS').trim().split('\n').length, 12);
  assert.ok(read('winget/ocb2016.SixteenCloud.installer.yaml').includes(hash('exe')));
  assert.ok(read('homebrew/Casks/sixteencloud.rb').includes(hash('zip')));
  assert.ok(read('nix/package.nix').includes(Buffer.from(hash('AppImage'), 'hex').toString('base64')));
  assert.ok(read('rpm/sixteencloud.spec').includes(prefix + '.linux-x64.tar.gz'));
  for (const path of ['snap/snap/snapcraft.yaml', 'flatpak/me.ocb2016.SixteenCloud.yml']) {
    assert.ok(read(path).includes(hash('linux-x64.tar.gz')));
  }
  assert.equal(JSON.parse(read('npm/package.json')).version, version);
  assert.equal(JSON.parse(read('npm/assets.json')).linux.sha256, hash('AppImage'));
  const cli = join(root, 'npm/cli.mjs');
  const mock = join(root, 'mock.mjs');
  const download = () => execFileSync(process.execPath, ['--import', pathToFileURL(mock).href, cli, '--download-only'], {
    env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root }, encoding: 'utf8', stdio: 'pipe',
  });
  if (process.arch === 'x64') {
    writeFileSync(mock, 'globalThis.fetch = async () => new Response("wrong")');
    assert.throws(download, /SHA256 mismatch/);
    writeFileSync(mock, 'globalThis.fetch = async url => new Response(url.split(".").pop())');
    assert.equal(readFileSync(download().trim(), 'utf8'), JSON.parse(read('npm/assets.json'))[process.platform].ext);
  }
});
