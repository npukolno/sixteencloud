import { app, ipcMain, session, type BrowserWindow, type Session } from 'electron';
import { CHROME_UA, IPC_CHANNELS } from '../shared/constants';
import net from 'net';
import { SNI_ALIASES, antiDpiPacScript, dohServers, normalizeNetworkSettings, routeGroup, sniAlias, type NetworkSettings, type Strategy } from '../shared/network';
import { pickRoutes } from './route-probe';
import { startAntiDpiProxy, type AntiDpiProxy } from './anti-dpi';
import { dialThroughProxy, proxyNeedsBridge } from './upstream';
import { createLocalIdentity, type LocalIdentity } from './self-signed';
import { assertMainRenderer } from './ipc/guard';
import { getStore } from './ipc/store';
import { logInfo, logWarn } from './logger';
import { eFetch, readResponseBuffer } from './ipc/net';
import { resolveTrackStream } from './ipc/soundcloud-api';

/** Hosts the connection check probes: the site, its static assets and the audio CDN. */
const PROBE_URLS = ['https://soundcloud.com/', 'https://a-v2.sndcdn.com/', 'https://playback.media-streaming.soundcloud.cloud/'];
/** A long-standing public track for the playback check. */
const AUDIO_PROBE_TRACK = 'https://soundcloud.com/forss/flickermood';

let proxy: AntiDpiProxy | null = null;
let proxyStarting: Promise<AntiDpiProxy> | null = null;
let applying: Promise<void> = Promise.resolve();
let appliedProxy = '';
let appliedConfig: Electron.ProxyConfig = { mode: 'system' };
let proxyInUse = false;
let bridge: { url: string; proxy: AntiDpiProxy } | null = null;

let identity: LocalIdentity | null = null;
const trusted = new WeakSet<Session>();

/** The alias tunnel's certificate, created on first use and trusted in our sessions by fingerprint only. */
function localIdentity(): LocalIdentity {
  identity ??= createLocalIdentity(Object.keys(SNI_ALIASES));
  return identity;
}

function trustLocalIdentity(ses: Session): void {
  if (trusted.has(ses)) return;
  trusted.add(ses);
  ses.setCertificateVerifyProc((request, callback) => {
    const ours = !!identity && Object.hasOwn(SNI_ALIASES, request.hostname) && request.certificate.fingerprint === identity.fingerprint;
    callback(ours ? 0 : -3);
  });
}

function settings(): NetworkSettings {
  return normalizeNetworkSettings(getStore()?.get('network'));
}

async function resolveForProxy(host: string): Promise<string[]> {
  const { endpoints } = await session.defaultSession.resolveHost(host);
  return endpoints.map(e => e.address).sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));
}

// --- Automatic mode: per host group, the route that works on this network ---

const ROUTE_TTL_MS = 6 * 3600_000;
let routes = new Map<string, Strategy | null>();
let routesAt = 0;
let routesProbe: Promise<Map<string, Strategy | null>> | null = null;
const failures = new Map<string, number[]>();

function strategyFor(host: string): Strategy {
  const current = settings();
  if (!current.antiDpi) return 'none';
  if (current.antiDpiMethod !== 'auto') return current.antiDpiMethod;
  const group = routeGroup(host);
  return (group && routes.get(group)) || (sniAlias(host) ? 'alias' : 'none');
}

/** Dial the way the app's traffic leaves: through the geo proxy if one is on, else directly (DNS over DoH). */
async function dialOut(host: string, port: number): Promise<net.Socket> {
  const geo = getStore()?.get('geoBypass');
  if (geo?.enabled && geo.proxyUrl) return dialThroughProxy(geo.proxyUrl, host, port);
  const [address] = await resolveForProxy(host);
  if (!address) throw new Error(`cannot resolve ${host}`);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port });
    socket.once('connect', () => { socket.removeListener('error', reject); resolve(socket); });
    socket.once('error', reject);
  });
}

/** Re-test the routes; concurrent callers share one run. */
export function refreshRoutes(): Promise<Map<string, Strategy | null>> {
  routesProbe ??= pickRoutes({ dial: dialOut }).then(found => {
    routes = found;
    routesAt = Date.now();
    logInfo(`[Network] Auto routes: ${[...found].map(([host, strategy]) => `${host}=${strategy ?? 'blocked'}`).join(', ')}`);
    return found;
  }).finally(() => { routesProbe = null; });
  return routesProbe;
}

/** Three failed tunnels to one host group within a minute mean the network changed: test again. */
function noteFailure(host: string): void {
  if (settings().antiDpiMethod !== 'auto') return;
  const group = routeGroup(host);
  if (!group) return;
  const now = Date.now();
  const recent = (failures.get(group) || []).filter(t => now - t < 60_000);
  recent.push(now);
  failures.set(group, recent);
  if (recent.length >= 3 && now - routesAt > 120_000) { failures.clear(); void refreshRoutes(); }
}

function ensureProxy(): Promise<AntiDpiProxy> {
  if (proxy) return Promise.resolve(proxy);
  proxyStarting ??= startAntiDpiProxy({
    resolve: resolveForProxy,
    strategy: strategyFor,
    onFailure: noteFailure,
    identity: localIdentity(),
    log: message => logWarn(message),
  }).then(started => {
    proxy = started;
    logInfo(`[Network] Anti-DPI proxy listening on 127.0.0.1:${started.port}`);
    return started;
  }).finally(() => { proxyStarting = null; });
  return proxyStarting;
}

async function stopProxy(): Promise<void> {
  const running = proxy;
  proxy = null;
  if (running) await running.close();
}

/**
 * Local CONNECT bridge to a proxy that needs a username and password, which
 * Chromium cannot send to SOCKS5 proxies (and has nobody to ask for HTTP ones).
 * With anti-DPI on, the ClientHello is split before it enters the proxy.
 */
// A user proxy is the bypass itself: by default the bridge only carries bytes. Splitting or
// re-encrypting on top of a slow residential proxy broke handshakes and slowed every page.
function startBridge(proxyUrl: string, strategy: (host: string) => Strategy = () => 'none'): Promise<AntiDpiProxy> {
  return startAntiDpiProxy({
    resolve: resolveForProxy,
    strategy,
    onFailure: noteFailure,
    connect: (host, port) => dialThroughProxy(proxyUrl, host, port),
    identity: localIdentity(),
    log: message => logWarn(message),
  });
}

async function stopBridge(): Promise<void> {
  const running = bridge;
  bridge = null;
  if (running) await running.proxy.close();
}

function bridgeRoute(port: number): Electron.ProxyConfig {
  return { mode: 'fixed_servers', proxyRules: `https=127.0.0.1:${port}`, proxyBypassRules: '<local>' };
}

/** Run `use` with a route through `proxyUrl` that Chromium can use, bridging when needed. */
export async function withProxyRoute<T>(proxyUrl: string, use: (config: Electron.ProxyConfig) => Promise<T>): Promise<T> {
  if (!proxyNeedsBridge(proxyUrl)) return use({ mode: 'fixed_servers', proxyRules: proxyUrl });
  const temporary = await startBridge(proxyUrl);
  try { return await use(bridgeRoute(temporary.port)); } finally { await temporary.close(); }
}

function pacUrl(port: number): string {
  return `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(antiDpiPacScript(port)).toString('base64')}`;
}

/** What the default session should route through, given the geo proxy and anti-DPI settings. */
async function proxyConfig(net: NetworkSettings): Promise<Electron.ProxyConfig> {
  const geo = getStore()?.get('geoBypass');
  proxyInUse = !(geo?.enabled && geo.proxyUrl) && net.antiDpi;
  if (geo?.enabled && geo.proxyUrl) {
    await stopProxy();
    if (!proxyNeedsBridge(geo.proxyUrl)) {
      await stopBridge();
      return { mode: 'fixed_servers', proxyRules: geo.proxyUrl };
    }
    if (bridge?.url !== geo.proxyUrl) {
      await stopBridge();
      bridge = { url: geo.proxyUrl, proxy: await startBridge(geo.proxyUrl) };
    }
    return bridgeRoute(bridge.proxy.port);
  }
  await stopBridge();
  if (!net.antiDpi) {
    await stopProxy();
    return { mode: 'system' };
  }
  const { port } = await ensureProxy();
  return net.antiDpiScope === 'all'
    ? { mode: 'fixed_servers', proxyRules: `https=127.0.0.1:${port}`, proxyBypassRules: '<local>' }
    : { mode: 'pac_script', pacScript: pacUrl(port) };
}

async function apply(): Promise<void> {
  const net = settings();
  app.configureHostResolver({ secureDnsMode: net.dohMode, secureDnsServers: dohServers(net) });
  const config = await proxyConfig(net);
  const geoOn = !!(getStore()?.get('geoBypass')?.enabled && getStore()?.get('geoBypass')?.proxyUrl);
  if (!geoOn && net.antiDpi && net.antiDpiMethod === 'auto' && Date.now() - routesAt > ROUTE_TTL_MS) void refreshRoutes();
  const key = JSON.stringify(config);
  if (key === appliedProxy) return;
  const first = !appliedProxy;
  appliedProxy = key;
  appliedConfig = config;
  trustLocalIdentity(session.defaultSession);
  await session.defaultSession.setProxy(config);
  if (!first) await session.defaultSession.closeAllConnections();
  logInfo(`[Network] DNS ${net.dohMode}, route ${config.mode}${net.antiDpi ? ` (anti-DPI ${net.antiDpiMethod}, ${net.antiDpiScope})` : ''}`);
}

/** Apply DNS and proxy settings; calls are serialised so the last one wins. */
export function applyNetworkSettings(): Promise<void> {
  applying = applying.then(apply, apply).catch(error => logWarn('[Network] Could not apply settings:', String(error)));
  return applying;
}

/** Route another session (e.g. the import window) the same way as the main one. */
export async function routeLikeMain(ses: Session): Promise<void> {
  await applying;
  trustLocalIdentity(ses);
  await ses.setProxy(appliedConfig);
}

export function isAntiDpiEnabled(): boolean {
  return settings().antiDpi;
}

export async function enableAntiDpi(): Promise<void> {
  getStore().set('network.antiDpi', true);
  await applyNetworkSettings();
}

interface Probe { url: string; ok: boolean; ms: number; status?: number; error?: string }

/**
 * GET the whole body: some providers let the handshake and the first ~16 KB
 * through and then stall the connection, which a HEAD request would miss.
 */
async function probe(ses: Session, url: string, fetcher: (u: string, init: RequestInit) => Promise<Response> = (u, init) => ses.fetch(u, init)): Promise<Probe> {
  const started = Date.now();
  let status: number | undefined;
  try {
    const response = await fetcher(url, {
      redirect: 'manual', cache: 'no-store', headers: { 'User-Agent': CHROME_UA }, signal: AbortSignal.timeout(15_000),
    });
    status = response.status;
    await readResponseBuffer(response, 4 * 1024 * 1024);
    return { url, ok: true, ms: Date.now() - started, status };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const code = status ? 'stalled' : /net::[A-Z_]+/.exec(message)?.[0] || (/timeout|aborted/i.test(message) ? 'timeout' : message.slice(0, 120));
    return { url, ok: false, ms: Date.now() - started, status, error: code };
  }
}

/** Resolve a public track and download its playlist and first audio segment the way the player does. */
async function probeAudio(): Promise<Probe> {
  const started = Date.now();
  try {
    const { audioUrl } = await resolveTrackStream(AUDIO_PROBE_TRACK);
    const playlist = await probe(session.defaultSession, audioUrl, eFetch);
    if (!playlist.ok) return { ...playlist, url: audioUrl };
    const text = await (await eFetch(audioUrl, { signal: AbortSignal.timeout(15_000) })).text();
    const first = text.split('\n').find(line => line && !line.startsWith('#'));
    if (!first) return { url: audioUrl, ok: false, ms: Date.now() - started, error: 'empty playlist' };
    const segment = await probe(session.defaultSession, new URL(first, audioUrl).href, eFetch);
    return { ...segment, ms: Date.now() - started };
  } catch (error) {
    return { url: AUDIO_PROBE_TRACK, ok: false, ms: Date.now() - started, error: error instanceof Error ? error.message.slice(0, 120) : String(error) };
  }
}

async function probeAll(config: Electron.ProxyConfig): Promise<Probe[]> {
  const ses = session.fromPartition(`network-test-${Date.now()}-${Math.random().toString(36).slice(2)}`, { cache: false });
  trustLocalIdentity(ses);
  try {
    await ses.setProxy(config);
    return await Promise.all(PROBE_URLS.map(url => probe(ses, url)));
  } finally {
    try { await ses.closeAllConnections(); } catch { /* disposable session */ }
    try { await ses.clearStorageData(); } catch { /* disposable session */ }
  }
}

export interface NetworkTestResult {
  dns: { ok: boolean; ms: number; address?: string; error?: string };
  direct: Probe[];
  antiDpi: Probe[];
  /** Playback through the route the app uses right now. */
  audio: Probe;
  /** Automatic mode: the route chosen for each host group (null: nothing worked). */
  routes: Record<string, Strategy | null>;
}

export async function testNetwork(): Promise<NetworkTestResult> {
  await applying;
  const started = Date.now();
  const dns = await session.defaultSession.resolveHost('soundcloud.com', { cacheUsage: 'disallowed' })
    .then(({ endpoints }) => ({ ok: endpoints.length > 0, ms: Date.now() - started, address: endpoints[0]?.address }))
    .catch((error: unknown) => ({ ok: false, ms: Date.now() - started, error: /net::[A-Z_]+/.exec(String(error))?.[0] || String(error).slice(0, 120) }));
  // With a geo proxy on, both routes go through it, so the comparison shows what the proxy's network does.
  const geo = getStore()?.get('geoBypass');
  const via = geo?.enabled && geo.proxyUrl ? geo.proxyUrl : '';
  const temporary = !via && !proxy;
  if (settings().antiDpiMethod === 'auto') await refreshRoutes();
  const plain = via ? await startBridge(via, () => 'none') : null;
  const tunnel = via ? await startBridge(via, strategyFor) : await ensureProxy();
  try {
    const [direct, antiDpi] = await Promise.all([
      probeAll(plain ? bridgeRoute(plain.port) : { mode: 'direct' }),
      probeAll(bridgeRoute(tunnel.port)),
    ]);
    const audio = await probeAudio();
    return { dns, direct, antiDpi, audio, routes: Object.fromEntries(routes) };
  } finally {
    if (via) { await plain?.close(); await tunnel.close(); } else if (temporary && !proxyInUse) await stopProxy();
  }
}

export function setupNetworkIPC(mainWindow: BrowserWindow): void {
  const store = getStore();
  store.onDidChange('network', () => { void applyNetworkSettings(); });
  store.onDidChange('geoBypass', () => { void applyNetworkSettings(); });
  ipcMain.handle(IPC_CHANNELS.NETWORK_TEST, async (event) => {
    assertMainRenderer(event, mainWindow);
    return testNetwork();
  });
  ipcMain.handle(IPC_CHANNELS.NETWORK_APPLY, async (event) => {
    assertMainRenderer(event, mainWindow);
    await applyNetworkSettings();
    return proxy ? { antiDpiPort: proxy.port, ...proxy.stats() } : null;
  });
}
