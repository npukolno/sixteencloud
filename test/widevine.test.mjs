import test from 'node:test';
import assert from 'node:assert/strict';
import { initWidevine } from '../dist/main/widevine.js';

const CDM_ID = 'oimompecagnajdejgnnjijobebaeigek';

test('initWidevine returns unavailable when the components API is missing', async () => {
  const warnings = [];
  const res = await initWidevine(undefined, { logWarn: (m) => warnings.push(m) });
  assert.deepEqual(res, { status: 'unavailable' });
  assert.equal(warnings.length, 1);
});

test('initWidevine requests the Widevine CDM id and reports its version', async () => {
  let requested;
  const info = [];
  const api = {
    WIDEVINE_CDM_ID: CDM_ID,
    status: () => ({ [CDM_ID]: { status: 'updated', version: '4.10.3112.0' } }),
    whenReady: async (req) => {
      requested = req;
      return [{ id: CDM_ID, status: 'updated', version: '4.10.3112.0' }];
    },
  };
  const res = await initWidevine(api, { platform: 'win32', logInfo: (m) => info.push(m) });
  assert.deepEqual(requested, [CDM_ID]);
  assert.deepEqual(res, { status: 'ready', version: '4.10.3112.0', restartRequired: false });
  assert.match(info[0], /4\.10\.3112\.0/);
});

test('initWidevine flags restartRequired only on first-time Linux install', async () => {
  let installed = false;
  const api = {
    WIDEVINE_CDM_ID: CDM_ID,
    status: () => ({ [CDM_ID]: { status: installed ? 'updated' : 'new', version: installed ? '4.10.3112.0' : '0.0.0.0' } }),
    whenReady: async () => {
      installed = true;
      return [{ id: CDM_ID, status: 'updated', version: '4.10.3112.0' }];
    },
  };
  const first = await initWidevine(api, { platform: 'linux' });
  assert.deepEqual(first, { status: 'ready', version: '4.10.3112.0', restartRequired: true });

  const second = await initWidevine(api, { platform: 'linux' });
  assert.deepEqual(second, { status: 'ready', version: '4.10.3112.0', restartRequired: false });
});

test('initWidevine handles offline errors without throwing', async () => {
  const warnings = [];
  const api = {
    WIDEVINE_CDM_ID: CDM_ID,
    whenReady: async () => { throw new Error('network unreachable'); },
  };
  const res = await initWidevine(api, { logWarn: (m) => warnings.push(m) });
  assert.equal(res.status, 'error');
  assert.match(res.error, /network unreachable/);
  assert.equal(warnings.length, 1);
});

test('initWidevine times out cleanly without hanging startup', async () => {
  const warnings = [];
  let rejectLate;
  const api = {
    WIDEVINE_CDM_ID: CDM_ID,
    whenReady: () => new Promise((_, reject) => { rejectLate = reject; }),
  };
  const res = await initWidevine(api, { timeoutMs: 30, logWarn: (m) => warnings.push(m) });
  assert.deepEqual(res, { status: 'timeout' });
  assert.equal(warnings.length, 1);
  // Late rejection after timeout must not become an unhandled rejection.
  rejectLate(new Error('late failure'));
  await new Promise((r) => setTimeout(r, 10));
});
