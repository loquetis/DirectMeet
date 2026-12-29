import { contextBridge, ipcRenderer } from 'electron';
import type { ClientMessage } from '../shared/protocol';
import type { DirectMeetApi, JoinRequestDto, MainToRendererEvent } from '../shared/ipc';

const api: DirectMeetApi = {
  platform: process.platform,
  hostStart: (displayName: string, usePublicServers = false) => ipcRenderer.invoke('host:start', displayName, usePublicServers),
  hostStop: () => ipcRenderer.invoke('host:stop'),
  joinConnect: (request: JoinRequestDto) => ipcRenderer.invoke('join:connect', request),
  send: (message: ClientMessage) => ipcRenderer.invoke('signaling:send', message),
  disconnect: () => ipcRenderer.invoke('signaling:disconnect'),
  getDesktopSources: () => ipcRenderer.invoke('desktop:sources'),
  getNetworkInfo: () => ipcRenderer.invoke('host:network'),
  lookupPublicIp: () => ipcRenderer.invoke('host:lookup-public'),
  copyText: (text: string) => ipcRenderer.invoke('clipboard:write', text),
  openExternal: (url: string) => ipcRenderer.invoke('shell:open', url),
  fileTempCreate: (fileId: string) => ipcRenderer.invoke('file:temp-create', fileId),
  fileTempWrite: (fileId: string, chunk: Uint8Array) => ipcRenderer.invoke('file:temp-write', fileId, chunk),
  fileTempFinish: (fileId: string) => ipcRenderer.invoke('file:temp-finish', fileId),
  fileTempDelete: (fileId: string) => ipcRenderer.invoke('file:temp-delete', fileId),
  fileSave: (fileId: string, fileName: string) => ipcRenderer.invoke('file:save', fileId, fileName),
  onEvent: (listener: (event: MainToRendererEvent) => void) => {
    const wrapped = (_event: Electron.IpcRendererEvent, payload: MainToRendererEvent) => {
      listener(payload);
    };
    ipcRenderer.on('directmeet:event', wrapped);
    return () => {
      ipcRenderer.removeListener('directmeet:event', wrapped);
    };
  },
};

contextBridge.exposeInMainWorld('directmeet', api);
