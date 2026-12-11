const SOUND_CLOUD_HOST = 'soundcloud.com';

function isHostOrSubdomain(hostname: string, base: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return host === base || host.endsWith(`.${base}`);
}

export function isTrustedSoundCloudUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && isHostOrSubdomain(url.hostname, SOUND_CLOUD_HOST);
  } catch {
    return false;
  }
}

export function isTrustedOAuthUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    const hosts = [
      'accounts.google.com',
      'appleid.apple.com',
      'www.facebook.com',
      'www.instagram.com',
      'api.soundcloud.com',
      'secure.soundcloud.com',
      SOUND_CLOUD_HOST,
    ];
    return hosts.some((host) => isHostOrSubdomain(url.hostname, host));
  } catch {
    return false;
  }
}

export function isSafeExternalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

// Web permissions the SoundCloud page and our overlays actually use: download
// notifications, "copy" buttons, fullscreen and EME for encrypted streams.
// Everything else (camera, microphone, geolocation, clipboard read, devices…)
// is denied, and iframes (ads, analytics) get nothing at all.
const PAGE_PERMISSIONS: ReadonlySet<string> = new Set([
  'notifications', 'clipboard-sanitized-write', 'fullscreen', 'mediaKeySystem',
]);

export function isPagePermissionAllowed(permission: string, origin: string, isMainFrame: boolean): boolean {
  return isMainFrame && PAGE_PERMISSIONS.has(permission) && isTrustedSoundCloudUrl(origin);
}

export function isAllowedMediaUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    // Streaming CDN hosts observed in API responses:
    //  - *.sndcdn.com                        (artwork, legacy progressive)
    //  - *.soundcloud.com                    (API + legacy media)
    //  - *.soundcloud.cloud                  (current HLS: playback.media-streaming.soundcloud.cloud)
    return (
      isHostOrSubdomain(url.hostname, 'sndcdn.com') ||
      isHostOrSubdomain(url.hostname, SOUND_CLOUD_HOST) ||
      isHostOrSubdomain(url.hostname, 'soundcloud.cloud')
    );
  } catch {
    return false;
  }
}

// Hosts the app cannot work without: SoundCloud, its CDNs and streaming
// hosts, the Cloudflare check and the sign-in providers. A remote ad list is a
// third-party file; an entry that would block any of them is dropped.
const ESSENTIAL_HOSTS = [
  SOUND_CLOUD_HOST, 'sndcdn.com', 'soundcloud.cloud', 'challenges.cloudflare.com',
  'accounts.google.com', 'appleid.apple.com', 'www.facebook.com', 'connect.facebook.net',
];

/** Keep only well-formed domains that cannot block an essential host. */
export function filterRemoteAdDomains(list: unknown[]): string[] {
  const out: string[] = [];
  for (const entry of list) {
    if (typeof entry !== 'string') continue;
    const domain = entry.trim().toLowerCase().replace(/\.$/, '');
    if (domain.length > 253 || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) continue;
    const touchesEssential = ESSENTIAL_HOSTS.some((host) =>
      host === domain || host.endsWith(`.${domain}`) || domain.endsWith(`.${host}`));
    if (!touchesEssential) out.push(domain);
  }
  return out;
}

/**
 * Domains from a remote ad list: JSON (an array, {domains} or {list}), a hosts
 * file, one domain per line, or plain `||domain^` rules. Anything else is skipped.
 */
export function parseAdDomainList(body: string): string[] {
  const text = body.trim();
  let entries: unknown[] = [];
  if (text.startsWith('[') || text.startsWith('{')) {
    try {
      const data = JSON.parse(text) as { domains?: unknown; list?: unknown } | unknown[];
      const list = Array.isArray(data) ? data : data?.domains ?? data?.list;
      if (Array.isArray(list)) entries = list;
    } catch { /* not JSON after all */ }
  } else {
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/#.*$/, '').trim();
      if (!line || line.startsWith('!')) continue;
      const rule = /^\|\|([^^/$|]+)\^$/.exec(line);
      const [first, second] = line.split(/\s+/);
      entries.push(rule ? rule[1] : second && /^(0\.0\.0\.0|127\.0\.0\.1|::1?)$/.test(first) ? second : first);
    }
  }
  return [...new Set(filterRemoteAdDomains(entries))];
}

/** What the main window does with a window.open / target=_blank request. */
export type MainWindowOpen = 'auth-blank' | 'load-in-main' | 'oauth-popup' | 'external' | 'deny';

export function mainWindowOpenDecision(url: string): MainWindowOpen {
  // about:blank popups are intermediate OAuth steps that SoundCloud later
  // navigates to the provider; they get the minimal auth preload.
  if (url === 'about:blank') return 'auth-blank';
  if (isTrustedSoundCloudUrl(url)) return 'load-in-main';
  if (isTrustedOAuthUrl(url)) return 'oauth-popup';
  return isSafeExternalUrl(url) ? 'external' : 'deny';
}

/** The privileged main window stays on SoundCloud; other http(s) links go to the browser. */
export function mainWindowNavigateDecision(url: string): 'allow' | 'external' | 'deny' {
  if (url === 'about:blank' || isTrustedSoundCloudUrl(url)) return 'allow';
  return isSafeExternalUrl(url) ? 'external' : 'deny';
}
