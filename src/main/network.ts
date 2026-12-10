import { app, ipcMain, session, type BrowserWindow, type Session } from 'electron';
import { CHROME_UA, IPC_CHANNELS } from '../shared/constants';
import { antiDpiPacScript, dohServers, normalizeNetworkSettings, type NetworkSettings } from '../shared/network';
import { startAntiDpiProxy, type AntiDpiProxy } from './anti-dpi';
import { assertMainRenderer } from './ipc/guard';
import { getStore } from './ipc/store';
import { logInfo, logWarn } from './logger';

/** Hosts the connection check probes: the site, its static assets and the audio CDN. */
const PROBE_URLS = ['https://soundcloud.com/', 'https://a-v2.sndcdn.com/', 'https://playback.media-streaming.soundcloud.cloud/'];

let proxy: AntiDpiProxy | null = null;
let proxyStarting: Promise<AntiDpiProxy> | null = null;
let applying: Promise<void> = Promise.resolve();
let appliedProxy = '';
let appliedConfig: Electron.ProxyConfig = { mode: 'system' };
let proxyInUse = false;

function settings(): NetworkSettings {
  return normalizeNetworkSettings(getStore()?.get('network'));
}

async function resolveForProxy(host: string): Promise<string[]> {
  const { endpoints } = await session.defaultSession.resolveHost(host);
  return endpoints.map(e => e.address).sort((a, b) => Number(a.includes(':')) - Number(b.includes(':')));
}

function ensureProxy(): Promise<AntiDpiProxy> {
  if (proxy) return Promise.resolve(proxy);
  proxyStarting ??= startAntiDpiProxy({
    resolve: resolveForProxy,
    method: () => settings().antiDpiMethod,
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

function pacUrl(port: number): string {
  return `data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(antiDpiPacScript(port)).toString('base64')}`;
}

/** What the default session should route through, given the geo proxy and anti-DPI settings. */
async function proxyConfig(net: NetworkSettings): Promise<Electron.ProxyConfig> {
  const geo = getStore()?.get('geoBypass');
  proxyInUse = !(geo?.enabled && geo.proxyUrl) && net.antiDpi;
  if (geo?.enabled && geo.proxyUrl) {
    await stopProxy();
    return { mode: 'fixed_servers', proxyRules: geo.proxyUrl };
  }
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
  const key = JSON.stringify(config);
  if (key === appliedProxy) return;
  const first = !appliedProxy;
  appliedProxy = key;
  appliedConfig = config;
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

async function probe(ses: Session, url: string): Promise<Probe> {
  const started = Date.now();
  try {
    const response = await ses.fetch(url, {
      method: 'HEAD', redirect: 'manual', cache: 'no-store',
      headers: { 'User-Agent': CHROME_UA }, signal: AbortSignal.timeout(10_000),
    });
    return { url, ok: true, ms: Date.now() - started, status: response.status };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { url, ok: false, ms: Date.now() - started, error: /net::[A-Z_]+/.exec(message)?.[0] || message.slice(0, 120) };
  }
}

async function probeAll(config: Electron.ProxyConfig): Promise<Probe[]> {
  const ses = session.fromPartition(`network-test-${Date.now()}-${Math.random().toString(36).slice(2)}`, { cache: false });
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
}

export async function testNetwork(): Promise<NetworkTestResult> {
  await applying;
  const started = Date.now();
  const dns = await session.defaultSession.resolveHost('soundcloud.com', { cacheUsage: 'disallowed' })
    .then(({ endpoints }) => ({ ok: endpoints.length > 0, ms: Date.now() - started, address: endpoints[0]?.address }))
    .catch((error: unknown) => ({ ok: false, ms: Date.now() - started, error: /net::[A-Z_]+/.exec(String(error))?.[0] || String(error).slice(0, 120) }));
  const temporary = !proxy;
  const { port } = await ensureProxy();
  try {
    const [direct, antiDpi] = await Promise.all([
      probeAll({ mode: 'direct' }),
      probeAll({ mode: 'fixed_servers', proxyRules: `https=127.0.0.1:${port}` }),
    ]);
    return { dns, direct, antiDpi };
  } finally {
    if (temporary && !proxyInUse) await stopProxy();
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
