import { app, BrowserWindow, dialog, session } from 'electron';
import { spawn } from 'child_process';
import { once } from 'events';
import path from 'path';
import fs from 'fs/promises';
import { setupAppIPC } from './ipc/app';
import { resolveFfmpegPath, runDownloadFfmpeg } from './ipc/downloader';
import { setupHistoryIPC } from './ipc/history';
import { getHistoryFile, getSecret, getStore, initStore, setSecret } from './ipc/store';
import { createMiniPlayer, setupMiniPlayer } from './mini-player';
import { getCachedTracks, offlineMediaId, setupOfflineCache } from './offline-cache';
import { setupOfflinePlayer } from './offline-player';
import { dispatchPlayback, setupPlayback } from './playback';
import { createMainWindow } from './window';
import { setTimeout as delay } from 'timers/promises';

async function until(check: () => Promise<boolean> | boolean, label: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(75);
  }
  throw new Error(label);
}

async function verifyPlaybackAndSettings(): Promise<void> {
  const cache = path.join(app.getPath('userData'), 'offline-cache');
  const name = 'SixteenCloud offline fixture';
  const trackId = 'fixture/offline';
  await fs.mkdir(cache, { recursive: true });
  const media = path.join(cache, offlineMediaId(trackId) + '.mp3');
  await runDownloadFfmpeg(['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=8', '-y', media], AbortSignal.timeout(12_000));
  // Electron can run execFile against an ASAR path even when lyricsync's spawn cannot.
  const decode = spawn(resolveFfmpegPath(), ['-v', 'error', '-nostdin', '-i', media, '-f', 'null', '-'], {
    stdio: 'ignore', windowsHide: true, timeout: 12_000,
  });
  const [code, signal] = await once(decode, 'close');
  if (code !== 0) throw new Error(`FFmpeg decode via spawn failed (${code ?? signal})`);
  await fs.writeFile(media + '.json', JSON.stringify({
    trackId, title: name, artist: 'Fixture', artworkUrl: '', cachedAt: new Date().toISOString(),
    duration: 8, fileSize: (await fs.stat(media)).size,
  }));

  const localSession = session.defaultSession;
  let connected = false;
  let failedRequests = 0;
  localSession.protocol.handle('https', async () => {
    if (connected) return new Response('<main>SoundCloud test fixture</main>', {
      headers: { 'Content-Type': 'text/html' },
    });
    // Keep the last retry in flight while the startup reveal timer fires.
    if (++failedRequests === 3) await delay(1000);
    return Response.error();
  });
  const main = createMainWindow({ splash: null, injectPage: () => {}, onUnavailable: () => { openOffline(true); } });
  setupPlayback(main);
  setupHistoryIPC(main);
  setupOfflineCache(main);
  setupAppIPC(main);
  setupMiniPlayer(() => main);
  const openOffline = setupOfflinePlayer(main);

  const findOffline = () => BrowserWindow.getAllWindows().find(candidate => candidate !== main &&
    candidate.webContents.session !== localSession);
  await until(() => !!findOffline(), 'The offline library did not open after a failed startup');
  const offline = findOffline()!;
  const run = (script: string) => offline.webContents.executeJavaScript(script);
  await until(() => run('Boolean(document.querySelector("button.track"))'), 'The offline library did not render the cached track');
  if (main.isVisible() || await run('document.querySelector("#connection").hidden')) {
    throw new Error('The offline library did not present the reconnect action at startup');
  }
  await run(`document.querySelector('#search').value = 'no such title';
    document.querySelector('#search').dispatchEvent(new Event('input'));
    if (document.querySelector('button.track')) throw new Error('Offline search did not filter');
    document.querySelector('#search').value = 'fixture';
    document.querySelector('#search').dispatchEvent(new Event('input'));
    document.querySelector('button.pin').click();`);
  await until(() => getCachedTracks()[0]?.pinned === true, 'Offline pin did not persist');
  await run('document.querySelector("button.track").click()');
  await until(() => getHistoryFile().getTracks().some(track => (track as { title?: string })?.title === name),
    'Actual offline playback did not reach history');
  dispatchPlayback(main, 'pause');
  await until(() => run('document.querySelector("audio").paused'), 'Shared playback controls did not pause offline audio');
  createMiniPlayer();
  const mini = BrowserWindow.getAllWindows().find(candidate => candidate !== main && candidate !== offline);
  if (!mini) throw new Error('The mini-player did not open');
  await until(() => mini.webContents.executeJavaScript(`document.querySelector('#title')?.textContent === ${JSON.stringify(name)}`),
    'The mini-player did not receive offline track information');
  await mini.webContents.executeJavaScript('document.querySelector("#play").click()');
  await until(() => run('!document.querySelector("audio").paused'), 'The mini-player did not resume offline playback');
  mini.destroy();
  connected = true;
  await run('document.querySelector("#reconnect").click()');
  await until(async () => main.isVisible() && await run('document.querySelector("#connection").hidden'),
    'Offline reconnect did not reach SoundCloud');

  const url = 'https://soundcloud.com/';
  const cookie = { url, name: 'sixteencloud_smoke', value: 'fixture' };
  await localSession.cookies.set(cookie);
  getStore().set('authToken.enabled', true);
  setSecret('authToken.token', 'smoke-fixture');
  const sessionExists = async () => (await localSession.cookies.get({ url, name: cookie.name })).length > 0 &&
    getStore().get('authToken.enabled') === true && getSecret('authToken.token') === 'smoke-fixture';
  await main.webContents.executeJavaScript('window.sixteenCloud.settingsClearCache()');
  if (!await sessionExists()) throw new Error('Clearing the HTTP cache removed the session');
  const originalDialog = dialog.showMessageBox;
  try {
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    await main.webContents.executeJavaScript('window.sixteenCloud.settingsResetSession()');
    if (!await sessionExists()) throw new Error('Cancelling session reset removed the session');
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false });
    // The confirmed action reloads the renderer, so observe its effects from main.
    await main.webContents.executeJavaScript('void window.sixteenCloud.settingsResetSession()');
    await until(async () => !(await localSession.cookies.get({ url, name: cookie.name })).length &&
      getStore().get('authToken.enabled') === false && !getSecret('authToken.token'), 'Session reset did not clear stored sign-in');
  } finally {
    dialog.showMessageBox = originalDialog;
  }
}

/** Run only when a packaging check supplies a disposable profile directory. */
export async function runPackageSmoke(dir: string): Promise<void> {
  let report: Record<string, unknown>;
  try {
    initStore();
    const preload = path.join(__dirname, '../preload/mini-preload.js');
    const html = path.join(__dirname, '../renderer/mini-player/index.html');
    await Promise.all([
      fs.access(preload), fs.access(html),
      fs.access(path.join(__dirname, '../preload/offline-preload.js')),
      fs.access(path.join(__dirname, '../renderer/offline-player/index.html')),
      fs.access(path.join(__dirname, '../renderer/page/lyricsync.js')),
    ]);
    if (!getHistoryFile().getTracks().some((item: any) => item?.title === 'SixteenCloud migration fixture')) {
      throw new Error('The previous-format history did not migrate');
    }
    if (getStore().get('language') !== 'ru') throw new Error('The previous profile settings did not migrate');
    await verifyPlaybackAndSettings();
    report = { ok: true, version: app.getVersion(), arch: process.arch, packaged: app.isPackaged, ffmpeg: !!resolveFfmpegPath(),
      offlinePlayback: true, sessionReset: true };
  } catch (error) {
    report = { ok: false, error: String(error) };
  }
  await fs.writeFile(path.join(dir, 'result.json'), JSON.stringify(report), 'utf8');
  app.exit(report.ok ? 0 : 1);
}
