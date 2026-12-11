import { app, dialog, ipcMain, type BrowserWindow } from 'electron';
import fs from 'fs';
import path from 'path';
import { IPC_CHANNELS } from '../../shared/constants';
import { BG_EXTENSIONS, BG_MAX_BYTES, sniffImageMime } from '../../shared/theme-background';
import { logInfo, logWarn } from '../logger';
import { assertMainRenderer } from './guard';

/**
 * Custom background picture for the themes panel. The file is copied into
 * userData (the store would choke on megabytes of base64) and handed to the
 * page as a data: URL. The path always comes from the native dialog here.
 */
const bgFile = () => path.join(app.getPath('userData'), 'backgrounds', 'background');

function readBackground(file: string): string | null {
  const stat = fs.statSync(file, { throwIfNoEntry: false });
  if (!stat || !stat.isFile() || stat.size > BG_MAX_BYTES) return null;
  const buf = fs.readFileSync(file);
  const mime = sniffImageMime(buf);
  return mime ? `data:${mime};base64,${buf.toString('base64')}` : null;
}

export function setupThemeBackgroundIPC(mainWindow: BrowserWindow): void {
  ipcMain.handle(IPC_CHANNELS.THEME_BG_GET, (event) => {
    assertMainRenderer(event, mainWindow);
    try { return readBackground(bgFile()); } catch (err: any) {
      logWarn('[Background] Read failed:', err?.message);
      return null;
    }
  });

  ipcMain.handle(IPC_CHANNELS.THEME_BG_PICK, async (event) => {
    assertMainRenderer(event, mainWindow);
    const result = await dialog.showOpenDialog(mainWindow, {
      properties: ['openFile'],
      filters: [{ name: 'Images', extensions: [...BG_EXTENSIONS] }],
    });
    const source = result.filePaths && result.filePaths[0];
    if (result.canceled || !source) return { canceled: true };
    try {
      const stat = fs.statSync(source);
      if (!stat.isFile() || stat.size > BG_MAX_BYTES) return { canceled: false, error: 'too_large' };
      const buf = fs.readFileSync(source);
      const mime = sniffImageMime(buf);
      if (!mime) return { canceled: false, error: 'unsupported' };
      const target = bgFile();
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, buf);
      logInfo(`[Background] Set ${mime}, ${Math.round(buf.length / 1024)} KB`);
      return { canceled: false, url: `data:${mime};base64,${buf.toString('base64')}` };
    } catch (err: any) {
      logWarn('[Background] Pick failed:', err?.message);
      return { canceled: false, error: 'failed' };
    }
  });

  ipcMain.handle(IPC_CHANNELS.THEME_BG_CLEAR, (event) => {
    assertMainRenderer(event, mainWindow);
    fs.rmSync(bgFile(), { force: true });
  });
}
