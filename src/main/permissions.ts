import { session } from 'electron';
import { isPagePermissionAllowed } from '../shared/security';

/** Electron grants every permission by default; allow only what the page needs. */
export function applyPermissionPolicy(): void {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_contents, permission, callback, details) => {
    callback(isPagePermissionAllowed(permission, details.requestingUrl, details.isMainFrame));
  });
  ses.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) =>
    isPagePermissionAllowed(permission, requestingOrigin, details.isMainFrame));
  ses.setDevicePermissionHandler(() => false);
}
