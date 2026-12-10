// Where an imported playlist comes from: link detection for the supported
// services and the parsers for their public pages and APIs. Pure (no fetch,
// no electron), so the tests can feed it saved responses.
import { MAX_IMPORT_TRACKS, decodeXml, splitArtistTitle, type ParsedImport, type SourceTrack } from './playlist-import';

export type SourceRef =
  | { service: 'deezer'; kind: 'playlist' | 'album' | 'track'; id: string }
  | { service: 'deezer'; kind: 'short'; url: string }
  | { service: 'spotify'; kind: 'playlist' | 'album' | 'track'; id: string }
  | { service: 'apple'; url: string }
  | { service: 'youtube'; list: string }
  | { service: 'bandcamp'; url: string }
  | { service: 'yandex'; kind: 'user-playlist'; owner: string; playlistKind: string }
  | { service: 'yandex'; kind: 'playlist'; uuid: string }
  | { service: 'yandex'; kind: 'album'; id: string }
  | { service: 'vk' | 'zvuk' | 'web'; url: string };

export type SourceService = SourceRef['service'];

/** Services whose pages need a signed-in browser window. */
export const BROWSER_ONLY: ReadonlySet<SourceService> = new Set(['vk']);

function hostOf(url: URL): string {
  return url.hostname.toLowerCase().replace(/^(www|m)\./, '');
}

export function detectSource(input: string): SourceRef | null {
  let url: URL;
  try { url = new URL(input.trim()); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  url.protocol = 'https:';
  const host = hostOf(url);
  const parts = url.pathname.split('/').filter(Boolean);
  const after = (...names: string[]) => { const at = parts.findIndex(p => names.includes(p)); return at >= 0 ? { kind: parts[at], id: parts[at + 1] || '' } : null; };

  if (host === 'deezer.com') {
    const found = after('playlist', 'album', 'track');
    return found && /^\d{1,20}$/.test(found.id) ? { service: 'deezer', kind: found.kind as 'playlist', id: found.id } : null;
  }
  if (host === 'link.deezer.com' || host === 'deezer.page.link' || host === 'dzr.page.link') {
    return { service: 'deezer', kind: 'short', url: `https://${url.hostname}${url.pathname}` };
  }
  if (host === 'open.spotify.com' || host === 'play.spotify.com') {
    const found = after('playlist', 'album', 'track');
    return found && /^[A-Za-z0-9]{10,40}$/.test(found.id) ? { service: 'spotify', kind: found.kind as 'playlist', id: found.id } : null;
  }
  if (host === 'music.apple.com' || host === 'itunes.apple.com') return { service: 'apple', url: url.href };
  if (host === 'youtube.com' || host === 'music.youtube.com' || host === 'youtu.be') {
    const list = url.searchParams.get('list') || '';
    return /^[\w-]{10,80}$/.test(list) ? { service: 'youtube', list } : null;
  }
  if (host.endsWith('.bandcamp.com') && (parts[0] === 'album' || parts[0] === 'track')) return { service: 'bandcamp', url: url.href };
  if (/^music\.yandex\.(ru|com|by|kz|uz)$/.test(host)) {
    if (parts[0] === 'users' && parts[2] === 'playlists' && parts[1] && /^\d{1,12}$/.test(parts[3] || '')) {
      return { service: 'yandex', kind: 'user-playlist', owner: decodeURIComponent(parts[1]), playlistKind: parts[3] };
    }
    if (parts[0] === 'playlists' && /^[\w.-]{8,80}$/.test(parts[1] || '')) return { service: 'yandex', kind: 'playlist', uuid: parts[1] };
    if (parts[0] === 'album' && /^\d{1,12}$/.test(parts[1] || '')) return { service: 'yandex', kind: 'album', id: parts[1] };
    return { service: 'web', url: url.href };
  }
  if (host === 'vk.com' || host === 'vk.ru' || host === 'boom.ru') return { service: 'vk', url: url.href };
  if (host === 'zvuk.com' || host === 'sber-zvuk.com') return { service: 'zvuk', url: url.href };
  return { service: 'web', url: url.href };
}

const clean = (value: unknown, max = 300) => typeof value === 'string' ? decodeXml(value).replace(/\s+/g, ' ').trim().slice(0, max) : '';
const cap = (tracks: SourceTrack[]) => tracks.filter(t => t.title).slice(0, MAX_IMPORT_TRACKS);

/** ISO 8601 duration (PT3M45S) to milliseconds. */
export function isoDuration(value: unknown): number | undefined {
  const match = typeof value === 'string' ? /^P(?:T)?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value) : null;
  if (!match) return undefined;
  const ms = ((Number(match[1] || 0) * 60 + Number(match[2] || 0)) * 60 + Number(match[3] || 0)) * 1000;
  return ms > 0 ? Math.round(ms) : undefined;
}

function clock(value: string): number | undefined {
  if (!/^\d{1,2}(:\d{2}){1,2}$/.test(value.trim())) return undefined;
  return value.trim().split(':').reduce((sum, part) => sum * 60 + Number(part), 0) * 1000;
}

function scriptJson(html: string, pattern: RegExp): unknown {
  const match = pattern.exec(html);
  if (!match) return null;
  try { return JSON.parse(match[1]); } catch { return null; }
}

/** Visit every object in a parsed JSON tree. */
function walk(node: unknown, visit: (value: Record<string, unknown>, key: string) => void, key = '', depth = 0): void {
  if (!node || typeof node !== 'object' || depth > 60) return;
  if (Array.isArray(node)) { for (const item of node) walk(item, visit, key, depth + 1); return; }
  visit(node as Record<string, unknown>, key);
  for (const [k, v] of Object.entries(node)) walk(v, visit, k, depth + 1);
}

export function parseDeezerTracks(data: unknown): SourceTrack[] {
  const list = (data as { data?: unknown })?.data;
  return Array.isArray(list) ? cap(list.map(t => ({
    title: clean(t?.title), artist: clean(t?.artist?.name), durationMs: Number(t?.duration) > 0 ? Number(t.duration) * 1000 : undefined,
  }))) : [];
}

/** Spotify's public embed page lists up to 100 tracks of a playlist or album. */
export function parseSpotifyEmbed(html: string): (ParsedImport & { limited: boolean }) | null {
  const data = scriptJson(html, /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/) as
    { props?: { pageProps?: { state?: { data?: { entity?: Record<string, unknown> } } } } } | null;
  const entity = data?.props?.pageProps?.state?.data?.entity;
  if (!entity) return null;
  const list = Array.isArray(entity.trackList) ? entity.trackList as Array<Record<string, unknown>> : [];
  const tracks = list.length ? list.map(t => ({ title: clean(t.title), artist: clean(t.subtitle), durationMs: Number(t.duration) > 0 ? Number(t.duration) : undefined }))
    : [{ title: clean(entity.title || entity.name), artist: clean((entity.artists as Array<{ name?: string }> | undefined)?.map(a => a.name).join(', ') || entity.subtitle), durationMs: Number(entity.duration) || undefined }];
  return { name: clean(entity.name || entity.title, 100), tracks: cap(tracks), limited: list.length >= 100 };
}

export function parseAppleMusic(html: string): ParsedImport | null {
  const data = scriptJson(html, /<script type="application\/json" id="serialized-server-data">([\s\S]*?)<\/script>/);
  const seen = new Set<string>();
  const tracks: SourceTrack[] = [];
  walk(data, item => {
    const kind = (item.contentDescriptor as { kind?: string } | undefined)?.kind;
    if (typeof item.title !== 'string' || typeof item.artistName !== 'string' || typeof item.duration !== 'number') return;
    if (kind && kind !== 'song' && kind !== 'musicVideo') return;
    const id = String(item.id ?? `${item.title}|${item.artistName}`);
    if (seen.has(id)) return;
    seen.add(id);
    tracks.push({ title: clean(item.title), artist: clean(item.artistName), durationMs: item.duration > 0 ? item.duration : undefined });
  });
  if (!tracks.length) return parseJsonLd(html);
  const ld = parseJsonLd(html);
  const title = /<meta property="og:title" content="([^"]*)"/.exec(html)?.[1];
  return { name: ld?.name || clean(title, 100), tracks: cap(tracks) };
}

const VIDEO_NOISE = /\s*[([]\s*(?:official\s*(?:music\s*)?(?:video|audio|visualizer|lyric\s*video)|(?:video\s*)?lyrics?(?:\s*video)?|audio|video\s*oficial|clip\s*officiel|performance\s*video|mv|m\/v|hd|hq|4k|visualizer|премьера[^)\]]*|клип|official)\s*[)\]]/gi;

function sameName(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  return !!norm(a) && !!norm(b) && (norm(a).includes(norm(b)) || norm(b).includes(norm(a)));
}

/** "Artist - Title (Official Video)" by "Artist - Topic" or "ArtistVEVO"; "Title - Artist" when the channel says so. */
export function parseVideoTitle(title: string, channel: string): SourceTrack {
  const text = clean(title).replace(VIDEO_NOISE, '').replace(/\s*\|\s*.*$/, '').trim();
  const owner = clean(channel).replace(/\s*-\s*(Topic|Тема)$/i, '').replace(/\s*VEVO$/i, '').trim();
  const split = splitArtistTitle(text);
  if (!split.artist) return { artist: owner, title: text };
  return owner && sameName(split.title, owner) && !sameName(split.artist, owner) ? { artist: split.title, title: split.artist } : split;
}

function lockupTrack(lockup: Record<string, unknown>): SourceTrack | null {
  const meta = (lockup.metadata as { lockupMetadataViewModel?: Record<string, unknown> } | undefined)?.lockupMetadataViewModel;
  const title = clean((meta?.title as { content?: string } | undefined)?.content);
  if (!title) return null;
  let channel = '';
  let durationMs: number | undefined;
  walk(meta?.metadata, item => {
    const content = (item.text as { content?: string } | undefined)?.content;
    if (!channel && typeof content === 'string' && Array.isArray((item.text as { commandRuns?: unknown }).commandRuns)) channel = content;
  });
  walk(lockup.contentImage, item => {
    if (durationMs === undefined && typeof item.text === 'string') durationMs = clock(item.text);
  });
  return { ...parseVideoTitle(title, channel), durationMs };
}

function playlistVideo(renderer: Record<string, unknown>): SourceTrack | null {
  const runs = (renderer.title as { runs?: Array<{ text?: string }>; simpleText?: string } | undefined);
  const title = clean(runs?.runs?.map(r => r.text).join('') || runs?.simpleText);
  if (!title) return null;
  const channel = clean((renderer.shortBylineText as { runs?: Array<{ text?: string }> } | undefined)?.runs?.map(r => r.text).join(''));
  const seconds = Number(renderer.lengthSeconds);
  return { ...parseVideoTitle(title, channel), durationMs: seconds > 0 ? seconds * 1000 : undefined };
}

/** Tracks and the next-page token from a YouTube playlist page or browse continuation. */
export function parseYouTubeItems(data: unknown): { tracks: SourceTrack[]; continuation: string } {
  const tracks: SourceTrack[] = [];
  let continuation = '';
  walk(data, (item, key) => {
    if (key === 'lockupViewModel' && item.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') { const t = lockupTrack(item); if (t) tracks.push(t); }
    if (key === 'playlistVideoRenderer') { const t = playlistVideo(item); if (t) tracks.push(t); }
    if (key === 'continuationCommand' && typeof item.token === 'string' && !continuation) continuation = item.token;
  });
  return { tracks, continuation };
}

export function parseYouTubePage(html: string): { name: string; tracks: SourceTrack[]; continuation: string; clientVersion: string } | null {
  const data = scriptJson(html, /var ytInitialData = (\{[\s\S]*?\});<\/script>/);
  if (!data) return null;
  const { tracks, continuation } = parseYouTubeItems(data);
  const name = clean((data as { metadata?: { playlistMetadataRenderer?: { title?: string } } }).metadata?.playlistMetadataRenderer?.title, 100);
  return { name, tracks, continuation, clientVersion: /"clientVersion":"([\d.]+)"/.exec(html)?.[1] || '2.20250101.00.00' };
}

export function parseBandcamp(html: string): ParsedImport | null {
  const raw = /data-tralbum="([^"]+)"/.exec(html)?.[1];
  if (!raw) return parseJsonLd(html);
  let data: { artist?: string; current?: { title?: string }; trackinfo?: Array<{ title?: string; duration?: number; artist?: string | null }> };
  try { data = JSON.parse(decodeXml(raw)); } catch { return null; }
  const tracks = (data.trackinfo || []).map(t => ({
    title: clean(t.title), artist: clean(t.artist || data.artist), durationMs: Number(t.duration) > 0 ? Math.round(Number(t.duration) * 1000) : undefined,
  }));
  return { name: clean(data.current?.title, 100), tracks: cap(tracks) };
}

function artistName(value: unknown): string {
  if (Array.isArray(value)) return value.map(artistName).filter(Boolean).join(', ');
  if (value && typeof value === 'object') return clean((value as { name?: unknown }).name);
  return clean(value);
}

/** schema.org MusicPlaylist / MusicAlbum embedded as JSON-LD (many music sites have it). */
export function parseJsonLd(html: string): ParsedImport | null {
  for (const [, body] of html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let data: unknown;
    try { data = JSON.parse(body.trim()); } catch { continue; }
    let found: ParsedImport | null = null;
    walk(data, item => {
      if (found || !['MusicPlaylist', 'MusicAlbum'].includes(String(item['@type']))) return;
      const albumArtist = artistName(item.byArtist);
      const raw = item.track as unknown;
      const list = Array.isArray(raw) ? raw : Array.isArray((raw as { itemListElement?: unknown })?.itemListElement)
        ? (raw as { itemListElement: unknown[] }).itemListElement : [];
      const tracks = list.map(entry => {
        const t = ((entry as { item?: unknown })?.item ?? entry) as Record<string, unknown>;
        return { title: clean(t?.name), artist: artistName(t?.byArtist) || albumArtist, durationMs: isoDuration(t?.duration) };
      });
      if (tracks.some(t => t.title)) found = { name: clean(item.name, 100), tracks: cap(tracks) };
    });
    if (found) return found;
  }
  return null;
}

export interface YandexTrack { title?: string; version?: string; durationMs?: number; artists?: Array<{ name?: string }> }

export function yandexTrack(track: YandexTrack | undefined): SourceTrack | null {
  if (!track?.title) return null;
  return {
    title: clean(track.version ? `${track.title} (${track.version})` : track.title),
    artist: clean((track.artists || []).map(a => a.name).filter(Boolean).join(', ')),
    durationMs: Number(track.durationMs) > 0 ? Number(track.durationMs) : undefined,
  };
}
