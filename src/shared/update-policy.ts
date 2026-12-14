// Linux packages are updated by their package manager. Some wrappers (Nix)
// also set APPIMAGE, so explicit package markers take precedence.
export function usesDesktopUpdater(platform: string, env: NodeJS.ProcessEnv): boolean {
  if (env.SIXTEENCLOUD_MANAGED === '1') return false;
  if (platform === 'linux') return !!env.APPIMAGE && !env.FLATPAK_ID && !env.SNAP;
  return platform === 'win32';
}
