import type { BrowserWindow } from 'electron';
import { initStore, setupStoreIPC } from './store';
import { setupAppIPC } from './app';
import { setupAuthIPC } from './auth';
import { setupScrobbleIPC } from './scrobble';
import { setupDownloaderIPC } from './downloader';
import { setupHistoryIPC } from './history';
import { setupLyricsIPC } from './lyrics';
import { setupLyricsyncIPC } from '../lyricsync/service';
import { setupQuickActionsIPC } from './quick-actions';
import { setupProfileIPC } from './profile';
import { setupPlaylistImportIPC } from './playlist-import';
import { setupThemeBackgroundIPC } from './theme-background';

export { initStore, getStore, getEncryptionKey, getSecret, setSecret, flushHistory } from './store';
export { assertMainRenderer, safeSend } from './guard';
export { readResponseBuffer, streamResponseToFile } from './net';
export { resolveTrackStream, type ResolvedTrackStream } from './soundcloud-api';

/** Open the store and register every main-window IPC handler. */
export function setupIPC(mainWindow: BrowserWindow): void {
  initStore();
  setupStoreIPC(mainWindow);
  setupAppIPC(mainWindow);
  setupAuthIPC(mainWindow);
  setupScrobbleIPC(mainWindow);
  setupDownloaderIPC(mainWindow);
  setupHistoryIPC(mainWindow);
  setupLyricsIPC(mainWindow);
  setupLyricsyncIPC(mainWindow);
  setupQuickActionsIPC(mainWindow);
  setupProfileIPC(mainWindow);
  setupPlaylistImportIPC(mainWindow);
  setupThemeBackgroundIPC(mainWindow);
}
