// Network settings shared by the main process and the tests: secure DNS
// providers, the anti-DPI routing rules and the TLS ClientHello splitter.
// No electron or node imports, so plain node can load it.

export type DohMode = 'off' | 'automatic' | 'secure';
export type DohProvider = 'cloudflare' | 'google' | 'quad9' | 'adguard' | 'custom';
export type DesyncMethod = 'auto' | 'alias' | 'tlsrec' | 'split' | 'both';
/** What the proxy does with one connection. */
export type Strategy = 'none' | 'alias' | 'tlsrec' | 'split' | 'both';
export type AntiDpiScope = 'soundcloud' | 'all';

export interface NetworkSettings {
  dohMode: DohMode;
  dohProvider: DohProvider;
  dohCustom: string;
  antiDpi: boolean;
  antiDpiMethod: DesyncMethod;
  antiDpiScope: AntiDpiScope;
}

export const DOH_MODES: readonly DohMode[] = ['off', 'automatic', 'secure'];
export const DESYNC_METHODS: readonly DesyncMethod[] = ['auto', 'alias', 'both', 'tlsrec', 'split'];
export const ANTI_DPI_SCOPES: readonly AntiDpiScope[] = ['soundcloud', 'all'];

export const DOH_PROVIDERS: Readonly<Record<Exclude<DohProvider, 'custom'>, readonly string[]>> = {
  cloudflare: ['https://1.1.1.1/dns-query', 'https://1.0.0.1/dns-query'],
  google: ['https://dns.google/dns-query'],
  quad9: ['https://dns.quad9.net/dns-query'],
  adguard: ['https://dns.adguard-dns.com/dns-query'],
};

/** Hosts the anti-DPI proxy carries when its scope is SoundCloud only. */
export const SOUNDCLOUD_DOMAINS: readonly string[] = ['soundcloud.com', 'sndcdn.com', 'soundcloud.cloud'];

/**
 * SoundCloud's CloudFront serves its hosts behind the certificate of another
 * one, so a blocked server name is reached with an unblocked one in the TLS
 * handshake and the real host in the (encrypted) Host header.
 */
export const SNI_ALIASES: Readonly<Record<string, string>> = {
  'soundcloud.com': 'm.soundcloud.com',
  'www.soundcloud.com': 'm.soundcloud.com',
  'i1.sndcdn.com': 'i2.sndcdn.com',
};

export function sniAlias(host: string): string | null {
  const name = host.toLowerCase().replace(/\.$/, '');
  return Object.hasOwn(SNI_ALIASES, name) ? SNI_ALIASES[name] : null;
}

export const NETWORK_DEFAULTS: NetworkSettings = {
  dohMode: 'automatic',
  dohProvider: 'cloudflare',
  dohCustom: '',
  antiDpi: false,
  antiDpiMethod: 'auto',
  antiDpiScope: 'soundcloud',
};

export function isDohTemplate(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function isDohProvider(value: unknown): value is DohProvider {
  return value === 'custom' || (typeof value === 'string' && Object.hasOwn(DOH_PROVIDERS, value));
}

export function normalizeNetworkSettings(raw: unknown): NetworkSettings {
  const value = raw && typeof raw === 'object' ? raw as Partial<NetworkSettings> : {};
  const pick = <T>(candidate: unknown, allowed: readonly T[], fallback: T): T =>
    allowed.includes(candidate as T) ? candidate as T : fallback;
  return {
    dohMode: pick(value.dohMode, DOH_MODES, NETWORK_DEFAULTS.dohMode),
    dohProvider: isDohProvider(value.dohProvider) ? value.dohProvider : NETWORK_DEFAULTS.dohProvider,
    dohCustom: isDohTemplate(value.dohCustom) ? value.dohCustom : '',
    antiDpi: value.antiDpi === true,
    antiDpiMethod: pick(value.antiDpiMethod, DESYNC_METHODS, NETWORK_DEFAULTS.antiDpiMethod),
    antiDpiScope: pick(value.antiDpiScope, ANTI_DPI_SCOPES, NETWORK_DEFAULTS.antiDpiScope),
  };
}

/**
 * DoH servers in the order Chromium should try them. A built-in provider is
 * followed by the others, so a single blocked resolver does not take DNS down
 * in secure mode. A custom server is used on its own.
 */
export function dohServers(settings: NetworkSettings): string[] {
  if (settings.dohMode === 'off') return [];
  if (settings.dohProvider === 'custom') return settings.dohCustom ? [settings.dohCustom] : [...DOH_PROVIDERS.cloudflare];
  const rest = Object.entries(DOH_PROVIDERS).filter(([id]) => id !== settings.dohProvider).flatMap(([, list]) => list);
  return [...DOH_PROVIDERS[settings.dohProvider], ...rest];
}

export function isSoundCloudHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, '');
  return SOUNDCLOUD_DOMAINS.some(domain => name === domain || name.endsWith(`.${domain}`));
}

/** PAC script that sends only SoundCloud's HTTPS and WSS traffic to the local proxy. */
export function antiDpiPacScript(port: number): string {
  const domains = JSON.stringify(SOUNDCLOUD_DOMAINS);
  return `function FindProxyForURL(url, host) {
  var secure = url.substring(0, 6) === 'https:' || url.substring(0, 4) === 'wss:';
  var domains = ${domains};
  for (var i = 0; secure && i < domains.length; i++) {
    if (host === domains[i] || dnsDomainIs(host, '.' + domains[i])) return 'PROXY 127.0.0.1:${port}';
  }
  return 'DIRECT';
}`;
}

/** Byte range of the server_name host in a TLS ClientHello record, or null. */
export function findSni(buf: Uint8Array): { start: number; length: number } | null {
  const u16 = (at: number) => (buf[at] << 8) | buf[at + 1];
  if (buf.length < 48 || buf[0] !== 0x16 || buf[1] !== 0x03 || buf[5] !== 0x01) return null;
  let at = 43;
  at += 1 + buf[at];
  if (at + 2 > buf.length) return null;
  at += 2 + u16(at);
  if (at + 1 > buf.length) return null;
  at += 1 + buf[at];
  if (at + 2 > buf.length) return null;
  const end = Math.min(buf.length, at + 2 + u16(at));
  at += 2;
  while (at + 4 <= end) {
    const type = u16(at);
    const size = u16(at + 2);
    const data = at + 4;
    if (type === 0x0000) {
      if (data + 5 > end || buf[data + 2] !== 0) return null;
      const length = u16(data + 3);
      return data + 5 + length <= buf.length && length > 0 ? { start: data + 5, length } : null;
    }
    at = data + size;
  }
  return null;
}

/**
 * Split a ClientHello so that DPI matching the SNI in one packet or one TLS
 * record misses it. 'tlsrec' cuts the handshake into two TLS records inside
 * the host name, 'split' sends it as two TCP writes cut at the same point,
 * 'both' does both. Each returned chunk is meant for its own TCP write.
 */
export function splitClientHello(buf: Uint8Array, method: 'tlsrec' | 'split' | 'both'): Uint8Array[] {
  const sni = findSni(buf);
  if (!sni) return [buf];
  const cut = sni.start + (sni.length > 1 ? 1 : 0);
  if (method === 'split') return [buf.subarray(0, cut), buf.subarray(cut)];
  const recordEnd = 5 + ((buf[3] << 8) | buf[4]);
  if (recordEnd > buf.length) return [buf.subarray(0, cut), buf.subarray(cut)];
  const record = (from: number, to: number) => {
    const out = new Uint8Array(5 + to - from);
    out.set(buf.subarray(0, 3));
    out[3] = (to - from) >> 8;
    out[4] = (to - from) & 0xff;
    out.set(buf.subarray(from, to), 5);
    return out;
  };
  const first = record(5, cut);
  const second = record(cut, recordEnd);
  const rest = buf.subarray(recordEnd);
  const tail = new Uint8Array(second.length + rest.length);
  tail.set(second);
  tail.set(rest, second.length);
  if (method === 'both') return [first, tail];
  const joined = new Uint8Array(first.length + tail.length);
  joined.set(first);
  joined.set(tail, first.length);
  return [joined];
}

/** Hosts the automatic mode tests, with a path whose answer is big enough to show a stalled connection. */
export const ROUTE_PROBES: ReadonlyArray<{ host: string; path: string }> = [
  { host: 'soundcloud.com', path: '/' },
  { host: 'i1.sndcdn.com', path: '/' },
  { host: 'api-v2.soundcloud.com', path: '/' },
  { host: 'a-v2.sndcdn.com', path: '/' },
  { host: 'playback.media-streaming.soundcloud.cloud', path: '/' },
];

/** Order the automatic mode tries: the cheapest route that works wins. */
export function strategyCandidates(host: string, hasAlias = !!sniAlias(host)): Strategy[] {
  return hasAlias ? ['none', 'alias', 'tlsrec', 'both', 'split'] : ['none', 'tlsrec', 'both', 'split'];
}

/** The probed host whose result applies to `host` (hosts on the same CDN behave alike). */
export function routeGroup(host: string): string | null {
  const name = host.toLowerCase().replace(/[.]$/, '');
  if (ROUTE_PROBES.some(p => p.host === name)) return name;
  if (name === 'www.soundcloud.com') return 'soundcloud.com';
  if (/[.]sndcdn[.]com$/.test(name)) return 'a-v2.sndcdn.com';
  if (/(^|[.])soundcloud[.]cloud$/.test(name)) return 'playback.media-streaming.soundcloud.cloud';
  if (/[.]soundcloud[.]com$/.test(name)) return 'api-v2.soundcloud.com';
  return null;
}
