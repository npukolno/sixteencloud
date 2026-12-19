import { BrowserWindow, session, shell } from 'electron';
import path from 'path';
import { CHROME_UA, SOUNDCLOUD_URL, WINDOW_CONFIG } from '../shared/constants';
import { UA_SUMMARY } from '../shared/user-agent';
import { WINTER_SEASON_END } from '../shared/winter-season';
import { isSafeExternalUrl, isTrustedOAuthUrl, isTrustedSoundCloudUrl, mainWindowNavigateDecision, mainWindowOpenDecision } from '../shared/security';
import { getStore } from './ipc';
import { AUTH_PRELOAD, trackAuthWindow } from './auth-windows';
import { logInfo, logWarn } from './logger';
import { runInPage } from './page';

const SPLASH_FADE_MS = 320; // .fade-out in splash.html runs 0.3 s
const REVEAL_FALLBACK_MS = 4000; // error pages may never get overlays
const FORCE_SHOW_MS = 12000;

export function createSplash(): BrowserWindow {
  const splashPath = path.join(__dirname, '../../src/renderer/splash.html');
  const splash = new BrowserWindow({
    width: 400,
    height: 300,
    frame: false,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    center: true,
    backgroundColor: '#111',
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  splash.webContents.setUserAgent(CHROME_UA);
  const hash = Date.now() < WINTER_SEASON_END ? 'winter-logo' : undefined;
  splash.loadFile(splashPath, { hash }).catch((e: any) => logWarn('Splash load error:', e?.message));
  return splash;
}

function fadeOutSplash(splash: BrowserWindow | null): void {
  if (!splash || splash.isDestroyed()) return;
  // The splash is always on top: let it fade out over the main window
  // instead of vanishing in one frame.
  splash.webContents.executeJavaScript("document.getElementById('splash').classList.add('fade-out')").catch(() => {});
  setTimeout(() => { if (!splash.isDestroyed()) splash.close(); }, SPLASH_FADE_MS);
}

function openAuthPopup(win: BrowserWindow, url: string): void {
  const authWin = new BrowserWindow({
    width: 500,
    height: 700,
    parent: win,
    modal: false,
    autoHideMenuBar: true,
    webPreferences: { preload: AUTH_PRELOAD, nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  trackAuthWindow(authWin.webContents, authWin, win);
  authWin.loadURL(url);
  // When OAuth redirects back to SoundCloud, finish in the main window.
  const onNavigate = (event: Electron.Event, navUrl: string, external: boolean) => {
    if (isTrustedSoundCloudUrl(navUrl)) {
      win.loadURL(navUrl);
      authWin.close();
    } else if (!isTrustedOAuthUrl(navUrl)) {
      event.preventDefault();
      if (external && isSafeExternalUrl(navUrl)) shell.openExternal(navUrl).catch(() => {});
    }
  };
  authWin.webContents.on('will-navigate', (event, navUrl) => onNavigate(event, navUrl, true));
  authWin.webContents.on('will-redirect', (event, navUrl) => onNavigate(event, navUrl, false));
}

function installNavigationGuards(win: BrowserWindow): void {
  win.webContents.setWindowOpenHandler(({ url }) => {
    const decision = mainWindowOpenDecision(url);
    // about:blank popups must not inherit the privileged preload.
    if (decision === 'auth-blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: { preload: AUTH_PRELOAD, nodeIntegration: false, contextIsolation: true, sandbox: true },
        },
      };
    }
    try {
      if (decision === 'load-in-main') win.loadURL(url);
      else if (decision === 'oauth-popup') openAuthPopup(win, url);
      else if (decision === 'external') shell.openExternal(url).catch(() => {});
    } catch (e: any) {
      logWarn('Invalid URL in window open handler:', e?.message);
    }
    return { action: 'deny' };
  });

  // Never let the privileged main window navigate to arbitrary content.
  win.webContents.on('will-navigate', (event, url) => {
    const decision = mainWindowNavigateDecision(url);
    if (decision === 'allow') return;
    event.preventDefault();
    if (decision === 'external') shell.openExternal(url).catch(() => {});
  });

  // about:blank popups that later navigate to an OAuth provider.
  win.webContents.on('did-create-window', (childWindow) => {
    trackAuthWindow(childWindow.webContents, childWindow, win);
    childWindow.webContents.on('will-navigate', (_event, navUrl) => {
      if (isTrustedOAuthUrl(navUrl)) return;
      if (isTrustedSoundCloudUrl(navUrl)) win.loadURL(navUrl);
      childWindow.close();
    });
  });
}

/** Returns whether the current main-frame load failed (Chromium's error page is showing). */
function installLoadRecovery(win: BrowserWindow, onUnavailable?: () => void, onLoaded?: () => void): () => boolean {
  let loadFailureCount = 0;
  let waitingForReconnect = false;
  // Keep an error page marked as failed until a new document commits.
  // Electron also emits did-finish-load for Chromium's error pages.
  let currentLoadFailed = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  win.webContents.on('did-navigate', (_event, url) => {
    if (isTrustedSoundCloudUrl(url)) currentLoadFailed = false;
  });
  win.webContents.on('did-fail-load', (_event, errorCode, _desc, validatedURL, isMainFrame) => {
    // Aborted requests (user navigated away) and subframe errors are normal.
    if (errorCode === -3 || !isMainFrame) return;
    currentLoadFailed = true;
    if (waitingForReconnect) return;
    loadFailureCount += 1;
    if ([-106, -105, -109, -118].includes(errorCode) || loadFailureCount === 3) {
      clearTimeout(retry);
      waitingForReconnect = true;
      onUnavailable?.();
      return;
    }
    logInfo(`[SixteenCloud] Page load failed (${errorCode}), attempt ${loadFailureCount}/3: ${validatedURL}`);
    clearTimeout(retry);
    retry = setTimeout(() => { if (!win.isDestroyed()) void win.loadURL(SOUNDCLOUD_URL).catch(() => {}); }, 2000);
  });
  win.webContents.on('did-finish-load', () => {
    if (win.isDestroyed() || currentLoadFailed || !isTrustedSoundCloudUrl(win.webContents.getURL())) return;
    clearTimeout(retry);
    loadFailureCount = 0;
    waitingForReconnect = false;
    onLoaded?.();
  });
  win.once('closed', () => clearTimeout(retry));
  return () => currentLoadFailed;
}

export interface MainWindowOptions {
  splash: BrowserWindow | null;
  /**
   * Called on every dom-ready. Queue all page injections here, in order:
   * the window is revealed once everything queued has run.
   */
  injectPage: (win: BrowserWindow) => void;
  onUnavailable?: () => void;
}

export function createMainWindow(opts: MainWindowOptions): BrowserWindow {
  const iconFile = process.platform === 'win32' ? 'icon.ico' : 'icon.png';
  const win = new BrowserWindow({
    width: WINDOW_CONFIG.width,
    height: WINDOW_CONFIG.height,
    minWidth: WINDOW_CONFIG.minWidth,
    minHeight: WINDOW_CONFIG.minHeight,
    title: 'SixteenCloud',
    icon: path.join(__dirname, '../../assets/icons', iconFile),
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      enableWebSQL: false,
      // Let Chromium throttle hidden UI work while keeping media playback alive.
      backgroundThrottling: true,
    },
    frame: false,
    show: false,
    backgroundColor: '#111',
  });
  win.setMenu(null);
  win.webContents.setUserAgent(CHROME_UA);
  session.defaultSession.setUserAgent(CHROME_UA);
  logInfo(`[SixteenCloud] Browser fingerprint: ${UA_SUMMARY}`);
  win.webContents.setMaxListeners(20);

  win.webContents.on('console-message', (details) => {
    if (details.level === 'error' || details.level === 'warning') {
      const src = details.sourceId ? ` (${details.sourceId}:${details.lineNumber})` : '';
      logWarn(`[page:${details.level}] ${details.message}${src}`);
    }
  });

  installNavigationGuards(win);

  // The splash stays up until SoundCloud has painted and our overlays are in,
  // but never shorter than its intro animation. startMinimized is honoured.
  let splash = opts.splash;
  const shownAt = Date.now();
  let painted = false;
  let overlaysReady = false;
  let revealed = false;
  let networkUnavailable = false;
  let loadFailed = () => false;
  const reveal = () => {
    // Never reveal Chromium's error page; a later successful load reveals the window.
    if (revealed || networkUnavailable || loadFailed() || win.isDestroyed()) return;
    revealed = true;
    logInfo(`[SixteenCloud] Window ready after ${Date.now() - shownAt} ms`);
    fadeOutSplash(splash);
    splash = null;
    if (getStore()?.get('settings.startMinimized')) {
      win.hide();
      return;
    }
    win.show();
    win.focus();
  };
  const revealWhenReady = () => {
    if (painted && overlaysReady) reveal();
  };
  const onUnavailable = opts.onUnavailable;
  loadFailed = installLoadRecovery(win, onUnavailable && (() => {
    networkUnavailable = true;
    fadeOutSplash(splash);
    splash = null;
    onUnavailable();
  }), () => {
    networkUnavailable = false;
    revealWhenReady();
  });
  win.once('ready-to-show', () => {
    logInfo(`[SixteenCloud] ready-to-show fired after ${Date.now() - shownAt} ms`);
    painted = true;
    revealWhenReady();
    setTimeout(reveal, REVEAL_FALLBACK_MS);
  });
  setTimeout(() => {
    if (!revealed) logInfo('[SixteenCloud] Fallback: forcing window visible');
    reveal();
  }, FORCE_SHOW_MS);

  // One ordered pipeline per page load. dom-ready, not did-finish-load: the
  // latter also waits for every ad and tracker script on the page.
  win.webContents.on('dom-ready', () => {
    if (win.isDestroyed()) return;
    opts.injectPage(win);
    if (overlaysReady) return;
    // Scripts run in the order they were queued, so this resolves once
    // everything injectPage queued has executed.
    setImmediate(() => {
      if (win.isDestroyed()) return;
      runInPage(win, '0').catch(() => {}).finally(() => {
        logInfo(`[SixteenCloud] Overlays injected after ${Date.now() - shownAt} ms`);
        overlaysReady = true;
        revealWhenReady();
      });
    });
  });

  win.on('page-title-updated', (event) => {
    event.preventDefault();
    win.setTitle('SixteenCloud');
  });

  // Mouse back/forward buttons (Windows app-command).
  win.on('app-command' as any, (_event: unknown, cmd: string) => {
    const history = win.webContents.navigationHistory;
    if (cmd === 'browser-backward' && history.canGoBack()) history.goBack();
    else if (cmd === 'browser-forward' && history.canGoForward()) history.goForward();
  });

  void win.loadURL(SOUNDCLOUD_URL).catch(() => {});
  return win;
}
