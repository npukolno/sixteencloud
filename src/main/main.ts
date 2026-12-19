import { app, BrowserWindow, components, globalShortcut } from 'electron';
import { setupIPC, getStore, initStore, flushHistory } from './ipc';
import { createTray, destroyTray, setMiniPlayerToggle } from './tray';
import { setupSeasonalIcon } from './seasonal-icon';
import { checkForUpdates, setupUpdaterIPC } from './updater';
import { setupDiscordRPC, destroyDiscordRPC } from './discord';
import { setupAiDetector, destroyAiDetector } from './ai-detector';
import { setupOfflineCache } from './offline-cache';
import { registerOfflineScheme, setupOfflinePlayer } from './offline-player';
import { configureLinuxPaths, setupLinuxDesktopIntegration, destroyLinuxDesktopIntegration } from './linux-integration';
import { setupWindowsTaskbar } from './windows-taskbar';
import { CHROME_UA } from '../shared/constants';
import { dispatchPlayback, setupPlayback } from './playback';
import { logInfo, logWarn } from './logger';
import { runInPage } from './page';
import { injectOverlaySystem, setupOverlayIPC } from './overlays';
import { createMainWindow, createSplash } from './window';
import { setupAdblocker } from './adblocker';
import { setupGeoBypass } from './geo-bypass';
import { applyNetworkSettings, setupNetworkIPC } from './network';
import { setupBatterySaver } from './power';
import { registerKeybinds, registerMediaKeys, registerNavigation } from './input';
import { injectPageScript } from './page-scripts';
import { applyContentSecurityPolicy } from './csp';
import { applyPermissionPolicy } from './permissions';
import { findDeepLink, handleDeepLink, registerProtocolClient } from './deep-link';
import { installPulseIdentityShim } from './pulse-shim';
import { setupMiniPlayer, toggleMiniPlayer } from './mini-player';
import { getTitlebarScript } from '../renderer/overlays/titlebar';
import path from 'path';
import { runPackageSmoke } from './package-smoke';
import { initWidevine } from './widevine';

let mainWindow: BrowserWindow | null = null;

const smokeDir = process.env.SIXTEENCLOUD_PACKAGE_SMOKE_DIR;
if (smokeDir) {
  app.setPath('userData', path.join(smokeDir, 'profile'));
  app.setPath('sessionData', path.join(smokeDir, 'profile'));
} else configureLinuxPaths();

// The volume mixer and MPRIS read the app identity from the PulseAudio client,
// where Chromium hardcodes its own name and icon. Force ours; the desktop entry
// (with icon_name=sixteencloud) is written by linux-integration on startup.
if (process.platform === 'linux') {
  app.setDesktopName('SixteenCloud.desktop');
  if (!process.env.PULSE_PROP_OVERRIDE) {
    process.env.PULSE_PROP_OVERRIDE =
      'application.name=SixteenCloud application.icon_name=sixteencloud media.role=Music';
  }
}

// Every session and net.request inherits this UA unless set explicitly, so the
// splash/mini-player/auth windows never advertise Electron to SoundCloud.
app.userAgentFallback = CHROME_UA;

// Chromium flags — set before app is ready
app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal');
// No prewarmed spare renderer and no Cast discovery: memory the app never uses.
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess,MediaRouter');

if (!smokeDir) registerProtocolClient();
registerOfflineScheme();
if (!smokeDir) installPulseIdentityShim();

/** Everything injected into the SoundCloud page on each load, in order. */
function injectPage(win: BrowserWindow, afterInject: () => void): void {
  injectOverlaySystem(win);
  void injectPageScript(win, 'load-watcher');
  void injectPageScript(win, 'media-session');
  runInPage(win, getTitlebarScript()).catch((e: any) => logWarn('Titlebar inject error:', e?.message));
  // After the overlay scripts that define the hooks it calls.
  setImmediate(afterInject);
}

/** One-time store upgrades. */
function migrateSettings(): void {
  const store = getStore();
  // The audio visualizer became a built-in default in v2.1.7. Upgrade the
  // legacy shape once; later user choices keep their own `enabled` value.
  const vizState = store.get('visualizer') as any;
  if (vizState?.version !== 2) {
    store.set('visualizer', {
      enabled: true,
      type: 'wave',
      colorScheme: typeof vizState?.colorScheme === 'string' ? vizState.colorScheme : '#ff5500',
      version: 2,
    } as any);
  }
  // 256/320 kbps MP3 were re-encodes of a 128 kbps stream.
  const quality = store.get('downloader.quality') as string | undefined;
  if (quality === '256' || quality === '320') store.set('downloader.quality', '128');
}

function focusMainWindow(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// Single instance: a second launch focuses this one (and forwards deep links).
if (!smokeDir && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    focusMainWindow();
    const deepLinkUrl = findDeepLink(argv);
    if (deepLinkUrl) handleDeepLink(mainWindow, deepLinkUrl);
  });
}

app.whenReady().then(async () => {
  if (smokeDir) {
    void runPackageSmoke(smokeDir).catch(() => app.exit(1));
    return;
  }
  applyContentSecurityPolicy();
  applyPermissionPolicy();
  initStore();
  migrateSettings();
  // DNS and the anti-DPI route must be in place before the first page load.
  await applyNetworkSettings();

  const splash = createSplash();
  // Initialise the Widevine CDM while the splash is already up so the first
  // SoundCloud load sees com.widevine.alpha without a blank startup delay.
  await initWidevine(components, { logInfo, logWarn });

  let pushPowerState: () => void = () => {};
  let openOffline: (disconnected?: boolean) => void = () => {};
  const win = createMainWindow({
    splash,
    injectPage: (w) => injectPage(w, () => pushPowerState()),
    onUnavailable: () => openOffline(true),
  });
  mainWindow = win;
  setupOverlayIPC(win);
  setupPlayback(win);
  setupIPC(win);
  setupNetworkIPC(win);

  setupGeoBypass();
  setupAdblocker(win);
  pushPowerState = setupBatterySaver(win);
  setupWindowsTaskbar(win, { previous: () => dispatchPlayback(win, 'prev'), playPause: () => dispatchPlayback(win, 'play-pause'), next: () => dispatchPlayback(win, 'next') });
  setupDiscordRPC(win);
  setupAiDetector(win);
  setupOfflineCache(win);
  setupLinuxDesktopIntegration(win);
  setupMiniPlayer(() => mainWindow);
  registerNavigation(win);
  registerKeybinds(win, { toggleMiniPlayer });
  registerMediaKeys(win);
  setMiniPlayerToggle(toggleMiniPlayer);
  openOffline = setupOfflinePlayer(win);
  setupSeasonalIcon(win, createTray(win, () => openOffline()));
  setupUpdaterIPC(win);
  if (getStore().get('settings.autoUpdate') !== false) checkForUpdates(win);

  // Windows passes a deep link on first launch through argv.
  const deepLinkUrl = findDeepLink(process.argv);
  if (deepLinkUrl) handleDeepLink(win, deepLinkUrl);

  // macOS: the dock icon reopens the window that still exists (IPC handlers
  // are bound to it, so a new BrowserWindow would be a dead shell).
  app.on('activate', focusMainWindow);
});

app.on('window-all-closed', () => {
  destroyDiscordRPC();
  destroyAiDetector();
  destroyLinuxDesktopIntegration();
  destroyTray();
  app.quit();
});

app.on('will-quit', () => {
  flushHistory();
  globalShortcut.unregisterAll();
  destroyLinuxDesktopIntegration();
  destroyTray();
});
