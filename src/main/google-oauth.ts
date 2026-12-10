// Google sign-in for the YouTube Music import: the standard OAuth flow for
// installed apps. The user signs in in their own browser (Google refuses
// embedded ones), Google redirects to a one-shot server on 127.0.0.1, and the
// read-only YouTube token reads likes and playlists through the YouTube Data API.
import { shell } from 'electron';
import crypto from 'crypto';
import http from 'http';
import { parseVideoTitle, isoDuration } from '../shared/playlist-sources';
import type { ParsedImport, SourceTrack } from '../shared/playlist-import';
import { MAX_IMPORT_TRACKS } from '../shared/playlist-import';
import { getSecret, setSecret } from './ipc/store';
import { logInfo } from './logger';

/**
 * A "Desktop app" OAuth client from Google Cloud (APIs & Services > Credentials),
 * with the YouTube Data API v3 enabled. Google does not treat a desktop client's
 * secret as confidential; PKCE protects the flow.
 */
const CLIENT_ID = process.env.SIXTEENCLOUD_GOOGLE_CLIENT_ID || '';
const CLIENT_SECRET = process.env.SIXTEENCLOUD_GOOGLE_CLIENT_SECRET || '';
const SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
const API = 'https://www.googleapis.com/youtube/v3';

let accessToken = '';
let accessUntil = 0;

export function googleConfigured(): boolean {
  return !!CLIENT_ID;
}

export function googleConnected(): boolean {
  return !!getSecret('google.refreshToken');
}

export function googleSignOut(): void {
  setSecret('google.refreshToken', '');
  accessToken = '';
  accessUntil = 0;
}

async function tokenRequest(params: Record<string, string>): Promise<{ access_token?: string; refresh_token?: string; expires_in?: number; error?: string }> {
  const body = new URLSearchParams({ client_id: CLIENT_ID, ...(CLIENT_SECRET ? { client_secret: CLIENT_SECRET } : {}), ...params });
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(20_000),
  });
  return response.json() as Promise<{ access_token?: string; refresh_token?: string; expires_in?: number; error?: string }>;
}

/** Open the browser, wait for Google's redirect and keep the refresh token in the OS keyring. */
export async function googleSignIn(): Promise<void> {
  if (!CLIENT_ID) throw new Error('Google sign-in is not configured');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  const code = await new Promise<{ code: string; redirect: string }>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname !== '/') { res.writeHead(404).end(); return; }
      const ok = url.searchParams.get('state') === state && url.searchParams.get('code');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
        .end(`<!doctype html><meta charset="utf-8"><title>SixteenCloud</title><body style="font:16px system-ui;background:#101114;color:#f4f5f7;display:grid;place-items:center;height:100vh;margin:0">${ok ? 'Готово, можно вернуться в SixteenCloud.' : 'Вход отменён.'}</body>`);
      clearTimeout(timer);
      server.close();
      if (ok) resolve({ code: url.searchParams.get('code')!, redirect });
      else reject(new Error(url.searchParams.get('error') || 'Sign-in was cancelled'));
    });
    let redirect = '';
    const timer = setTimeout(() => { server.close(); reject(new Error('Sign-in timed out')); }, 5 * 60_000);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      redirect = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
      const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      auth.search = new URLSearchParams({
        client_id: CLIENT_ID, redirect_uri: redirect, response_type: 'code', scope: SCOPE, state,
        code_challenge: challenge, code_challenge_method: 'S256', access_type: 'offline', prompt: 'consent',
      }).toString();
      void shell.openExternal(auth.href);
    });
  });
  const tokens = await tokenRequest({ grant_type: 'authorization_code', code: code.code, code_verifier: verifier, redirect_uri: code.redirect });
  if (!tokens.refresh_token || !tokens.access_token) throw new Error(tokens.error || 'Google did not return a token');
  setSecret('google.refreshToken', tokens.refresh_token);
  accessToken = tokens.access_token;
  accessUntil = Date.now() + (tokens.expires_in || 3600) * 1000 - 60_000;
  logInfo('[Import] Signed in to Google');
}

async function token(): Promise<string> {
  if (accessToken && Date.now() < accessUntil) return accessToken;
  const refresh = getSecret('google.refreshToken');
  if (!refresh) throw new Error('Sign in to Google first');
  const tokens = await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh });
  if (!tokens.access_token) { if (tokens.error === 'invalid_grant') googleSignOut(); throw new Error(tokens.error || 'Google refused the token'); }
  accessToken = tokens.access_token;
  accessUntil = Date.now() + (tokens.expires_in || 3600) * 1000 - 60_000;
  return accessToken;
}

async function api<T>(path: string): Promise<T> {
  const response = await fetch(`${API}/${path}`, { headers: { Authorization: `Bearer ${await token()}` }, signal: AbortSignal.timeout(20_000) });
  const data = await response.json() as T & { error?: { message?: string } };
  if (!response.ok) throw new Error(data.error?.message || `YouTube answered ${response.status}`);
  return data;
}

interface Item { snippet?: { title?: string; videoOwnerChannelTitle?: string; resourceId?: { videoId?: string } } }

async function playlistTracks(id: string): Promise<SourceTrack[]> {
  const items: Item[] = [];
  let page = '';
  do {
    const data = await api<{ items?: Item[]; nextPageToken?: string }>(`playlistItems?part=snippet&maxResults=50&playlistId=${encodeURIComponent(id)}${page ? `&pageToken=${page}` : ''}`);
    items.push(...(data.items || []));
    page = data.nextPageToken || '';
  } while (page && items.length < MAX_IMPORT_TRACKS);
  // Durations help matching: one videos.list call per 50 videos.
  const durations = new Map<string, number | undefined>();
  const ids = items.map(item => item.snippet?.resourceId?.videoId).filter((v): v is string => !!v);
  for (let i = 0; i < ids.length; i += 50) {
    const data = await api<{ items?: Array<{ id: string; contentDetails?: { duration?: string } }> }>(`videos?part=contentDetails&id=${ids.slice(i, i + 50).join(',')}`);
    for (const video of data.items || []) durations.set(video.id, isoDuration(video.contentDetails?.duration));
  }
  return items.filter(item => item.snippet?.title && item.snippet.title !== 'Deleted video' && item.snippet.title !== 'Private video').map(item => ({
    ...parseVideoTitle(item.snippet!.title!, item.snippet!.videoOwnerChannelTitle || ''),
    durationMs: durations.get(item.snippet?.resourceId?.videoId || ''),
  })).slice(0, MAX_IMPORT_TRACKS);
}

/** "Liked music" (the LM list YouTube Music shows) falls back to liked videos (LL). */
export async function googleLikes(): Promise<ParsedImport[]> {
  const tracks = await playlistTracks('LM').catch(() => playlistTracks('LL'));
  return [{ name: 'YouTube Music likes', tracks }];
}

export async function googlePlaylists(): Promise<ParsedImport[]> {
  const data = await api<{ items?: Array<{ id: string; snippet?: { title?: string } }> }>('playlists?part=snippet&mine=true&maxResults=50');
  const out: ParsedImport[] = [];
  for (const playlist of data.items || []) {
    const tracks = await playlistTracks(playlist.id);
    if (tracks.length) out.push({ name: playlist.snippet?.title || 'YouTube playlist', tracks });
  }
  return out;
}
