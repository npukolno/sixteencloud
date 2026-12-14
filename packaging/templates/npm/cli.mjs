#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, mkdtemp, readFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

const assets = JSON.parse(await readFile(new URL('assets.json', import.meta.url)));
const asset = assets[process.platform];
if (!asset || process.arch !== 'x64') throw Error('SixteenCloud requires x64 Windows, Linux or macOS');
if (process.argv.length > 3 || (process.argv[2] && process.argv[2] !== '--download-only')) {
  throw Error('Usage: sixteencloud [--download-only]');
}
const url = assets.base + '.' + asset.ext;
const response = await fetch(url);
if (!response.ok) throw Error('Download failed: HTTP ' + response.status);
const dir = await mkdtemp(join(tmpdir(), 'sixteencloud-'));
const file = join(dir, url.split('/').pop());
await pipeline(response.body, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
const hash = createHash('sha256');
for await (const chunk of createReadStream(file)) hash.update(chunk);
if (hash.digest('hex') !== asset.sha256) {
  await unlink(file);
  throw Error('SHA256 mismatch');
}
console.log(file);
if (!process.argv[2]) {
  await chmod(file, 0o700);
  const mac = process.platform === 'darwin';
  const child = spawn(mac ? '/usr/bin/open' : file, mac ? [file] : [], { stdio: 'inherit' });
  child.on('exit', code => { process.exitCode = code ?? 1; });
}
