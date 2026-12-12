import { app, nativeImage, powerMonitor, type BrowserWindow, type NativeImage, type Tray } from 'electron';
import path from 'path';
import { WINTER_SEASON_END } from '../shared/winter-season';

export function setupSeasonalIcon(win: BrowserWindow, tray: Tray): void {
  if (Date.now() >= WINTER_SEASON_END) return;

  const onWindows = process.platform === 'win32';
  const filename = onWindows ? 'icon.ico' : 'icon.png';
  const assets = path.join(__dirname, '../../assets');
  const winter = nativeImage.createFromPath(path.join(assets, 'winter-icons', filename));
  if (winter.isEmpty()) return;

  function apply(icon: NativeImage | string, dockIcon = icon): void {
    if (process.platform !== 'darwin' && !win.isDestroyed()) win.setIcon(icon);
    if (!tray.isDestroyed()) tray.setImage(icon);
    app.dock?.setIcon(dockIcon);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  function checkExpiry(): void {
    clearTimeout(timer);
    const remaining = WINTER_SEASON_END - Date.now();
    if (remaining > 0) {
      // Node clamps delays above ~24 days to 1 ms.
      timer = setTimeout(checkExpiry, Math.min(remaining, 2147483647)).unref();
      return;
    }
    powerMonitor.removeListener('resume', checkExpiry);
    apply(path.join(assets, 'icons', filename), path.join(assets, 'icons/icon-1024.png'));
  }

  apply(winter);
  powerMonitor.on('resume', checkExpiry);
  checkExpiry();
}
