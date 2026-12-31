import type { ClientMessage, ServerMessage } from './protocol';

export interface DesktopSourceDto {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnailDataUrl: string;
  appIconDataUrl: string | null;
}

export interface UpnpStatusDto {
  status: 'idle' | 'pending' | 'mapped' | 'failed';
  mappedTcp: boolean;
  mappedUdp: boolean;
  port: number;
  message: string;
  method: 'upnp' | 'nat-pmp' | 'pcp' | null;
  externalIp: string | null;
  gateway: string | null;
}

export interface HostNetworkDto {
  port: number;
  roomCode: string;
  fingerprint: string;
  publicIp: string | null;
  publicIpProvider: string | null;
  lanIps: string[];
  primaryLanIp: string | null;
  publicInvite: string | null;
  lanInvites: string[];
  upnp: UpnpStatusDto;
}

export interface HostStartDto {
  hostToken: string;
  fingerprint: string;
  network: HostNetworkDto;
}

export interface JoinRequestDto {
  host: string;
  port: number;
  roomCode: string;
  fingerprint: string;
  displayName: string;
}

export type MainToRendererEvent =
  | { type: 'signaling'; message: ServerMessage }
  | { type: 'signaling-closed'; reason: string }
  | { type: 'host-network'; network: HostNetworkDto }
  | { type: 'protocol-invite'; invite: string }
  | { type: 'permission-error'; permission: 'camera' | 'microphone' | 'screen'; message: string };

export interface DirectMeetApi {
  platform: string;
  hostStart: (displayName: string, usePublicServers?: boolean) => Promise<HostStartDto>;
  hostStop: () => Promise<void>;
  joinConnect: (request: JoinRequestDto) => Promise<void>;
  send: (message: ClientMessage) => Promise<void>;
  disconnect: () => Promise<void>;
  getDesktopSources: () => Promise<DesktopSourceDto[]>;
  getNetworkInfo: () => Promise<HostNetworkDto | null>;
  lookupPublicIp: () => Promise<HostNetworkDto | null>;
  copyText: (text: string) => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  fileTempCreate: (fileId: string) => Promise<void>;
  fileTempWrite: (fileId: string, chunk: Uint8Array) => Promise<number>;
  fileTempFinish: (fileId: string) => Promise<{ sha256: string; size: number }>;
  fileTempDelete: (fileId: string) => Promise<void>;
  fileSave: (fileId: string, fileName: string) => Promise<string | null>;
  onEvent: (listener: (event: MainToRendererEvent) => void) => () => void;
}
