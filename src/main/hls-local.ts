// Turn a remote HLS playlist into a local one: every segment, init section and
// key is downloaded through the caller's fetch (the app session: DoH, anti-DPI,
// geo proxy) and the playlist is rewritten to point at those files. ffmpeg then
// reads only files we wrote, so it never touches the network itself and a
// playlist entry can never point it at another file on disk.
// No electron imports: the tests load this under plain node.
import fs from 'fs';
import path from 'path';
import { isAllowedMediaUrl } from '../shared/security';

export type FetchToFile = (url: string, file: string, maxBytes: number, signal?: AbortSignal) => Promise<number>;
export type FetchText = (url: string, maxBytes: number, signal?: AbortSignal) => Promise<string>;

export interface LocalizeHlsOptions {
  playlist: string;
  playlistUrl: string;
  /** An empty directory owned by the caller. */
  dir: string;
  fetchToFile: FetchToFile;
  fetchText: FetchText;
  /** Upper bound for all downloaded bytes together. */
  maxBytes: number;
  signal?: AbortSignal;
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
}

const MAX_PLAYLIST_BYTES = 2 * 1024 * 1024;
const MAX_ENTRIES = 20_000;

function resolveMedia(uri: string, base: string): string {
  let url: string;
  try { url = new URL(uri, base).href; } catch { throw new Error('Invalid HLS entry'); }
  if (!isAllowedMediaUrl(url)) throw new Error('HLS entry outside the SoundCloud CDN');
  return url;
}

function extensionOf(url: string): string {
  const ext = path.extname(new URL(url).pathname).slice(1).toLowerCase();
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : 'bin';
}

/** Returns the path of the rewritten playlist inside `dir`. */
export async function localizeHls(opts: LocalizeHlsOptions): Promise<string> {
  let text = opts.playlist;
  let base = opts.playlistUrl;
  // A master playlist: follow its first variant (SoundCloud serves media playlists directly).
  if (/^#EXT-X-STREAM-INF/m.test(text)) {
    const variant = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
    if (!variant) throw new Error('Empty HLS master playlist');
    base = resolveMedia(variant, base);
    text = await opts.fetchText(base, MAX_PLAYLIST_BYTES, opts.signal);
    if (/^#EXT-X-STREAM-INF/m.test(text)) throw new Error('Nested HLS master playlist');
  }

  const jobs: Array<{ url: string; file: string }> = [];
  const local = (url: string, kind: string): string => {
    if (jobs.length >= MAX_ENTRIES) throw new Error('HLS playlist is too long');
    const name = `${kind}-${String(jobs.length).padStart(5, '0')}.${kind === 'key' ? 'key' : extensionOf(url)}`;
    jobs.push({ url, file: path.join(opts.dir, name) });
    return name;
  };
  const lines = text.split(/\r?\n/).map((raw) => {
    const line = raw.trim();
    if (!line) return '';
    if (line.startsWith('#EXT-X-MAP:') || line.startsWith('#EXT-X-KEY:')) {
      const kind = line.startsWith('#EXT-X-MAP:') ? 'init' : 'key';
      return line.replace(/URI="([^"]*)"/, (_m, uri: string) => `URI="${local(resolveMedia(uri, base), kind)}"`);
    }
    if (line.startsWith('#')) return line;
    return local(resolveMedia(line, base), 'seg');
  });
  if (!jobs.some((job) => path.basename(job.file).startsWith('seg-'))) throw new Error('HLS playlist has no segments');

  let total = 0;
  let done = 0;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < jobs.length) {
      const job = jobs[next++];
      opts.signal?.throwIfAborted();
      const bytes = await opts.fetchToFile(job.url, job.file, Math.max(1, opts.maxBytes - total), opts.signal);
      total += bytes;
      if (total > opts.maxBytes) throw new Error(`Audio exceeds ${opts.maxBytes} byte limit`);
      opts.onProgress?.(++done, jobs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(opts.concurrency ?? 4, jobs.length) }, worker));

  const out = path.join(opts.dir, 'index.m3u8');
  fs.writeFileSync(out, lines.join('\n'));
  return out;
}

/** ffmpeg input arguments for a playlist written by {@link localizeHls}. */
export function localHlsInputArgs(playlistFile: string): string[] {
  return ['-protocol_whitelist', 'file,crypto', '-allowed_extensions', 'ALL', '-f', 'hls', '-i', playlistFile];
}
