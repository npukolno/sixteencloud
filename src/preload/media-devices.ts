// Runs in the page's main world before SoundCloud scripts
// (contextBridge.executeInMainWorld), so it must be fully self-contained.
//
// SoundCloud and its ad/analytics scripts call enumerateDevices on boot, which
// starts Chromium's VideoCaptureService (~60 MB) for nothing: the app never
// records. Answer the way Chrome does without a media permission: one entry
// per kind, empty ids and labels, so the page sees nothing unusual.
export function installMediaDevicesStub(): void {
  'use strict';
  const devices = (navigator as unknown as { mediaDevices?: MediaDevices }).mediaDevices;
  if (!devices || typeof devices.enumerateDevices !== 'function') return;
  const proto = typeof MediaDeviceInfo === 'function' ? MediaDeviceInfo.prototype : Object.prototype;
  const entry = (kind: string): MediaDeviceInfo => {
    const info = Object.create(proto);
    const fields = { deviceId: '', groupId: '', kind, label: '' };
    for (const [name, value] of Object.entries(fields)) Object.defineProperty(info, name, { value, enumerable: true });
    Object.defineProperty(info, 'toJSON', { value: () => ({ ...fields }) });
    return info;
  };
  const list = [entry('audioinput'), entry('videoinput'), entry('audiooutput')];
  try {
    Object.defineProperty(MediaDevices.prototype, 'enumerateDevices', {
      configurable: true,
      writable: true,
      value: function enumerateDevices() { return Promise.resolve(list.slice()); },
    });
  } catch (e) { /* best-effort */ }
}
