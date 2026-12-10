// Saved lyrics: one small JSON per track and language under <userData>/lyricsync/library.
// The Lyrics panel looks up versions by the same lowercase artist|title key.

import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { SyncSegment } from '../../shared/lyricsync/timing';

export interface SyncLine { t: number; end: number; text: string; match: number; guessed: boolean; words: Array<[number, string]> }
interface LyricsEntryBase {
  id: string;
  key: string;                 // artist|title, lower-case
  title: string;
  artist: string;
  url?: string;                // SoundCloud page, when made from a track
  lang: string;
  createdAt: string;
  text: string;
}
export interface SyncEntry extends LyricsEntryBase {
  duration: number;
  lrc: string;
  lines: SyncLine[];
  recognition: { score: number; heard_pct: number; level: string };
  anchors?: Record<string, number>;
  segment?: SyncSegment;
}
export type LyricsEntry = SyncEntry | LyricsEntryBase;
// Older builds used this marker for saved plain lyrics and sometimes wrote an LRC too.
type LegacyPlainEntry = LyricsEntryBase & { mode: 'transcribe'; lrc?: string };
export type SyncSummary = Omit<LyricsEntryBase, 'text'> & Pick<Partial<SyncEntry>, 'recognition' | 'duration' | 'anchors' | 'segment'> & {
  lineCount: number; size: number;
};

export const LIBRARY_CAP = 500;
const MAX_FILE = 2 * 1024 * 1024;

export function lyricsKey(artist: string, title: string): string {
  return `${artist}|${title}`.toLowerCase();
}

export class Library {
  constructor(private dir: string) {}

  private file(id: string): string {
    if (!/^[a-f0-9]{16}$/.test(id)) throw new Error('bad sync id');
    return path.join(this.dir, `${id}.json`);
  }

  static idFor(key: string, lang: string): string {
    return crypto.createHash('sha256').update(`${key}\n${lang}`).digest('hex').slice(0, 16);
  }

  private write(entry: LyricsEntry): void {
    const body = JSON.stringify(entry);
    if (body.length > MAX_FILE) throw new Error('sync too large');
    const tmp = this.file(entry.id) + '.tmp';
    fs.writeFileSync(tmp, body);
    fs.renameSync(tmp, this.file(entry.id));
  }

  save(e: Omit<SyncEntry, 'id' | 'createdAt'>): SyncEntry {
    fs.mkdirSync(this.dir, { recursive: true });
    const variant = e.segment ? `${e.lang}:${e.segment.start}:${e.segment.duration}` : e.lang;
    const entry = { ...e, id: Library.idFor(e.key, variant), createdAt: new Date().toISOString() };
    this.write(entry);
    this.trim();
    return entry;
  }

  updateTimings(entry: SyncEntry): void {
    this.write(entry);
  }

  private read(id: string): LyricsEntry | LegacyPlainEntry | null {
    try { return JSON.parse(fs.readFileSync(this.file(id), 'utf8')) as LyricsEntry | LegacyPlainEntry; } catch { return null; }
  }

  private ids(): string[] {
    try { return fs.readdirSync(this.dir).filter((n) => /^[a-f0-9]{16}\.json$/.test(n)).map((n) => n.slice(0, -5)); } catch { return []; }
  }

  private asPlainLyrics({ id, key, title, artist, url, lang, createdAt, text }: LegacyPlainEntry): LyricsEntryBase {
    return { id, key, title, artist, url, lang, createdAt, text };
  }

  get(id: string): LyricsEntry | null {
    const entry = this.read(id);
    return entry && 'mode' in entry && entry.mode === 'transcribe' ? this.asPlainLyrics(entry) : entry;
  }

  migratePlainLyrics(updateChoice: (entry: LyricsEntryBase, oldLrc?: string) => void): void {
    for (const id of this.ids()) {
      const entry = this.read(id);
      if (!entry || !('mode' in entry) || entry.mode !== 'transcribe') continue;
      const plain = this.asPlainLyrics(entry);
      updateChoice(plain, entry.lrc);
      this.write(plain);
    }
  }

  remove(id: string): void {
    fs.rmSync(this.file(id), { force: true });
  }

  /** Newest first. Unreadable files are skipped, never fatal. */
  list(): SyncSummary[] {
    const out: SyncSummary[] = [];
    for (const id of this.ids()) {
      try {
        const size = fs.statSync(this.file(id)).size;
        const e = this.get(id);
        if (!e) continue;
        if ('lrc' in e) {
          const { lrc: _l, text: _t, lines, ...rest } = e;
          out.push({ ...rest, lineCount: lines?.length || 0, size });
        } else {
          const { text, ...rest } = e;
          out.push({ ...rest, lineCount: text ? text.split(/\r?\n/).length : 0, size });
        }
      } catch { /* skip broken entry */ }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  byKey(key: string): LyricsEntry[] {
    return this.list().filter((s) => s.key === key).map((s) => this.get(s.id)).filter((e): e is LyricsEntry => !!e);
  }

  totalSize(): number {
    return this.list().reduce((s, e) => s + e.size, 0);
  }

  private trim(): void {
    const all = this.list();
    for (const e of all.slice(LIBRARY_CAP)) this.remove(e.id);
  }
}
