import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../shared/constants';
import { installAudioHook } from './audio-hook';
import { installFingerprintAlignment } from './fingerprint';
import { installApiTap } from './api-tap';
import { installMediaDevicesStub } from './media-devices';

// Install the audio graph hook in the page's main world before SoundCloud
// scripts run. Must happen from preload — page code may create its
// AudioContext at any moment after boot.
try {
  contextBridge.executeInMainWorld({ func: installAudioHook });
} catch (e) {
  console.warn('[SixteenCloud] audio hook injection failed:', e);
}

// Align navigator.userAgentData with the platform UA before page scripts run.
// A challenge that compares JS-visible client hints against the request
// headers must not see Electron's own brand list.
try {
  contextBridge.executeInMainWorld({ func: installFingerprintAlignment });
} catch (e) {
  console.warn('[SixteenCloud] fingerprint alignment injection failed:', e);
}

// Passive tap on SoundCloud's own API responses (track flags, catalog).
try {
  contextBridge.executeInMainWorld({ func: installApiTap });
} catch (e) {
  console.warn('[SixteenCloud] api tap injection failed:', e);
}

// No camera/microphone use: keep the page from starting the capture service.
try {
  contextBridge.executeInMainWorld({ func: installMediaDevicesStub });
} catch (e) {
  console.warn('[SixteenCloud] media devices stub injection failed:', e);
}

type Unsubscribe = () => void;

/**
 * Listen on a main → renderer channel. Returns an unsubscribe function, so a
 * script injected more than once (e.g. the update banner after every page
 * load) can drop its old callback instead of stacking a new one.
 */
function subscribe<T>(channel: string, callback: (payload: T) => void): Unsubscribe {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.removeListener(channel, listener); };
}

const api = {
  // Store
  storeGet: (key: string): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.STORE_GET, key),
  storeSet: (key: string, value: unknown): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.STORE_SET, key, value),

  // Geo-Bypass
  geoSetProxy: (proxyUrl: string, country: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.GEO_SET_PROXY, proxyUrl, country),
  geoTestProxy: (proxyUrl: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC_CHANNELS.GEO_TEST_PROXY, proxyUrl),
  networkTest: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.NETWORK_TEST),
  networkApply: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.NETWORK_APPLY),

  // Playlist import
  importLoad: (input: string): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_LOAD, input),
  importFile: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_FILE),
  importOpenWindow: (url: string): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_OPEN_WINDOW, url),
  importFromWindow: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_FROM_WINDOW),
  importMatch: (tracks: unknown[]): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_MATCH, tracks),
  importCancel: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_CANCEL),
  importCreate: (name: string, ids: number[], sharing: string): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_CREATE, name, ids, sharing),
  importAccounts: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_ACCOUNTS),
  importAccountOpen: (id: string, target: string): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_ACCOUNT_OPEN, id, target),
  importAccountLogout: (id: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.IMPORT_ACCOUNT_LOGOUT, id),
  onImportAccountsChanged: (callback: () => void): Unsubscribe => subscribe<void>(IPC_CHANNELS.IMPORT_ACCOUNTS_CHANGED, callback),
  onImportReading: (callback: (found: number) => void): Unsubscribe => subscribe<number>(IPC_CHANNELS.IMPORT_READING, callback),
  onImportNotice: (callback: (key: string) => void): Unsubscribe => subscribe<string>(IPC_CHANNELS.IMPORT_NOTICE, callback),
  onImportProgress: (callback: (progress: { done: number; total: number }) => void): Unsubscribe =>
    subscribe<{ done: number; total: number }>(IPC_CHANNELS.IMPORT_PROGRESS, callback),

  // Discord
  discordToggle: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DISCORD_TOGGLE, enabled),
  discordGetState: (): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.DISCORD_GET_STATE),
  discordReconnect: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DISCORD_RECONNECT),
  onDiscordState: (callback: (state: unknown) => void): Unsubscribe =>
    subscribe<unknown>(IPC_CHANNELS.DISCORD_STATE, callback),

  // AI track detector
  aiGetState: (): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_GET_STATE),
  aiAllowTrack: (trackPath: string, allowed = true): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.AI_ALLOW_TRACK, trackPath, allowed),
  onAiState: (callback: (state: unknown) => void): Unsubscribe =>
    subscribe<unknown>(IPC_CHANNELS.AI_STATE, callback),

  // Adblocker
  adToggle: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.AD_TOGGLE, enabled),
  adUpdateLists: (): Promise<{success: boolean; count?: number; error?: string}> =>
    ipcRenderer.invoke(IPC_CHANNELS.AD_UPDATE_LISTS),
  onAdBlockCount: (callback: (count: number) => void): Unsubscribe =>
    subscribe<number>(IPC_CHANNELS.AD_BLOCK_COUNT, callback),

  // Auth
  authSetToken: (token: string): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.AUTH_SET_TOKEN, token),
  authValidate: (): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.AUTH_VALIDATE),
  authLogout: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.AUTH_LOGOUT),
  onAuthState: (callback: (state: unknown) => void): Unsubscribe =>
    subscribe<unknown>(IPC_CHANNELS.AUTH_STATE, callback),

  // Downloader
  downloadTrack: (request: unknown): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_TRACK, request),
  downloaderResolve: (trackUrl: string): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOADER_RESOLVE, trackUrl),
  downloadSetDir: (): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_SET_DIR),
  downloadGetDir: (): Promise<string> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_GET_DIR),
  onDownloadProgress: (callback: (progress: unknown) => void): Unsubscribe =>
    subscribe<unknown>(IPC_CHANNELS.DOWNLOAD_PROGRESS, callback),
  onDownloadComplete: (callback: (result: unknown) => void): Unsubscribe =>
    subscribe<unknown>(IPC_CHANNELS.DOWNLOAD_COMPLETE, callback),

  // Track info from injected script
  sendTrackInfo: (info: unknown): void => {
    ipcRenderer.send(IPC_CHANNELS.TRACK_INFO, info);
  },

  // Cover-art palette for the player visualizer
  getCoverPalette: (url: string): Promise<{ primary: string; secondary: string; tertiary: string; accent: string } | null> =>
    ipcRenderer.invoke(IPC_CHANNELS.COVER_PALETTE, url),

  // Settings
  settingsClearCache: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_CLEAR_CACHE),
  settingsResetSession: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_RESET_SESSION),
  /** Save every customisable setting to a JSON file (native save dialog, no secrets). */
  settingsExport: (): Promise<{ canceled: boolean; count?: number }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_EXPORT),
  /** Load a settings JSON file (native open dialog); every key is validated in main. */
  settingsImport: (): Promise<{ canceled: boolean; applied?: number; skipped?: number; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_IMPORT),

  // Custom background picture (native open dialog; the file lives in userData)
  themeBgGet: (): Promise<string | null> => ipcRenderer.invoke(IPC_CHANNELS.THEME_BG_GET),
  themeBgPick: (): Promise<{ canceled: boolean; url?: string; error?: string }> => ipcRenderer.invoke(IPC_CHANNELS.THEME_BG_PICK),
  themeBgClear: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.THEME_BG_CLEAR),

  // Window controls
  windowMinimize: (): void => ipcRenderer.send(IPC_CHANNELS.WINDOW_MINIMIZE),
  windowMaximize: (): void => ipcRenderer.send(IPC_CHANNELS.WINDOW_MAXIMIZE),
  windowClose: (): void => ipcRenderer.send(IPC_CHANNELS.WINDOW_CLOSE),
  windowIsMaximized: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.WINDOW_IS_MAXIMIZED),

  // History
  historyGet: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_GET),
  onHistoryUpdated: (callback: (added: boolean) => void): Unsubscribe => subscribe<boolean>(IPC_CHANNELS.HISTORY_UPDATED, callback),
  historyClear: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_CLEAR),
  historySearch: (query: string): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.HISTORY_SEARCH, query),

  // Lyrics (duration in seconds sharpens source matching when known)
  lyricsCandidates: (artist: string, title: string, duration?: number, query?: string): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.LYRICS_CANDIDATES, artist, title, duration, query),
  lyricsPref: (action: string, key: string, value?: unknown): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.LYRICS_PREF, action, key, value),
  lyricsFetch: (artist: string, title: string, duration?: number, token?: string): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.LYRICS_FETCH, artist, title, duration, token),
  lyricsCancelFetch: (token: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.LYRICS_CANCEL, token),
  loadOverlayPanel: (id: string): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.OVERLAY_LOAD_PANEL, id),

  // Lyrics sync (local models)
  lsyncStatus: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_STATUS),
  lsyncInstall: (packs: string[]): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_INSTALL, packs),
  lsyncCancelInstall: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_CANCEL_INSTALL),
  lsyncRemove: (pack: string): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_REMOVE, pack),
  lsyncStart: (request: unknown): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_START, request),
  lsyncCancel: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_CANCEL),
  lsyncCheckText: (text: string): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_CHECK_TEXT, text),
  lsyncSave: (opts: unknown): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_SAVE, opts),
  lsyncEditSaved: (id: string, starts: number[]): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_EDIT_SAVED, id, starts),
  lsyncExport: (id: string, saved = false, starts?: number[]): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_EXPORT, id, saved, starts),
  lsyncPreview: (file: string, start: number): Promise<string> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_PREVIEW, file, start),
  lsyncLibrary: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_LIBRARY),
  lsyncGet: (id: string): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_GET, id),
  lsyncDelete: (id: string): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_DELETE, id),
  lsyncPickFile: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.LSYNC_PICK_FILE),
  onLsyncEvent: (callback: (event: unknown) => void): Unsubscribe =>
    subscribe<unknown>(IPC_CHANNELS.LSYNC_EVENT, callback),

  // Playlist download
  downloadPlaylist: (playlistUrl: string, pageToken?: string, retry = false): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_PLAYLIST, playlistUrl, pageToken || '', retry),

  // Sidebar
  onSidebarToggle: (callback: () => void): Unsubscribe =>
    subscribe<void>(IPC_CHANNELS.SIDEBAR_TOGGLE, () => callback()),
  sidebarNavigate: (url: string): void => {
    ipcRenderer.send(IPC_CHANNELS.SIDEBAR_NAVIGATE, url);
  },

  // Updater
  updaterCheck: (): Promise<unknown> => ipcRenderer.invoke(IPC_CHANNELS.UPDATER_CHECK),
  onUpdaterStatus: (callback: (status: unknown) => void): Unsubscribe =>
    subscribe<unknown>(IPC_CHANNELS.UPDATER_STATUS, callback),
  updaterDownload: (): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.UPDATER_DOWNLOAD),
  updaterInstall: (): void => ipcRenderer.send(IPC_CHANNELS.UPDATER_INSTALL),
  onUpdaterProgress: (callback: (progress: { percent: number }) => void): Unsubscribe =>
    subscribe<{ percent: number }>(IPC_CHANNELS.UPDATER_PROGRESS, callback),

  // Player extras
  notifyTrack: (info: { title: string; artist: string; artwork?: string }): void =>
    ipcRenderer.send(IPC_CHANNELS.NOTIFY_TRACK, info),
  scrobbleSetToken: (token: string): Promise<{ success: boolean; user?: string; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SCROBBLE_TOKEN, token),
  scrobbleStatus: (): Promise<{ hasToken: boolean; user?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.SCROBBLE_STATUS),
  scrobbleSubmit: (entry: { kind: 'now' | 'listen'; artist: string; title: string; durationMs?: number; listenedAt?: number }): void =>
    ipcRenderer.send(IPC_CHANNELS.SCROBBLE_SUBMIT, entry),

  // Media controls
  mediaPlayPause: (): void => ipcRenderer.send(IPC_CHANNELS.MEDIA_PLAY_PAUSE),
  mediaNext: (): void => ipcRenderer.send(IPC_CHANNELS.MEDIA_NEXT),
  mediaPrev: (): void => ipcRenderer.send(IPC_CHANNELS.MEDIA_PREV),

  // Download queue
  downloadQueueAdd: (request: unknown): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_QUEUE_ADD, request),
  downloadQueueRemove: (trackId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_QUEUE_REMOVE, trackId),
  downloadQueuePause: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_QUEUE_PAUSE),
  downloadQueueResume: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_QUEUE_RESUME),
  downloadQueueGet: (): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_QUEUE_GET),
  downloadQueueCancel: (trackId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_QUEUE_CANCEL, trackId),
  downloadQueueRetry: (trackId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_QUEUE_RETRY, trackId),
  onDownloadQueueState: (callback: (state: unknown) => void): Unsubscribe =>
    subscribe<unknown>(IPC_CHANNELS.DOWNLOAD_QUEUE_STATE, callback),

  // Download liked tracks
  downloadLiked: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.DOWNLOAD_LIKED),

  // Offline cache
  offlineCacheTrack: (data: unknown): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_CACHE_TRACK, data),
  offlineCacheRemove: (trackId: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_CACHE_REMOVE, trackId),
  offlineCacheList: (): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_CACHE_LIST),
  offlineCacheClear: (): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_CACHE_CLEAR),
  offlineCacheStatus: (): Promise<unknown> =>
    ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_CACHE_STATUS),
  openOfflinePlayer: (trackId?: string): Promise<void> =>
    ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_PLAYER_OPEN, trackId),
  /** Resolve and cache a track page URL (the main process finds the stream). */
  offlineCacheUrl: (request: { trackUrl: string; title?: string; artist?: string; artworkUrl?: string; duration?: number }): Promise<{ success: boolean; message?: string; error?: string }> =>
    ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_CACHE_URL, request),

  // Mini-player
  miniPlayerToggle: (): void =>
    ipcRenderer.send(IPC_CHANNELS.MINI_PLAYER_TOGGLE),
  onMiniPlayerUpdate: (callback: (info: unknown) => void): Unsubscribe =>
    subscribe<unknown>(IPC_CHANNELS.MINI_PLAYER_UPDATE, callback),
};

contextBridge.exposeInMainWorld('sixteenCloud', api);

export type SixteenCloudAPI = typeof api;
