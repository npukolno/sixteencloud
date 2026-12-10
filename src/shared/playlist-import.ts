// Playlist import: parsing of pasted lists, CSV exports and source links, and
// scoring of SoundCloud search results against a source track. Pure, so the
// tests can load it under plain node.

export interface SourceTrack { title: string; artist: string; durationMs?: number }
export interface ParsedImport { name: string; tracks: SourceTrack[] }

export interface ScCandidate {
  id: number;
  title: string;
  artist: string;
  url: string;
  durationMs: number;
  artwork?: string;
  preview: boolean;
}

export type MatchStatus = 'matched' | 'uncertain' | 'missing';
export interface TrackMatch { source: SourceTrack; status: MatchStatus; candidates: Array<ScCandidate & { score: number }> }

export const MAX_IMPORT_TRACKS = 2000;
/** SoundCloud refuses larger playlists; bigger imports are split into parts. */
export const MAX_PLAYLIST_TRACKS = 500;

/** RFC 4180 CSV with the delimiter guessed from the header line. */
export function parseCsv(text: string): string[][] {
  const firstLine = text.slice(0, text.indexOf('\n') >>> 0);
  const delimiter = [',', ';', '\t'].map(d => [d, firstLine.split(d).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(cell => cell.trim())) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(cell => cell.trim())) rows.push(row);
  return rows;
}

const TITLE_HEADERS = ['track name', 'track title', 'song title', 'title', 'track', 'name', 'song', 'song name', 'трек', 'название', 'песня'];
const ARTIST_HEADERS = ['artist name(s)', 'artist names', 'artist name', 'artists', 'artist', 'исполнитель', 'исполнители', 'артист'];
const DURATION_HEADERS = ['duration (ms)', 'duration_ms', 'duration', 'length', 'time', 'длительность'];

function parseDuration(value: string, header: string): number | undefined {
  const text = value.trim();
  if (!text) return undefined;
  if (/^\d+(:\d{1,2}){1,2}$/.test(text)) return text.split(':').reduce((sum, part) => sum * 60 + Number(part), 0) * 1000;
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return header.includes('ms') || n > 10_000 ? n : n * 1000;
}

function cleanCell(value: string | undefined, max = 300): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Pasted text: a CSV export with a header, or one "Artist - Title" per line. */
export function parseImportText(text: string, fallbackName = ''): ParsedImport {
  const body = text.replace(/^\uFEFF/, '');
  const rows = parseCsv(body);
  const header = rows[0]?.map(h => h.trim().toLowerCase()) ?? [];
  const find = (names: string[]) => names.map(n => header.indexOf(n)).find(i => i >= 0) ?? -1;
  const titleAt = find(TITLE_HEADERS);
  const artistAt = find(ARTIST_HEADERS);
  if (rows.length > 1 && titleAt >= 0) {
    const durationAt = find(DURATION_HEADERS);
    const playlistAt = find(['playlist name', 'playlist', 'плейлист']);
    const tracks = rows.slice(1).map(row => ({
      title: cleanCell(row[titleAt]),
      artist: cleanCell(artistAt >= 0 ? row[artistAt]?.split(/\s*[;|]\s*|\\,/).join(', ') : ''),
      durationMs: durationAt >= 0 ? parseDuration(row[durationAt] || '', header[durationAt]) : undefined,
    })).filter(t => t.title).slice(0, MAX_IMPORT_TRACKS);
    return { name: cleanCell(playlistAt >= 0 ? rows[1][playlistAt] : fallbackName, 100), tracks };
  }
  const tracks = body.split(/\r?\n/).map(line => line.replace(/^\s*\d+[.)]\s+/, '').trim()).filter(Boolean).map(line => {
    const match = /^(.+?)\s+[-–—]\s+(.+)$/.exec(line);
    const duration = /\s+\(?(\d{1,2}:\d{2}(?::\d{2})?)\)?$/.exec(match ? match[2] : line);
    const strip = (s: string) => duration ? s.slice(0, s.length - duration[0].length) : s;
    return match
      ? { artist: cleanCell(match[1]), title: cleanCell(strip(match[2])), durationMs: duration ? parseDuration(duration[1], '') : undefined }
      : { artist: '', title: cleanCell(strip(line)), durationMs: duration ? parseDuration(duration[1], '') : undefined };
  }).filter(t => t.title).slice(0, MAX_IMPORT_TRACKS);
  return { name: cleanCell(fallbackName, 100), tracks };
}

/** Variants that should only match when the source asks for them. */
const VARIANT_WORDS = ['remix', 'cover', 'nightcore', 'slowed', 'sped up', 'speed up', 'reverb', 'live', 'karaoke', 'instrumental',
  'acoustic', '8d', 'bass boosted', 'mashup', 'edit', 'bootleg', 'flip', 'rmx', 'mix', 'megamix', 'dj set', 'ремикс', 'кавер', 'минус'];

export function normalizeText(value: string): string {
  return value.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/** Title without featuring credits, remaster notes and similar suffixes. */
export function coreTitle(title: string): string {
  return title
    .replace(/\s*[([](?:feat|ft|with|prod)\.?\s[^)\]]*[)\]]/gi, '')
    .replace(/\s+(?:feat|ft)\.?\s.+$/i, '')
    .replace(/\s*[([][^)\]]*(?:remaster|version|edit(?:ion)?|mono|stereo|deluxe|bonus|soundtrack|original score|from\s)[^)\]]*[)\]]/gi, '')
    .replace(/\s+-\s+(?:\d{4}\s+)?remaster(?:ed)?(?:\s+\d{4})?.*$/i, '')
    .trim();
}

export function searchQuery(track: SourceTrack): string {
  const artist = track.artist.split(/,|&| x | feat\.? /i)[0].trim();
  return `${artist} ${coreTitle(track.title)}`.trim().slice(0, 200);
}

function tokens(value: string): string[] {
  return normalizeText(value).split(' ').filter(Boolean);
}

function coverage(needle: string[], haystack: Set<string>): number {
  if (!needle.length) return 1;
  return needle.filter(t => haystack.has(t)).length / needle.length;
}

function hasVariant(text: string, word: string): boolean {
  return new RegExp(`(^|\\s)${word}(\\s|$)`).test(text);
}

/** Words in an upload title that say nothing about which recording it is. */
const NEUTRAL_WORDS = new Set(['feat', 'ft', 'featuring', 'prod', 'official', 'audio', 'video', 'music', 'lyrics', 'lyric', 'explicit', 'clean',
  'remastered', 'remaster', 'hq', 'hd', 'free', 'download', 'dl', 'out', 'now', 'new', 'single', 'version', 'the', 'and', 'x', 'with', 'original', 'mix']);

export function scoreCandidate(source: SourceTrack, candidate: ScCandidate): number {
  const candidateTitle = normalizeText(candidate.title).replace(/\b(original|extended|radio) mix\b/g, '$1');
  const candidateText = `${normalizeText(candidate.artist)} ${candidateTitle}`;
  const bag = new Set(candidateText.split(' '));
  const sourceTitle = tokens(coreTitle(source.title));
  const artists = source.artist.split(/,|&| x | feat\.? /i).map(a => a.trim()).filter(Boolean);
  const titleScore = coverage(sourceTitle, bag);
  const artistScore = artists.length ? Math.max(...artists.map(a => coverage(tokens(a), bag))) : 0.5;
  let durationScore = 0.5;
  if (source.durationMs && candidate.durationMs) {
    const diff = Math.abs(source.durationMs - candidate.durationMs) / 1000;
    durationScore = diff <= 3 ? 1 : diff <= 10 ? 0.75 : diff <= 30 ? 0.35 : 0;
  }
  // Words in the upload title that the source does not have: DJ mixes, other artists' edits, re-uploads with tags.
  const known = new Set([...tokens(source.title), ...tokens(source.artist)]);
  const titleWords = candidateTitle.split(' ').filter(Boolean);
  const noise = titleWords.length ? titleWords.filter(w => !known.has(w) && !NEUTRAL_WORDS.has(w) && !/^\d{4}$/.test(w)).length / titleWords.length : 0;
  const sourceText = normalizeText(source.title);
  const variants = VARIANT_WORDS.filter(w => hasVariant(candidateText, w) && !hasVariant(sourceText, w)).length;
  const official = artists.some(a => normalizeText(a) && normalizeText(a) === normalizeText(candidate.artist)) ? 0.08 : 0;
  const penalty = Math.min(0.5, variants * 0.25) + 0.4 * noise + (candidate.preview ? 0.3 : 0);
  const score = 0.45 * titleScore + 0.3 * artistScore + 0.25 * durationScore + official - penalty;
  return Math.max(0, Math.min(1, Math.round(score * 1000) / 1000));
}

export function rankCandidates(source: SourceTrack, candidates: ScCandidate[]): TrackMatch {
  const seen = new Set<number>();
  const ranked = candidates.filter(c => !seen.has(c.id) && seen.add(c.id))
    .map(c => ({ ...c, score: scoreCandidate(source, c) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
  const best = ranked[0]?.score ?? 0;
  return { source, status: best >= 0.8 ? 'matched' : best >= 0.5 ? 'uncertain' : 'missing', candidates: ranked };
}

/** Split a long track list into SoundCloud-sized playlists. */
export function playlistParts(name: string, ids: number[]): Array<{ title: string; ids: number[] }> {
  const parts: Array<{ title: string; ids: number[] }> = [];
  for (let i = 0; i < ids.length; i += MAX_PLAYLIST_TRACKS) parts.push({ title: name, ids: ids.slice(i, i + MAX_PLAYLIST_TRACKS) });
  return parts.length > 1 ? parts.map((p, i) => ({ ...p, title: `${name} (${i + 1})` })) : parts;
}

export function decodeXml(value: string): string {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) => {
    const k = e.toLowerCase();
    if (k[0] === '#') { const code = k[1] === 'x' ? parseInt(k.slice(2), 16) : Number(k.slice(1)); return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ''; }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" } as Record<string, string>)[k];
  });
}

/** "Artist - Title" from a display string or a file name. */
export function splitArtistTitle(value: string): SourceTrack {
  const text = cleanCell(value.replace(/\.(mp3|m4a|flac|ogg|opus|wav|aac|wma)$/i, '').replace(/^\d{1,3}[\s._-]+(?=\D)/, '').replace(/_/g, ' '));
  const match = /^(.+?)\s+[-–—]\s+(.+)$/.exec(text);
  return match ? { artist: match[1].trim(), title: match[2].trim() } : { artist: '', title: text };
}

function baseName(path: string): string {
  let name = path.split(/[\\/]/).pop() || path;
  try { name = decodeURIComponent(name); } catch { /* keep the raw name */ }
  return name.replace(/[?#].*$/, '');
}

export function parseM3u(text: string, fallbackName = ''): ParsedImport {
  let name = fallbackName;
  let pending: SourceTrack | null = null;
  const tracks: SourceTrack[] = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^#PLAYLIST:/i.test(line)) { name = cleanCell(line.slice(10), 100); continue; }
    const info = /^#EXTINF:\s*(-?\d+(?:\.\d+)?)[^,]*,(.*)$/i.exec(line);
    if (info) {
      const seconds = Number(info[1]);
      pending = { ...splitArtistTitle(info[2]), durationMs: seconds > 0 ? Math.round(seconds * 1000) : undefined };
      continue;
    }
    if (line.startsWith('#')) continue;
    tracks.push(pending?.title ? pending : splitArtistTitle(baseName(line)));
    pending = null;
  }
  return { name, tracks: tracks.filter(t => t.title).slice(0, MAX_IMPORT_TRACKS) };
}

export function parsePls(text: string, fallbackName = ''): ParsedImport {
  const entries = new Map<number, { file?: string; title?: string; length?: number }>();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(File|Title|Length)(\d+)\s*=\s*(.*)$/i.exec(line);
    if (!match) continue;
    const entry = entries.get(Number(match[2])) || {};
    const key = match[1].toLowerCase();
    if (key === 'file') entry.file = match[3].trim();
    else if (key === 'title') entry.title = match[3].trim();
    else entry.length = Number(match[3]);
    entries.set(Number(match[2]), entry);
  }
  const tracks = [...entries.entries()].sort((a, b) => a[0] - b[0]).map(([, e]) => ({
    ...splitArtistTitle(e.title || baseName(e.file || '')),
    durationMs: e.length && e.length > 0 ? e.length * 1000 : undefined,
  }));
  return { name: fallbackName, tracks: tracks.filter(t => t.title).slice(0, MAX_IMPORT_TRACKS) };
}

export function parseXspf(text: string, fallbackName = ''): ParsedImport {
  const tag = (block: string, name: string) => decodeXml(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(block)?.[1] || '').trim();
  const list = /<trackList>([\s\S]*?)<\/trackList>/i.exec(text)?.[1] || '';
  const head = text.slice(0, text.search(/<trackList>/i) >>> 0);
  const tracks = [...list.matchAll(/<track>([\s\S]*?)<\/track>/gi)].map(([, block]) => {
    const title = tag(block, 'title');
    const duration = Number(tag(block, 'duration'));
    const base = title ? { title, artist: tag(block, 'creator') } : splitArtistTitle(baseName(tag(block, 'location')));
    return { title: cleanCell(base.title), artist: cleanCell(base.artist), durationMs: duration > 0 ? duration : undefined };
  });
  return { name: cleanCell(tag(head, 'title') || fallbackName, 100), tracks: tracks.filter(t => t.title).slice(0, MAX_IMPORT_TRACKS) };
}

/** iTunes / Apple Music "Library.xml" (or an exported playlist .xml). One entry per user playlist. */
export function parseItunesXml(text: string, fallbackName = ''): ParsedImport[] {
  const value = (dict: string, key: string) => {
    const match = new RegExp(`<key>${key}</key>\\s*<(string|integer)>([\\s\\S]*?)</\\1>`).exec(dict);
    return match ? decodeXml(match[2]) : '';
  };
  const tracksStart = text.indexOf('<key>Tracks</key>');
  const playlistsStart = text.indexOf('<key>Playlists</key>');
  const trackArea = tracksStart >= 0 ? text.slice(tracksStart, playlistsStart > tracksStart ? playlistsStart : undefined) : '';
  const byId = new Map<string, SourceTrack>();
  for (const [, id, dict] of trackArea.matchAll(/<key>(\d+)<\/key>\s*<dict>([\s\S]*?)<\/dict>/g)) {
    const total = Number(value(dict, 'Total Time'));
    byId.set(id, { title: cleanCell(value(dict, 'Name')), artist: cleanCell(value(dict, 'Artist')), durationMs: total > 0 ? total : undefined });
  }
  const playlists: ParsedImport[] = [];
  if (playlistsStart >= 0) {
    for (const block of text.slice(playlistsStart).split(/<dict>\s*<key>Name<\/key>/).slice(1)) {
      if (/<key>(Master|Distinguished Kind)<\/key>/.test(block.slice(0, block.indexOf('<key>Playlist Items</key>') >>> 0))) continue;
      const name = decodeXml(/^\s*<string>([\s\S]*?)<\/string>/.exec(block)?.[1] || '');
      const ids = [...block.matchAll(/<key>Track ID<\/key>\s*<integer>(\d+)<\/integer>/g)].map(m => m[1]);
      const tracks = ids.map(id => byId.get(id)).filter((t): t is SourceTrack => !!t?.title);
      if (tracks.length) playlists.push({ name: cleanCell(name, 100), tracks: tracks.slice(0, MAX_IMPORT_TRACKS) });
    }
  }
  if (!playlists.length && byId.size) playlists.push({ name: fallbackName, tracks: [...byId.values()].filter(t => t.title).slice(0, MAX_IMPORT_TRACKS) });
  return playlists;
}

/** Spotify account data export (Playlist1.json / YourLibrary.json) or a plain array of {title, artist}. */
export function parseJsonExport(text: string, fallbackName = ''): ParsedImport[] {
  let data: unknown;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return []; }
  const str = (v: unknown) => typeof v === 'string' ? cleanCell(v) : '';
  const track = (raw: unknown): SourceTrack | null => {
    if (!raw || typeof raw !== 'object') return null;
    const o = raw as Record<string, unknown>;
    const inner = (o.track && typeof o.track === 'object' ? o.track : o) as Record<string, unknown>;
    const title = str(inner.trackName) || str(inner.title) || str(inner.name) || str(inner.track);
    const artistRaw = inner.artistName ?? inner.artist ?? inner.artists;
    const artist = Array.isArray(artistRaw) ? artistRaw.map(a => typeof a === 'string' ? a : str((a as { name?: unknown })?.name)).filter(Boolean).join(', ') : str(artistRaw);
    const ms = Number(inner.durationMs ?? inner.duration_ms ?? inner.msPlayed);
    return title ? { title, artist, durationMs: inner.msPlayed === undefined && ms > 0 ? ms : undefined } : null;
  };
  const list = (items: unknown) => (Array.isArray(items) ? items.map(track).filter((t): t is SourceTrack => !!t) : []).slice(0, MAX_IMPORT_TRACKS);
  const root = data as Record<string, unknown>;
  if (Array.isArray(root?.playlists)) {
    return root.playlists.map(p => ({ name: str((p as { name?: unknown }).name) || fallbackName, tracks: list((p as { items?: unknown }).items) })).filter(p => p.tracks.length);
  }
  const tracks = list(Array.isArray(data) ? data : root?.tracks ?? root?.items);
  return tracks.length ? [{ name: str(root?.name) || fallbackName, tracks }] : [];
}

/** Any supported playlist file, picked by extension and then by content. */
export function parseImportFile(fileName: string, text: string): ParsedImport[] {
  const ext = (/\.([a-z0-9]+)$/i.exec(fileName)?.[1] || '').toLowerCase();
  const name = cleanCell(baseName(fileName).replace(/\.[a-z0-9]+$/i, ''), 100);
  const head = text.slice(0, 2000).trimStart();
  if (ext === 'm3u' || ext === 'm3u8' || head.startsWith('#EXTM3U')) return [parseM3u(text, name)];
  if (ext === 'pls' || /^\[playlist\]/i.test(head)) return [parsePls(text, name)];
  if (ext === 'xspf' || /<playlist[^>]+xspf/i.test(head)) return [parseXspf(text, name)];
  if ((ext === 'xml' || head.startsWith('<?xml')) && /<plist/i.test(head)) return parseItunesXml(text, name);
  if (ext === 'json' || head.startsWith('{') || head.startsWith('[')) return parseJsonExport(text, name);
  return [parseImportText(text, name)];
}
