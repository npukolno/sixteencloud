export interface WidevineComponentStatus {
  status?: string | null;
  title?: string | null;
  version?: string | null;
}

export interface WidevineComponentsApi {
  readonly WIDEVINE_CDM_ID?: string;
  whenReady: (required?: string[]) => Promise<unknown>;
  status?: () => Record<string, WidevineComponentStatus>;
}

export interface WidevineInitOptions {
  timeoutMs?: number;
  platform?: NodeJS.Platform;
  logInfo?: (message: string) => void;
  logWarn?: (message: string) => void;
}

export interface WidevineInitResult {
  status: 'ready' | 'unavailable' | 'timeout' | 'error';
  version?: string;
  restartRequired?: boolean;
  error?: string;
}

const DEFAULT_TIMEOUT_MS = 12_000;

function validVersion(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed && trimmed !== '0.0.0.0' ? trimmed : undefined;
}

function readInstalledVersion(components: WidevineComponentsApi, id?: string): string | undefined {
  if (typeof components.status !== 'function') return undefined;
  try {
    const all = components.status();
    if (!all || typeof all !== 'object') return undefined;
    if (id && all[id]) return validVersion(all[id].version);
    for (const entry of Object.values(all)) {
      const version = validVersion(entry?.version);
      if (version) return version;
    }
  } catch {
    // status() can throw if called before the updater is ready
  }
  return undefined;
}

function readResultVersion(result: unknown, id?: string): string | undefined {
  if (!Array.isArray(result)) return undefined;
  const match = (id ? result.find((item: any) => item?.id === id) : result[0]) as WidevineComponentStatus | undefined;
  return validVersion(match?.version);
}

/**
 * Initialise Google's Widevine CDM through castLabs ECS's component updater.
 * Must run after `app.whenReady()` and before creating the SoundCloud window
 * so `navigator.requestMediaKeySystemAccess('com.widevine.alpha', ...)` is
 * available on the first page load. Never throws: offline launches time out
 * or fail cleanly so the offline library can still open.
 */
export async function initWidevine(
  components: WidevineComponentsApi | undefined,
  opts: WidevineInitOptions = {},
): Promise<WidevineInitResult> {
  if (!components || typeof components.whenReady !== 'function') {
    opts.logWarn?.('[Widevine] Components API unavailable; DRM playback will be disabled');
    return { status: 'unavailable' };
  }

  const id = typeof components.WIDEVINE_CDM_ID === 'string' && components.WIDEVINE_CDM_ID
    ? components.WIDEVINE_CDM_ID
    : undefined;
  const hadVersion = !!readInstalledVersion(components, id);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const platform = opts.platform ?? process.platform;
  const startedAt = Date.now();

  let timer: ReturnType<typeof setTimeout> | undefined;
  const readyPromise = Promise.resolve().then(() => components.whenReady(id ? [id] : undefined));
  // Avoid unhandled rejections if whenReady() fails after the timeout fires.
  readyPromise.catch(() => {});

  const timeoutPromise = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
    timer.unref?.();
  });

  try {
    const outcome = await Promise.race([
      readyPromise.then((value) => ({ kind: 'ok' as const, value })),
      timeoutPromise.then(() => ({ kind: 'timeout' as const })),
    ]);

    if (outcome.kind === 'timeout') {
      opts.logWarn?.(`[Widevine] Timed out after ${timeoutMs} ms; continuing startup`);
      return { status: 'timeout' };
    }

    const version = readInstalledVersion(components, id) ?? readResultVersion(outcome.value, id);
    const restartRequired = platform === 'linux' && !hadVersion && !!version;
    const elapsed = Date.now() - startedAt;
    if (restartRequired) {
      opts.logInfo?.(`[Widevine] Installed CDM ${version} on Linux in ${elapsed} ms (restart required to activate DRM)`);
    } else {
      opts.logInfo?.(`[Widevine] CDM ready${version ? ` (${version})` : ''} in ${elapsed} ms`);
    }
    return { status: 'ready', version, restartRequired };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    opts.logWarn?.(`[Widevine] CDM initialization failed: ${message}`);
    return { status: 'error', error: message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
