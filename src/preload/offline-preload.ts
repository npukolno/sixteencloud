import { contextBridge, ipcRenderer } from 'electron';
import { IPC_CHANNELS } from '../shared/constants';

contextBridge.exposeInMainWorld('offlinePlayer', {
  report: (state: unknown): void => ipcRenderer.send(IPC_CHANNELS.OFFLINE_PLAYER_STATE, state),
  onCommand: (callback: (command: string, value?: number) => void): void => {
    ipcRenderer.on(IPC_CHANNELS.OFFLINE_PLAYER_COMMAND, (_event, command, value) => callback(command, value));
  },
  setPinned: (id: string, pinned: boolean): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_PLAYER_PIN, id, pinned),
  retryConnection: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_PLAYER_RETRY),
  enableAntiDpi: (): Promise<boolean> => ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_PLAYER_ANTIDPI),
  windowAction: (action: 'close' | 'minimize' | 'maximize'): Promise<void> => ipcRenderer.invoke(IPC_CHANNELS.OFFLINE_PLAYER_WINDOW, action),
});
