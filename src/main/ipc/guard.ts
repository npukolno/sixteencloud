import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import { isTrustedSoundCloudUrl } from '../../shared/security';

/** Reject IPC that does not come from the main SoundCloud window. */
export function assertMainRenderer(event: Pick<IpcMainEvent | IpcMainInvokeEvent, 'sender' | 'senderFrame'>, mainWindow: BrowserWindow): void {
  const frame = event.senderFrame;
  if (event.sender !== mainWindow.webContents || !frame || frame !== mainWindow.webContents.mainFrame ||
      !isTrustedSoundCloudUrl(frame.origin)) throw new Error('Unauthorized IPC sender');
}

/** webContents.send that tolerates a window closed mid-flight. */
export function safeSend(win: BrowserWindow, channel: string, ...args: unknown[]): void {
  if (!win.isDestroyed()) win.webContents.send(channel, ...args);
}
