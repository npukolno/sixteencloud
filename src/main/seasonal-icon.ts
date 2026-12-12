import { app, nativeImage, powerMonitor, shell, type BrowserWindow, type NativeImage, type Tray } from 'electron';
import path from 'path';
import { WINTER_SEASON_END } from '../shared/winter-season';

// Explorer cannot load icons inside app.asar. Keep the executable as the
// permanent fallback and only touch stock links owned by this installation.
export function seasonalShortcutIcon(
  link: Electron.ShortcutDetails, exe: string, seasonal: string, winter: boolean,
): string | undefined {
  const same = (a: string, b: string) => path.win32.normalize(a).toLowerCase() === path.win32.normalize(b).toLowerCase();
  if (!same(link.target, exe) || link.iconIndex) return;
  if (winter && (!link.icon || same(link.icon, exe))) return seasonal;
  if (!winter && link.icon && same(link.icon, seasonal)) return exe;
}

function syncWindowsIcons(win: BrowserWindow, winter: boolean): void {
  if (process.platform !== 'win32' || !app.isPackaged) return;
  const exe = process.execPath;
  const seasonal = path.join(process.resourcesPath, 'winter.ico');
  const icon = winter ? seasonal : exe;
  if (!win.isDestroyed()) {
    win.setAppDetails({
      appId: 'com.sixteencloud.app', appIconPath: icon, appIconIndex: 0,
      relaunchCommand: '"' + exe + '"', relaunchDisplayName: 'SixteenCloud',
    });
  }
  const roaming = app.getPath('appData');
  for (const dir of [
    app.getPath('desktop'),
    path.join(roaming, 'Microsoft/Windows/Start Menu/Programs'),
    path.join(roaming, 'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar'),
  ]) {
    const file = path.join(dir, 'SixteenCloud.lnk');
    try {
      const link = shell.readShortcutLink(file);
      const next = seasonalShortcutIcon(link, exe, seasonal, winter);
      if (next) shell.writeShortcutLink(file, 'update', { target: link.target, icon: next, iconIndex: 0 });
    } catch {
      // Optional links may be absent, unreadable or managed by Windows.
    }
  }
}

export function setupSeasonalIcon(win: BrowserWindow, tray: Tray): void {
  if (Date.now() >= WINTER_SEASON_END) return syncWindowsIcons(win, false);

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
    syncWindowsIcons(win, false);
    apply(path.join(assets, 'icons', filename), path.join(assets, 'icons/icon-1024.png'));
  }

  apply(winter);
  syncWindowsIcons(win, true);
  powerMonitor.on('resume', checkExpiry);
  checkExpiry();
}
