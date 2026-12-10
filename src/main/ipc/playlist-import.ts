import { BrowserWindow, dialog, ipcMain, session } from 'electron';
import fs from 'fs';
import path from 'path';
import { CHROME_UA, IPC_CHANNELS, SOUNDCLOUD_API_V2 } from '../../shared/constants';
import {
  MAX_IMPORT_TRACKS, parseImportFile, playlistParts, rankCandidates, searchQuery, coreTitle,
  type ParsedImport, type ScCandidate, type SourceTrack, type TrackMatch,
} from '../../shared/playlist-import';
import {
  BROWSER_ONLY, detectSource, parseAppleMusic, parseBandcamp, parseDeezerTracks, parseJsonLd, parseSpotifyEmbed,
  parseYouTubeItems, parseYouTubePage, yandexTrack, type SourceRef, type YandexTrack,
} from '../../shared/playlist-sources';
import { isTrustedSoundCloudUrl } from '../../shared/security';
import { IMPORT_SERVICES, importService } from '../../shared/import-services';
import { logInfo, logWarn } from '../logger';
import { routeLikeMain } from '../network';
import { googleConfigured, googleConnected, googleLikes, googlePlaylists, googleSignIn, googleSignOut } from '../google-oauth';
import { assertMainRenderer, safeSend } from './guard';
import { eFetch, fetchWithTimeout, readResponseBuffer } from './net';
import { authHeaders, getClientId, scApiFetch, storedOAuthToken, withClientId } from './soundcloud-api';

export interface ImportResult { service: string; playlists: ParsedImport[]; limited?: boolean }

const IMPORT_PARTITION = 'persist:sixteencloud-import';
const MAX_PAGE_BYTES = 12 * 1024 * 1024;
const MAX_FILE_BYTES = 20 * 1024 * 1024;

export class ImportError extends Error {
  constructor(public readonly code: 'unsupported' | 'empty' | 'unreachable' | 'needs-window' | 'auth', message: string) { super(message); }
}

async function getText(url: string, init: RequestInit = {}, timeout = 20_000): Promise<string> {
  const headers = new Headers(init.headers);
  if (!headers.has('Accept-Language')) headers.set('Accept-Language', 'en-US,en;q=0.8,ru;q=0.6');
  let response: Response;
  try { response = await fetchWithTimeout(url, timeout, { ...init, headers }); } catch (error) {
    throw new ImportError('unreachable', `${new URL(url).hostname}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new ImportError('unreachable', `${new URL(url).hostname} answered ${response.status}`);
  return (await readResponseBuffer(response, MAX_PAGE_BYTES)).toString('utf8');
}

async function getJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  try { return JSON.parse(await getText(url, init)) as T; } catch (error) {
    if (error instanceof ImportError) throw error;
    throw new ImportError('unreachable', `${new URL(url).hostname} returned an unexpected answer`);
  }
}

async function loadDeezer(ref: Extract<SourceRef, { service: 'deezer' }>): Promise<ImportResult> {
  if (ref.kind === 'short') {
    const response = await eFetch(ref.url, { redirect: 'follow', signal: AbortSignal.timeout(15_000) }).catch(() => null);
    const target = response ? detectSource(response.url) : null;
    if (!target || target.service !== 'deezer' || target.kind === 'short') throw new ImportError('unsupported', 'The short link does not lead to a Deezer playlist');
    return loadDeezer(target);
  }
  const base = `https://api.deezer.com/${ref.kind}/${ref.id}`;
  const info = await getJson<{ title?: string; error?: { message?: string }; artist?: { name?: string }; duration?: number }>(base);
  if (info.error) throw new ImportError('empty', info.error.message || 'Deezer could not find this item');
  if (ref.kind === 'track') {
    return { service: 'deezer', playlists: [{ name: info.title || '', tracks: parseDeezerTracks({ data: [info] }) }] };
  }
  const tracks: SourceTrack[] = [];
  for (let index = 0; tracks.length < MAX_IMPORT_TRACKS; index += 100) {
    const page = await getJson<{ data?: unknown[]; next?: string }>(`${base}/tracks?limit=100&index=${index}`);
    const batch = parseDeezerTracks(page);
    tracks.push(...batch);
    if (!page.next || !batch.length) break;
  }
  return { service: 'deezer', playlists: [{ name: info.title || '', tracks: tracks.slice(0, MAX_IMPORT_TRACKS) }] };
}

async function loadSpotify(ref: Extract<SourceRef, { service: 'spotify' }>): Promise<ImportResult> {
  const parsed = parseSpotifyEmbed(await getText(`https://open.spotify.com/embed/${ref.kind}/${ref.id}`));
  if (!parsed?.tracks.length) throw new ImportError('empty', 'Spotify did not list any tracks (is the playlist public?)');
  if (parsed.limited) {
    // The embed stops at 100; the web player page scrolls through the rest.
    const full = await loadHiddenWindow(`https://open.spotify.com/${ref.kind}/${ref.id}`).then(win => extractFromWindow(win, true)).catch(() => null);
    if (full && full.tracks.length > parsed.tracks.length) return { service: 'spotify', playlists: [{ name: parsed.name || full.name, tracks: full.tracks }] };
  }
  return { service: 'spotify', playlists: [{ name: parsed.name, tracks: parsed.tracks }], limited: parsed.limited };
}

async function loadYouTube(list: string): Promise<ImportResult> {
  const html = await getText(`https://www.youtube.com/playlist?list=${encodeURIComponent(list)}&hl=en`, { headers: { Cookie: 'CONSENT=YES+1' } });
  const page = parseYouTubePage(html);
  if (!page) throw new ImportError('empty', 'YouTube did not return the playlist (is it public?)');
  const tracks = [...page.tracks];
  let continuation = page.continuation;
  for (let i = 0; continuation && tracks.length < MAX_IMPORT_TRACKS && i < 40; i++) {
    const data = await getJson<unknown>('https://www.youtube.com/youtubei/v1/browse?prettyPrint=false', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: page.clientVersion, hl: 'en' } }, continuation }),
    }).catch(error => { logWarn('[Import] YouTube continuation failed:', String(error)); return null; });
    if (!data) break;
    const next = parseYouTubeItems(data);
    tracks.push(...next.tracks);
    if (!next.tracks.length || next.continuation === continuation) break;
    continuation = next.continuation;
  }
  if (!tracks.length) throw new ImportError('empty', 'The YouTube playlist is empty or private');
  return { service: 'youtube', playlists: [{ name: page.name, tracks: tracks.slice(0, MAX_IMPORT_TRACKS) }] };
}

const YANDEX_API = 'https://api.music.yandex.net';

async function yandexFull(items: Array<{ id?: string | number; track?: YandexTrack }>): Promise<SourceTrack[]> {
  const out: SourceTrack[] = [];
  const missing = items.filter(i => !i.track && i.id != null).map(i => String(i.id));
  const fetched = new Map<string, YandexTrack>();
  for (let i = 0; i < missing.length; i += 100) {
    const body = new URLSearchParams({ 'track-ids': missing.slice(i, i + 100).join(',') });
    const data = await getJson<{ result?: Array<YandexTrack & { id?: string | number }> }>(`${YANDEX_API}/tracks`, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(),
    });
    for (const t of data.result || []) fetched.set(String(t.id), t);
  }
  for (const item of items) {
    const track = yandexTrack(item.track ?? fetched.get(String(item.id).split(':')[0]));
    if (track) out.push(track);
  }
  return out.slice(0, MAX_IMPORT_TRACKS);
}

async function loadYandex(ref: Extract<SourceRef, { service: 'yandex' }>): Promise<ImportResult> {
  type Playlist = { title?: string; tracks?: Array<{ id?: string | number; track?: YandexTrack }> };
  if (ref.kind === 'album') {
    const data = await getJson<{ result?: { title?: string; volumes?: YandexTrack[][] } }>(`${YANDEX_API}/albums/${ref.id}/with-tracks`);
    const tracks = (data.result?.volumes || []).flat().map(yandexTrack).filter((t): t is SourceTrack => !!t);
    return { service: 'yandex', playlists: [{ name: data.result?.title || '', tracks }] };
  }
  const url = ref.kind === 'user-playlist'
    ? `${YANDEX_API}/users/${encodeURIComponent(ref.owner)}/playlists/${ref.playlistKind}`
    : `${YANDEX_API}/playlist/${encodeURIComponent(ref.uuid)}`;
  const data = await getJson<{ result?: Playlist }>(url);
  return { service: 'yandex', playlists: [{ name: data.result?.title || '', tracks: await yandexFull(data.result?.tracks || []) }] };
}

/** Any page: JSON-LD first, then the service-specific parsers that understand its HTML. */
function parsePage(service: string, html: string): ParsedImport | null {
  return (service === 'apple' ? parseAppleMusic(html) : service === 'bandcamp' ? parseBandcamp(html) : null) ?? parseJsonLd(html);
}

export async function loadLink(input: string): Promise<ImportResult> {
  const ref = detectSource(input);
  if (!ref) throw new ImportError('unsupported', 'Not a link');
  if (BROWSER_ONLY.has(ref.service)) throw new ImportError('needs-window', `${ref.service} needs a signed-in window`);
  try {
    if (ref.service === 'deezer') return await loadDeezer(ref);
    if (ref.service === 'spotify') return await loadSpotify(ref);
    if (ref.service === 'youtube') return await loadYouTube(ref.list);
    if (ref.service === 'yandex') return await loadYandex(ref);
    const parsed = parsePage(ref.service, await getText(ref.url));
    if (parsed?.tracks.length) return { service: ref.service, playlists: [parsed] };
  } catch (error) {
    if (!(error instanceof ImportError) || error.code === 'unsupported') throw error;
    logWarn(`[Import] ${ref.service} direct load failed, trying a background window:`, error.message);
  }
  const rendered = await extractFromWindow(await loadHiddenWindow(sourcePageUrl(ref)), false).catch(() => null);
  if (rendered?.tracks.length) return { service: ref.service, playlists: [rendered] };
  throw new ImportError('needs-window', 'Could not read the playlist without opening the page');
}

function sourcePageUrl(ref: SourceRef): string {
  switch (ref.service) {
    case 'deezer': return ref.kind === 'short' ? ref.url : `https://www.deezer.com/${ref.kind}/${ref.id}`;
    case 'spotify': return `https://open.spotify.com/${ref.kind}/${ref.id}`;
    case 'youtube': return `https://www.youtube.com/playlist?list=${encodeURIComponent(ref.list)}`;
    case 'yandex': return ref.kind === 'album' ? `https://music.yandex.ru/album/${ref.id}`
      : ref.kind === 'playlist' ? `https://music.yandex.ru/playlists/${ref.uuid}` : `https://music.yandex.ru/users/${encodeURIComponent(ref.owner)}/playlists/${ref.playlistKind}`;
    default: return ref.url;
  }
}

// --- Browser window: pages that render client-side or need the user signed in ---

let importWindow: BrowserWindow | null = null;
let hiddenWindow: BrowserWindow | null = null;

async function prepareWindow(show: boolean): Promise<BrowserWindow> {
  const ses = session.fromPartition(IMPORT_PARTITION);
  await routeLikeMain(ses);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  const win = new BrowserWindow({
    width: 1100, height: 800, show, autoHideMenuBar: true, title: 'SixteenCloud',
    webPreferences: { partition: IMPORT_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.webContents.setUserAgent(CHROME_UA);
  win.webContents.setAudioMuted(true);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) void win.loadURL(url).catch(() => {}); return { action: 'deny' }; });
  return win;
}

export async function loadHiddenWindow(url: string): Promise<BrowserWindow> {
  if (hiddenWindow && !hiddenWindow.isDestroyed()) hiddenWindow.destroy();
  const win = await prepareWindow(false);
  hiddenWindow = win;
  setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 90_000);
  // Challenge pages redirect mid-load, which rejects loadURL; the final page still arrives.
  await win.loadURL(url).catch(error => logWarn('[Import] Window load:', String(error)));
  await new Promise(resolve => setTimeout(resolve, 1500));
  return win;
}

/**
 * Runs in the source page: scrolls through lazy lists and collects rows that
 * look like tracks (VK rows, Yandex Music and Zvuk track rows, generic
 * title/artist/duration rows), plus the page HTML for JSON-LD.
 */
const COLLECT_SCRIPT = `(async function(scroll) {
  var found = new Map();
  var text = function(el) { return el ? (el.getAttribute('title') || el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; };
  var clock = function(s) { var m = /^(\\d{1,2}):(\\d{2})(?::(\\d{2}))?$/.exec((s || '').trim()); if (!m) return 0; return (m[3] ? (+m[1] * 3600 + +m[2] * 60 + +m[3]) : (+m[1] * 60 + +m[2])) * 1000; };
  var add = function(title, artist, ms) { title = (title || '').trim(); if (!title) return; var key = artist + '|' + title; if (!found.has(key)) found.set(key, { title: title, artist: (artist || '').trim(), durationMs: ms || undefined }); };
  var artistsIn = function(row) {
    return Array.from(row.querySelectorAll('a[href*="/artist/"], a[href*="/artists/"]')).map(text).filter(Boolean)
      .filter(function(v, i, all) { return all.indexOf(v) === i; }).join(', ');
  };
  var rowClock = function(row) {
    var ms = 0;
    row.querySelectorAll('span, div, time').forEach(function(el) { if (!ms && el.children.length === 0) ms = clock(el.textContent); });
    return ms;
  };
  var TRACK_LINKS = 'a[href*="/track/"], a[href*="/song/"]';
  function collect() {
    document.querySelectorAll('[data-testid="tracklist-row"]').forEach(function(row) {
      add(text(row.querySelector('[data-testid="internal-track-link"]')), artistsIn(row), rowClock(row));
    });
    document.querySelectorAll(TRACK_LINKS).forEach(function(link) {
      // The row is the closest ancestor that also holds the artist links.
      var row = link.parentElement;
      for (var depth = 0; row && depth < 7 && !row.querySelector('a[href*="/artist/"], a[href*="/artists/"]'); depth++) row = row.parentElement;
      if (!row || row.querySelectorAll(TRACK_LINKS).length > 2) return;
      var artist = artistsIn(row);
      if (artist) add(text(link), artist, rowClock(row));
    });
    // Grid rows (Deezer, Apple Music, YouTube Music...): any row with an artist link; the title is the
    // title-marked cell, or the first text in the row that is not the artist, a number or a duration.
    document.querySelectorAll('[role="row"], [data-testid*="row" i], tr').forEach(function(row) {
      var artist = artistsIn(row);
      if (!artist || row.querySelectorAll('a[href*="/artist/"]').length > 12) return;
      var titleEl = row.querySelector('[data-testid*="title" i], ' + TRACK_LINKS);
      var title = titleEl ? text(titleEl) : '';
      if (!title) {
        var leaf = Array.from(row.querySelectorAll('span, div, a, p')).find(function(el) {
          if (el.children.length || el.closest('a[href*="/artist/"]')) return false;
          var value = text(el);
          return value && !clock(value) && !/^[0-9]+$/.test(value);
        });
        title = leaf ? text(leaf) : '';
      }
      if (title && title !== artist) add(title, artist, rowClock(row));
    });
    document.querySelectorAll('[data-audio]').forEach(function(row) {
      try { var a = JSON.parse(row.getAttribute('data-audio')); add(a[3], a[4], (+a[5] || 0) * 1000); } catch (e) {}
    });
    document.querySelectorAll('.audio_item, .audio_row').forEach(function(row) {
      add(text(row.querySelector('.ai_title, .audio_row__title_inner')), text(row.querySelector('.ai_artist, .audio_row__performers')),
        clock(text(row.querySelector('.ai_dur, .audio_row__duration'))) || (+(row.querySelector('.ai_dur') || {}).dataset?.dur || 0) * 1000);
    });
    var rows = document.querySelectorAll('[class*="track" i], [class*="Track"], [class*="song" i], [data-testid*="track" i], [role="row"]');
    rows.forEach(function(row) {
      if (row.querySelectorAll('[class*="track" i], [class*="Track"]').length > 3) return;
      var title = row.querySelector('[class*="title" i], [class*="name" i]:not([class*="artist" i])');
      var artist = row.querySelector('[class*="artist" i], [class*="performer" i], [class*="author" i], [class*="singer" i], [class*="subtitle" i]');
      if (!title || !artist || title.contains(artist) || artist.contains(title)) return;
      add(text(title), text(artist), rowClock(row));
    });
  }
  for (var wait = 0; wait < 20; wait++) {
    collect();
    if (found.size || document.querySelector('script[type="application/ld+json"]')) break;
    await new Promise(function(r) { setTimeout(r, 500); });
  }
  if (scroll) {
    var still = 0, last = -1;
    // Finding scroll containers walks the whole DOM, so it runs every tenth step; the whole read stops after 75 s.
    var scrollers = [], startedAt = Date.now();
    for (var i = 0; i < 400 && still < 8 && found.size < ${MAX_IMPORT_TRACKS} && Date.now() - startedAt < 75000; i++) {
      window.__scImportFound = found.size;
      if (i % 10 === 0) scrollers = Array.from(document.querySelectorAll('*')).filter(function(el) { return el.scrollHeight > el.clientHeight + 200 && /(auto|scroll)/.test(getComputedStyle(el).overflowY); });
      scrollers.concat([document.scrollingElement]).forEach(function(el) { if (el) el.scrollTop += Math.max(250, el.clientHeight * 0.45); });
      // Rows past the first page arrive as placeholders and fill in after a fetch.
      for (var settle = 0; settle < 12; settle++) {
        await new Promise(function(r) { setTimeout(r, 300); });
        collect();
        var pending = Array.from(document.querySelectorAll('[data-testid="tracklist-row"], [role="row"][aria-busy="true"]')).some(function(row) {
          return row.getAttribute('aria-busy') === 'true' || !row.querySelector('[data-testid="internal-track-link"]');
        });
        if (settle >= 1 && !pending) break;
      }
      if (found.size === last) still++; else { still = 0; last = found.size; }
    }
  }
  var og = document.querySelector('meta[property="og:title"]');
  var heading = document.querySelector('main h1, [role="main"] h1') || document.querySelector('h1');
  return { name: ((og && og.getAttribute('content')) || (heading && heading.textContent) || document.title || '').trim().slice(0, 100), tracks: Array.from(found.values()).slice(0, ${MAX_IMPORT_TRACKS}), html: document.documentElement.outerHTML.slice(0, ${MAX_PAGE_BYTES}) };
})`;

export async function extractFromWindow(win: BrowserWindow, scroll: boolean): Promise<ParsedImport | null> {
  if (win.isDestroyed()) return null;
  const url = win.webContents.getURL();
  const result = await Promise.race([
    win.webContents.executeJavaScript(`${COLLECT_SCRIPT}(${scroll})`, true),
    new Promise((_, reject) => setTimeout(() => reject(new ImportError('empty', 'The page took too long')), 240_000)),
  ]) as { name?: string; tracks?: SourceTrack[]; html?: string };
  const fromPage = parsePage(detectSource(url)?.service || 'web', String(result?.html || ''));
  const clean = (t: SourceTrack) => ({ title: String(t.title || '').slice(0, 300), artist: String(t.artist || '').slice(0, 300), durationMs: Number(t.durationMs) > 0 ? Number(t.durationMs) : undefined });
  const scraped = Array.isArray(result?.tracks) ? result.tracks.map(clean).filter(t => t.title) : [];
  const best = fromPage && fromPage.tracks.length >= scraped.length ? fromPage : { name: String(result?.name || ''), tracks: scraped };
  return best.tracks.length ? best : null;
}

// --- SoundCloud side: search, rank, create ---

interface ScSearchItem {
  id?: number; title?: string; duration?: number; full_duration?: number; policy?: string; permalink_url?: string; artwork_url?: string | null;
  user?: { username?: string }; publisher_metadata?: { artist?: string } | null;
}

function toCandidate(item: ScSearchItem): ScCandidate | null {
  if (!item.id || !item.title || !item.permalink_url || !isTrustedSoundCloudUrl(item.permalink_url)) return null;
  const duration = Number(item.duration) || 0;
  return {
    id: item.id, title: item.title.slice(0, 300), url: item.permalink_url,
    artist: (item.publisher_metadata?.artist || item.user?.username || '').slice(0, 300),
    durationMs: Number(item.full_duration) || duration, artwork: item.artwork_url || undefined,
    preview: item.policy === 'SNIP' || (duration > 0 && duration <= 31_000 && Number(item.full_duration) > duration + 1000),
  };
}

async function searchSoundCloud(query: string, signal: AbortSignal): Promise<ScCandidate[]> {
  const run = () => scApiFetch(cid => withClientId(`${SOUNDCLOUD_API_V2}/search/tracks?q=${encodeURIComponent(query)}&limit=10&linked_partitioning=1`, cid), undefined, signal);
  let response = await run();
  if (response.status === 429) { await new Promise(r => setTimeout(r, 2500)); response = await run(); }
  if (!response.ok) return [];
  const data = await response.json() as { collection?: ScSearchItem[] };
  return (data.collection || []).map(toCandidate).filter((c): c is ScCandidate => !!c);
}

export async function matchTracks(tracks: SourceTrack[], signal: AbortSignal, onProgress: (done: number) => void): Promise<TrackMatch[]> {
  const results: TrackMatch[] = new Array(tracks.length);
  let next = 0;
  let done = 0;
  async function worker(): Promise<void> {
    while (next < tracks.length && !signal.aborted) {
      const index = next++;
      const source = tracks[index];
      let candidates: ScCandidate[] = await searchSoundCloud(searchQuery(source), signal).catch(() => []);
      let match = rankCandidates(source, candidates);
      if (match.status !== 'matched' && source.artist) {
        const extra = await searchSoundCloud(coreTitle(source.title), signal).catch(() => []);
        candidates = candidates.concat(extra);
        match = rankCandidates(source, candidates);
      }
      results[index] = match;
      onProgress(++done);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  return results.filter(Boolean);
}

async function apiToken(): Promise<string> {
  const stored = storedOAuthToken();
  if (stored) return stored;
  const cookies = await session.defaultSession.cookies.get({ url: 'https://soundcloud.com', name: 'oauth_token' }).catch(() => []);
  return cookies[0]?.value || '';
}

export async function createPlaylists(name: string, ids: number[], sharing: 'private' | 'public'): Promise<string[]> {
  const token = await apiToken();
  if (!token) throw new ImportError('auth', 'Sign in to SoundCloud to create playlists');
  const urls: string[] = [];
  for (const part of playlistParts(name || 'Imported playlist', ids)) {
    const created = await eFetch(withClientId(`${SOUNDCLOUD_API_V2}/playlists`, await getClientId()), {
      method: 'POST',
      headers: { ...authHeaders(token), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ playlist: { title: part.title.slice(0, 100), sharing, tracks: part.ids } }),
      signal: AbortSignal.timeout(30_000),
    });
    if (created.status === 401 || created.status === 403) throw new ImportError('auth', 'SoundCloud refused to create the playlist; sign in again');
    if (!created.ok) throw new ImportError('unreachable', `SoundCloud answered ${created.status}`);
    const data = await created.json() as { permalink_url?: string };
    if (data.permalink_url && isTrustedSoundCloudUrl(data.permalink_url)) urls.push(data.permalink_url);
  }
  logInfo(`[Import] Created ${urls.length} playlist(s) with ${ids.length} tracks`);
  return urls;
}

function validTracks(input: unknown): SourceTrack[] {
  if (!Array.isArray(input) || input.length > MAX_IMPORT_TRACKS) throw new Error('Invalid track list');
  return input.map(t => {
    const o = t as Record<string, unknown>;
    if (!o || typeof o.title !== 'string' || !o.title.trim()) throw new Error('Invalid track');
    return {
      title: o.title.slice(0, 300), artist: typeof o.artist === 'string' ? o.artist.slice(0, 300) : '',
      durationMs: typeof o.durationMs === 'number' && Number.isFinite(o.durationMs) && o.durationMs > 0 ? Math.min(o.durationMs, 86_400_000) : undefined,
    };
  });
}

function errorResult(error: unknown): { error: string; code?: string } {
  return error instanceof ImportError ? { error: error.message, code: error.code } : { error: error instanceof Error ? error.message : String(error) };
}

export function setupPlaylistImportIPC(mainWindow: BrowserWindow): void {
  let job: AbortController | null = null;

  ipcMain.handle(IPC_CHANNELS.IMPORT_LOAD, async (event, input: unknown) => {
    assertMainRenderer(event, mainWindow);
    if (typeof input !== 'string' || !input.trim() || input.length > 2_000_000) return { error: 'Empty input', code: 'empty' };
    try {
      const text = input.trim();
      if (/^https?:\/\/\S+$/i.test(text)) return await loadLink(text);
      const playlists = parseImportFile('pasted.txt', text).filter(p => p.tracks.length);
      if (!playlists.length) return { error: 'No tracks found in the text', code: 'empty' };
      return { service: 'text', playlists };
    } catch (error) { return errorResult(error); }
  });

  ipcMain.handle(IPC_CHANNELS.IMPORT_FILE, async (event) => {
    assertMainRenderer(event, mainWindow);
    const picked = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [
        { name: 'Playlists', extensions: ['csv', 'tsv', 'txt', 'm3u', 'm3u8', 'pls', 'xspf', 'xml', 'json'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    const file = picked.filePaths[0];
    if (picked.canceled || !file) return { canceled: true };
    try {
      if (fs.statSync(file).size > MAX_FILE_BYTES) return { error: 'The file is too large', code: 'empty' };
      const playlists = parseImportFile(path.basename(file), fs.readFileSync(file, 'utf8')).filter(p => p.tracks.length);
      return playlists.length ? { service: 'file', playlists } : { error: 'No tracks found in the file', code: 'empty' };
    } catch (error) { return errorResult(error); }
  });

  const notifyAccounts = () => safeSend(mainWindow, IPC_CHANNELS.IMPORT_ACCOUNTS_CHANGED);
  async function showImportWindow(url: string): Promise<void> {
    if (!importWindow || importWindow.isDestroyed()) {
      importWindow = await prepareWindow(true);
      importWindow.on('closed', () => { importWindow = null; notifyAccounts(); });
      importWindow.webContents.on('did-navigate', notifyAccounts);
      // Google refuses sign-in in embedded browsers; say so in the panel instead of leaving the user on its error page.
      importWindow.webContents.on('did-navigate', (_event, url) => {
        try {
          const page = new URL(url);
          if (page.hostname === 'accounts.google.com' && /rejected/i.test(page.pathname)) safeSend(mainWindow, IPC_CHANNELS.IMPORT_NOTICE, 'google_rejected');
        } catch { /* not a URL */ }
      });
    }
    importWindow.show();
    importWindow.focus();
    await importWindow.loadURL(url).catch(() => {});
  }

  ipcMain.handle(IPC_CHANNELS.IMPORT_OPEN_WINDOW, async (event, url: unknown) => {
    assertMainRenderer(event, mainWindow);
    if (typeof url !== 'string' || !detectSource(url)) return false;
    await showImportWindow(detectSource(url)?.service === 'vk' ? url.replace('://vk.com/', '://m.vk.com/') : url);
    return true;
  });

  // Accounts: the service's own sign-in page in the import window; signed in means its session cookie exists there.
  ipcMain.handle(IPC_CHANNELS.IMPORT_ACCOUNTS, async (event) => {
    assertMainRenderer(event, mainWindow);
    const cookies = session.fromPartition(IMPORT_PARTITION).cookies;
    return Promise.all(IMPORT_SERVICES.map(async service => ({
      id: service.id,
      connected: service.id === 'youtube' && googleConfigured() ? googleConnected()
        : service.session ? (await cookies.get(service.session).catch(() => [])).length > 0 : null,
    })));
  });

  ipcMain.handle(IPC_CHANNELS.IMPORT_ACCOUNT_OPEN, async (event, id: unknown, target: unknown) => {
    assertMainRenderer(event, mainWindow);
    const service = importService(id);
    if (!service) return false;
    // YouTube: Google blocks sign-in in app windows, so it goes through the system browser and the YouTube API.
    if (service.id === 'youtube' && googleConfigured()) {
      try {
        if (target === 'likes' || target === 'playlists') {
          const playlists = target === 'likes' ? await googleLikes() : await googlePlaylists();
          return playlists.length ? { service: 'youtube', playlists } : { error: 'No tracks', code: 'no-tracks' };
        }
        await googleSignIn();
        notifyAccounts();
        return { signedIn: true };
      } catch (error) { return errorResult(error); }
    }
    await showImportWindow(target === 'likes' ? service.likesUrl : target === 'playlists' ? service.playlistsUrl : service.loginUrl);
    return true;
  });

  ipcMain.handle(IPC_CHANNELS.IMPORT_ACCOUNT_LOGOUT, async (event, id: unknown) => {
    assertMainRenderer(event, mainWindow);
    const service = importService(id);
    if (!service) return;
    if (service.id === 'youtube') googleSignOut();
    const ses = session.fromPartition(IMPORT_PARTITION);
    const origins = new Set([service.loginUrl, service.likesUrl, service.session?.url].filter((u): u is string => !!u).map(u => new URL(u).origin));
    const domains = new Set([...origins].map(o => new URL(o).hostname.split('.').slice(-2).join('.')));
    for (const cookie of await ses.cookies.get({})) {
      const host = (cookie.domain || '').replace(/^[.]/, '');
      if (![...domains].some(d => host === d || host.endsWith('.' + d))) continue;
      await ses.cookies.remove(`https://${host}${cookie.path || '/'}`, cookie.name).catch(() => {});
    }
    for (const origin of origins) await ses.clearStorageData({ origin, storages: ['localstorage', 'indexdb', 'serviceworkers', 'cachestorage'] }).catch(() => {});
    notifyAccounts();
  });

  ipcMain.handle(IPC_CHANNELS.IMPORT_FROM_WINDOW, async (event) => {
    assertMainRenderer(event, mainWindow);
    if (!importWindow || importWindow.isDestroyed()) return { error: 'Open the playlist window first', code: 'needs-window' };
    // Report how many tracks the page reader has found so far.
    const win = importWindow;
    const ticker = setInterval(() => {
      if (win.isDestroyed()) return;
      void win.webContents.executeJavaScript('window.__scImportFound || 0', false)
        .then(found => safeSend(mainWindow, IPC_CHANNELS.IMPORT_READING, Number(found) || 0)).catch(() => {});
    }, 1000);
    try {
      const parsed = await extractFromWindow(win, true);
      if (!parsed) return { error: 'No tracks were found on the open page', code: 'no-tracks' };
      return { service: detectSource(win.webContents.getURL())?.service || 'web', playlists: [parsed] };
    } catch (error) { return errorResult(error); } finally { clearInterval(ticker); }
  });

  ipcMain.handle(IPC_CHANNELS.IMPORT_MATCH, async (event, raw: unknown) => {
    assertMainRenderer(event, mainWindow);
    const tracks = validTracks(raw);
    job?.abort();
    const controller = new AbortController();
    job = controller;
    try {
      const matches = await matchTracks(tracks, controller.signal, done => safeSend(mainWindow, IPC_CHANNELS.IMPORT_PROGRESS, { done, total: tracks.length }));
      return controller.signal.aborted ? { cancelled: true } : { matches };
    } finally { if (job === controller) job = null; }
  });

  ipcMain.handle(IPC_CHANNELS.IMPORT_CANCEL, (event) => {
    assertMainRenderer(event, mainWindow);
    job?.abort();
  });

  ipcMain.handle(IPC_CHANNELS.IMPORT_CREATE, async (event, name: unknown, ids: unknown, sharing: unknown) => {
    assertMainRenderer(event, mainWindow);
    if (typeof name !== 'string' || name.length > 200 || !Array.isArray(ids) || !ids.length || ids.length > MAX_IMPORT_TRACKS ||
      !ids.every(id => Number.isSafeInteger(id) && id > 0)) return { error: 'Invalid playlist', code: 'empty' };
    try {
      const urls = await createPlaylists(name.trim(), ids as number[], sharing === 'public' ? 'public' : 'private');
      if (urls[0] && !mainWindow.isDestroyed()) void mainWindow.loadURL(urls[0]).catch(() => {});
      return { urls };
    } catch (error) { return errorResult(error); }
  });
}
