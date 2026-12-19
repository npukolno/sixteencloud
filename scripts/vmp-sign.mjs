import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function resolvePython(platform) {
  const candidates = process.env.EVS_PYTHON
    ? [process.env.EVS_PYTHON]
    : platform === 'win32'
      ? ['python', 'python3']
      : ['python3', 'python'];
  for (const cmd of candidates) {
    const check = spawnSync(cmd, ['-c', 'import castlabs_evs'], { stdio: 'ignore' });
    if (check.status === 0) return cmd;
  }
  return null;
}

/**
 * VMP-sign a castLabs ECS directory (packaged app or node_modules/electron/dist)
 * using the free castlabs-evs CLI. Linux does not use VMP and is skipped.
 */
export function signVmpPackage(targetDir, platform = process.platform, { explicit = false } = {}) {
  if (platform === 'linux') {
    console.log('[VMP] Linux does not use VMP signing; skipping');
    return { signed: false, reason: 'linux' };
  }
  if (platform !== 'win32' && platform !== 'darwin') {
    console.log(`[VMP] Unsupported platform ${platform}; skipping`);
    return { signed: false, reason: 'unsupported' };
  }

  const hasCreds = Boolean(process.env.EVS_ACCOUNT_NAME && process.env.EVS_PASSWD);
  const requested = explicit || hasCreds || process.env.SIXTEENCLOUD_VMP_SIGN === '1';
  const required = explicit || process.env.SIXTEENCLOUD_VMP_REQUIRED === '1';

  if (!requested) {
    const msg = '[VMP] Skipping VMP signing (set EVS_ACCOUNT_NAME/EVS_PASSWD or SIXTEENCLOUD_VMP_SIGN=1 to enable)';
    if (required) throw new Error(msg);
    console.log(msg);
    return { signed: false, reason: 'not-configured' };
  }

  const resolvedDir = path.resolve(targetDir);
  if (!existsSync(resolvedDir)) {
    throw new Error(`[VMP] Target directory does not exist: ${resolvedDir}`);
  }

  const python = resolvePython(platform);
  if (!python) {
    const msg = '[VMP] castlabs-evs Python module not found (install with: pip install castlabs-evs)';
    if (required) throw new Error(msg);
    console.warn(msg);
    return { signed: false, reason: 'missing-cli' };
  }

  const nonInteractive = hasCreds || process.env.CI === 'true' || process.env.EVS_NO_ASK === '1';
  const baseArgs = nonInteractive ? ['--no-ask'] : [];

  // In CI / env-var mode, ensure the cached EVS token is fresh before signing.
  if (hasCreds) {
    const auth = spawnSync(python, ['-m', 'castlabs_evs.account', ...baseArgs, 'reauth'], {
      stdio: 'inherit',
      env: process.env,
    });
    if (auth.status !== 0) {
      throw new Error(`[VMP] castlabs_evs.account reauth failed (exit ${auth.status ?? auth.signal})`);
    }
  }

  console.log(`[VMP] Signing ${resolvedDir} for ${platform}...`);
  const sign = spawnSync(python, ['-m', 'castlabs_evs.vmp', ...baseArgs, 'sign-pkg', resolvedDir], {
    stdio: 'inherit',
    env: process.env,
  });
  if (sign.status !== 0) {
    throw new Error(`[VMP] castlabs_evs.vmp sign-pkg failed (exit ${sign.status ?? sign.signal})`);
  }

  console.log(`[VMP] VMP signing complete: ${resolvedDir}`);
  return { signed: true };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  const [targetDir, platform] = process.argv.slice(2);
  if (!targetDir) {
    console.error('Usage: node scripts/vmp-sign.mjs <package-dir> [win32|darwin|linux]');
    process.exit(1);
  }
  signVmpPackage(targetDir, platform || process.platform, { explicit: true });
}
