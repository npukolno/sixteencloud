import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const [channel = 'all', input = 'release', output = 'release/distribution'] = process.argv.slice(2);
const { version } = JSON.parse(await readFile('package.json'));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('Expected a stable version');
const prefix = 'SixteenCloud.Setup.' + version;
const channels = {
  winget: ['exe'], homebrew: ['zip'], nix: ['AppImage'], flatpak: ['linux-x64.tar.gz'],
  snap: ['linux-x64.tar.gz'], npm: ['exe', 'zip', 'AppImage'], rpm: [],
};
if (channel !== 'all' && !Object.hasOwn(channels, channel)) throw Error('Unknown channel');
const formats = { exe: 'EXE', zip: 'ZIP', AppImage: 'APPIMAGE', 'linux-x64.tar.gz': 'TAR' };
const values = {
  VERSION: version,
  BASE: 'https://github.com/npukolno/sixteencloud/releases/download/v' + version + '/' + prefix,
  DATE: new Date().toISOString().slice(0, 10),
};
const files = channel === 'all'
  ? [...Object.keys(formats), 'deb', 'rpm', 'pacman', 'exe.blockmap', 'zip.blockmap']
      .map(ext => prefix + '.' + ext).concat(['latest.yml', 'latest-linux.yml', 'latest-mac.yml'])
  : channels[channel].map(ext => prefix + '.' + ext);
const sums = [];
for (const name of files) {
  const path = join(input, name);
  if (!(await stat(path)).size) throw Error('Empty release file: ' + name);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  const digest = hash.digest('hex');
  sums.push(digest + '  ' + name);
  const key = formats[name.slice(prefix.length + 1)];
  if (key) values[key] = digest;
}
if (values.APPIMAGE) values.SRI = 'sha256-' + Buffer.from(values.APPIMAGE, 'hex').toString('base64');

for (const target of channel === 'all' ? Object.keys(channels) : [channel]) {
  const root = join('packaging/templates', target);
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    const dest = join(output, target, path.slice(root.length));
    const content = (await readFile(path, 'utf8')).replace(/\r\n/g, '\n').replace(/@([A-Z]+)@/g, (_, key) => {
      if (!values[key]) throw Error('Missing value: ' + key);
      return values[key];
    });
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, content);
    if (entry.name === 'cli.mjs') await chmod(dest, 0o755);
  }
  if (target === 'npm') await copyFile('LICENSE', join(output, 'npm/LICENSE'));
  if (target === 'snap') {
    const gui = join(output, 'snap/snap/gui');
    await mkdir(gui, { recursive: true });
    await copyFile('assets/icons/icon-512.png', join(gui, 'sixteencloud.png'));
    const desktop = await readFile('packaging/templates/linux/sixteencloud.desktop', 'utf8');
    await writeFile(join(gui, 'sixteencloud.desktop'), desktop.replace('Icon=sixteencloud', 'Icon=${SNAP}/meta/gui/sixteencloud.png'));
  }
}
if (channel === 'all') await writeFile(join(output, 'SHA256SUMS'), sums.join('\n') + '\n');
