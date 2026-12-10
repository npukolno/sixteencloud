import { SOUNDCLOUD_API_V2 } from '../../shared/constants';
import { isAllowedMediaUrl, isTrustedSoundCloudUrl } from '../../shared/security';
import { logInfo, logWarn } from '../logger';
import { eFetch, fetchWithTimeout } from './net';
import { getSecret } from './store';

let cachedClientId: string | null = null;
let clientIdInFlight: Promise<string> | null = null;

export type SoundCloudFailure = 'auth' | 'forbidden' | 'unavailable' | 'region' | 'upstream' | 'network' | 'rate_limit';
export class SoundCloudError extends Error {
  constructor(public readonly code: SoundCloudFailure, message: string, public readonly status?: number) { super(message); }
}

export function soundCloudStatusError(status: number): SoundCloudError {
  if (status === 401) return new SoundCloudError('auth', 'SoundCloud sign-in is required or has expired', status);
  if (status === 403) return new SoundCloudError('forbidden', 'SoundCloud refused access to this item', status);
  if (status === 404 || status === 410) return new SoundCloudError('unavailable', 'This item is private, removed, or unavailable', status);
  if (status === 451) return new SoundCloudError('region', 'This item is blocked in your region', status);
  if (status === 429) return new SoundCloudError('rate_limit', 'SoundCloud is receiving too many requests. Try again shortly', status);
  return new SoundCloudError('upstream', `SoundCloud returned HTTP ${status}`, status);
}

async function scrapeClientId(): Promise<string> {
  try {
    const pageResp = await fetchWithTimeout('https://soundcloud.com', 8000);
    const pageHtml = await pageResp.text();
    const scriptMatches = pageHtml.match(/https:\/\/a-v2\.sndcdn\.com\/assets\/[a-zA-Z0-9-]+\.js/g);
    if (!scriptMatches) throw new Error('No scripts found');
    // client_id usually sits in one of the last bundles.
    const candidates = scriptMatches.slice(Math.max(0, scriptMatches.length - 5)).reverse();
    const scriptTexts = await Promise.allSettled(candidates.map(async (scriptUrl) => {
      const scriptResp = await fetchWithTimeout(scriptUrl, 8000);
      return scriptResp.ok ? scriptResp.text() : '';
    }));
    for (const script of scriptTexts) {
      if (script.status !== 'fulfilled') continue;
      const cidMatch = script.value.match(/client_id:"([a-zA-Z0-9]{32})"/);
      if (cidMatch) {
        logInfo(`[SoundCloud] Found client_id: ${cidMatch[1]}`);
        return cidMatch[1];
      }
    }
  } catch (err) {
    logInfo(`[SoundCloud] Failed to extract client_id: ${err}`);
  }
  throw new SoundCloudError('upstream', 'Could not initialise the SoundCloud connection');
}

/** SoundCloud's public web client_id; concurrent callers share one scrape. */
export async function getClientId(signal?: AbortSignal): Promise<string> {
  if (signal) {
    signal.throwIfAborted();
    // Cancel this caller's wait without interrupting a lookup shared by other requests.
    return new Promise((resolve, reject) => {
      const cancel = () => reject(signal.reason);
      signal.addEventListener('abort', cancel, { once: true });
      void getClientId().then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
    });
  }
  if (cachedClientId) return cachedClientId;
  if (!clientIdInFlight) {
    clientIdInFlight = scrapeClientId()
      .then((id) => { cachedClientId = id; return id; })
      .finally(() => { clientIdInFlight = null; });
  }
  return clientIdInFlight;
}

/** The stored OAuth token, or '' when signed out. */
export function storedOAuthToken(): string {
  return getSecret('authToken.token');
}

export function authHeaders(token: string): Record<string, string> {
  return token ? { Authorization: `OAuth ${token}` } : {};
}

/**
 * Call the SoundCloud API with the current client_id. SoundCloud rotates the
 * id. Retry an anonymous 401 with a fresh ID and check public access when an
 * OAuth token is rejected.
 */
export async function scApiFetch(buildUrl: (clientId: string) => string, token = storedOAuthToken(), signal?: AbortSignal): Promise<Response> {
  const timeout = AbortSignal.timeout(25_000);
  const requestSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const call = async (tok: string) => {
    const url = buildUrl(await getClientId(requestSignal));
    if (!isTrustedSoundCloudUrl(url)) throw new SoundCloudError('upstream', 'SoundCloud returned an invalid API URL');
    return eFetch(url, { headers: authHeaders(tok), signal: requestSignal });
  };
  try {
    let resp = await call(token);
    if (resp.status !== 401) return resp;
    if (token) {
      logWarn('[SoundCloud] OAuth token rejected, checking whether the item is public');
      resp = await call('');
      if (resp.status === 401 || resp.status === 403 || resp.status === 404) return new Response(null, { status: 401 });
      return resp;
    }
    cachedClientId = null;
    return await call('');
  } catch (error) {
    if (signal?.aborted || error instanceof SoundCloudError) throw error;
    throw new SoundCloudError('network', 'Could not connect to SoundCloud');
  }
}

export function withClientId(url: string, clientId: string): string {
  return url + (url.includes('?') ? '&' : '?') + 'client_id=' + clientId;
}

export interface ScTrackData {
  id?: number;
  title?: string;
  genre?: string;
  created_at?: string;
  release_date?: string | null;
  artwork_url?: string | null;
  permalink_url?: string;
  user?: { username?: string };
  media?: { transcodings?: Array<{ url: string; format: { protocol: string; mime_type?: string } }> };
}

export interface ResolvedTrackStream {
  audioUrl: string;
  trackData: ScTrackData;
}

/** Turn a track's transcodings into a fetchable audio URL (progressive first, else HLS). */
export async function streamUrlForTrack(trackData: ScTrackData, token = storedOAuthToken(), signal?: AbortSignal): Promise<string> {
  const transcodings = trackData.media?.transcodings || [];
  const streamInfo = transcodings.find(t => t.format.protocol === 'progressive') || transcodings[0];
  if (!streamInfo) throw new SoundCloudError('unavailable', 'SoundCloud did not provide a playable stream');
  const streamResp = await scApiFetch((cid) => withClientId(streamInfo.url, cid), token, signal);
  if (!streamResp.ok) throw soundCloudStatusError(streamResp.status);
  const streamData = await streamResp.json() as { url?: string };
  if (typeof streamData.url !== 'string' || !isAllowedMediaUrl(streamData.url)) {
    throw new Error('SoundCloud returned an unsafe stream URL');
  }
  return streamData.url;
}

/** Resolve any SoundCloud page URL (track, playlist, user) through /resolve. */
export async function scResolve<T = unknown>(pageUrl: string, token = storedOAuthToken(), signal?: AbortSignal): Promise<{ resp: Response; data: T | null }> {
  const resp = await scApiFetch((cid) => `${SOUNDCLOUD_API_V2}/resolve?url=${encodeURIComponent(pageUrl)}&client_id=${cid}`, token, signal);
  return { resp, data: resp.ok ? await resp.json() as T : null };
}

/**
 * Resolve a SoundCloud track page to a directly fetchable audio URL.
 * Shared by the downloader and the offline cache.
 */
export async function resolveTrackStream(trackUrl: string, token = storedOAuthToken(), signal?: AbortSignal): Promise<ResolvedTrackStream> {
  if (typeof trackUrl !== 'string' || !isTrustedSoundCloudUrl(trackUrl)) throw new Error('Invalid track URL');
  const { resp, data } = await scResolve<ScTrackData>(trackUrl, token, signal);
  if (!resp.ok || !data) throw soundCloudStatusError(resp.status);
  return { audioUrl: await streamUrlForTrack(data, token, signal), trackData: data };
}

/** Same as {@link resolveTrackStream} for a numeric track id. */
export async function resolveTrackStreamById(trackId: number, token = storedOAuthToken()): Promise<ResolvedTrackStream> {
  const resp = await scApiFetch((cid) => `${SOUNDCLOUD_API_V2}/tracks/${trackId}?client_id=${cid}`, token);
  if (!resp.ok) throw soundCloudStatusError(resp.status);
  const data = await resp.json() as ScTrackData;
  return { audioUrl: await streamUrlForTrack(data, token), trackData: data };
}
