import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const [binary] = process.argv.slice(2);
if (!binary) throw new Error('Pass the path to the packaged SixteenCloud executable');
const root = await realpath(tmpdir());
const dir = await mkdtemp(path.join(root, 'sixteencloud-package-'));
const profile = path.join(dir, 'profile');
try {
  await mkdir(profile);
  await writeFile(path.join(profile, 'config.json'), JSON.stringify({
    language: 'ru',
    history: { enabled: true, tracks: [{ title: 'SixteenCloud migration fixture', artist: 'Fixture', trackUrl: 'https://soundcloud.com/fixture/track', timestamp: '2025-01-01T00:00:00.000Z', duration: 20 }] },
  }));
  const child = spawn(path.resolve(binary), [], {
    env: { ...process.env, SIXTEENCLOUD_PACKAGE_SMOKE_DIR: dir }, windowsHide: true, stdio: 'inherit',
  });
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, 40_000);
  const { code, signal } = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  }).finally(() => clearTimeout(timeout));
  if (timedOut) throw new Error('Packaged app did not finish the smoke test within 40 seconds');
  const reportText = await readFile(path.join(dir, 'result.json'), 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    throw new Error(`Packaged app exited before writing the smoke report (exit ${code ?? signal})`, { cause: error });
  });
  const report = JSON.parse(reportText);
  assert.equal(code, 0, JSON.stringify(report));
  assert.equal(report.ok, true);
  assert.equal(report.packaged, true);
  console.log('Packaged app, FFmpeg, profile migration, offline playback and session reset passed', report);
} finally {
  const resolved = await realpath(dir);
  if (path.dirname(resolved) === root && path.basename(resolved).startsWith('sixteencloud-package-')) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
