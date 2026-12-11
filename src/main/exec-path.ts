// Look a program up on PATH ourselves. Windows' own search starts in the
// current directory, so spawning a bare "ffmpeg" could run a file that happens
// to sit wherever the app was started from. No electron imports (tests).
import fs from 'fs';
import path from 'path';

export function findOnPath(
  name: string,
  pathEnv: string | undefined = process.env.PATH,
  platform: NodeJS.Platform = process.platform,
  exists: (file: string) => boolean = fs.existsSync,
): string | null {
  const lib = platform === 'win32' ? path.win32 : path.posix;
  const file = platform === 'win32' && !/\.exe$/i.test(name) ? `${name}.exe` : name;
  for (const dir of (pathEnv || '').split(platform === 'win32' ? ';' : ':')) {
    const clean = dir.trim().replace(/^"(.*)"$/, '$1');
    if (!clean || !lib.isAbsolute(clean)) continue;
    const candidate = lib.join(clean, file);
    try { if (exists(candidate)) return candidate; } catch { /* unreadable entry */ }
  }
  return null;
}
