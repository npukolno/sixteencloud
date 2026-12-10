import { ipcMain, type BrowserWindow } from 'electron';
import { IPC_CHANNELS } from '../../shared/constants';
import { logWarn } from '../logger';
import { cacheTrackFromUrl } from '../offline-cache';
import { assertMainRenderer } from './guard';
import { validateOfflineQuickRequest } from './validators';

/**
 * One-click actions from the player bar. The page only names the track page;
 * the stream URL is resolved here, so the renderer never hands us a media URL
 * to fetch.
 */
export function setupQuickActionsIPC(mainWindow: BrowserWindow): void {
  ipcMain.handle(IPC_CHANNELS.OFFLINE_CACHE_URL, async (event, raw: unknown) => {
    assertMainRenderer(event, mainWindow);
    const request = validateOfflineQuickRequest(raw);
    try {
      return await cacheTrackFromUrl(request.trackUrl, request);
    } catch (err: any) {
      logWarn('[QuickActions] offline save failed:', err?.message);
      return { success: false, error: String(err?.message || err) };
    }
  });
}
