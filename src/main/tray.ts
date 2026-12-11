import { Tray, Menu, BrowserWindow, app, nativeImage, NativeImage } from 'electron';
import path from 'path';
import { APP_NAME } from '../shared/constants';
import { t } from '../shared/i18n';
import { dispatchPlayback } from './playback';

let tray: Tray | null = null;
let _toggleMiniPlayer: (() => void) | null = null;

export function setMiniPlayerToggle(fn: () => void): void {
  _toggleMiniPlayer = fn;
}

export function createTray(mainWindow: BrowserWindow, openOfflinePlayer: () => void): Tray {
  // Windows draws the tray icon at 16-40 px depending on scaling; the .ico carries
  // each size pre-rendered, a single 256 px PNG gets shrunk and blurred.
  const iconPath = path.join(__dirname, '../../assets/icons', process.platform === 'win32' ? 'icon.ico' : 'icon.png');
  let icon: NativeImage;
  try {
    icon = nativeImage.createFromPath(iconPath);
  } catch {
    icon = nativeImage.createEmpty();
  }

  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);

  const template: any[] = [
    {
      label: t('tray.show'),
      click: () => {
        mainWindow.show();
        mainWindow.focus();
      },
    },
    {
      label: t('tray.settings'),
      click: () => {
        mainWindow.show();
        mainWindow.focus();
        mainWindow.webContents.executeJavaScript('window.__scToggleOverlay?.();').catch(() => {});
      },
    },
    {
      label: t('tray.mini_player'),
      click: () => {
        if (_toggleMiniPlayer) _toggleMiniPlayer();
      },
    },
    { label: t('offline.title'), click: openOfflinePlayer },
    { type: 'separator' },
    {
      label: t('tray.play_pause'),
      click: () => {
        dispatchPlayback(mainWindow, 'play-pause');
      },
    },
    {
      label: t('tray.prev'),
      click: () => {
        dispatchPlayback(mainWindow, 'prev');
      },
    },
    {
      label: t('tray.next'),
      click: () => {
        dispatchPlayback(mainWindow, 'next');
      },
    },
  ];

  template.push({ type: 'separator' });
  template.push({
    label: t('tray.quit'),
    click: () => {
      app.quit();
    },
  });

  const contextMenu = Menu.buildFromTemplate(template);
  tray.setContextMenu(contextMenu);
  tray.setToolTip(APP_NAME);

  tray.on('double-click', () => {
    mainWindow.show();
    mainWindow.focus();
  });

  return tray;
}

export function destroyTray(): void {
  if (tray) {
    tray.destroy();
    tray = null;
  }
}
