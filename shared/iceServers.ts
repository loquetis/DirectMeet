export interface TurnSettings {
  url: string;
  username: string;
  credential: string;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export const GOOGLE_STUN_SERVERS: IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export function buildIceServers(usePublicServers: boolean, turn?: TurnSettings | null): IceServerConfig[] {
  const url = turn?.url.trim() ?? '';
  const turnServer = url
    ? [{ urls: url, username: turn?.username ?? '', credential: turn?.credential ?? '' }]
    : [];

  if (!usePublicServers) return turnServer;

  // 1.0.2 used both Google STUN servers by default, and only stun.l.google.com
  // when a custom TURN server was configured.
  if (turnServer.length > 0) {
    return [{ urls: 'stun:stun.l.google.com:19302' }, ...turnServer];
  }
  return [...GOOGLE_STUN_SERVERS];
}

export function iceServersIncludePublicStun(servers: IceServerConfig[]): boolean {
  return servers.some((server) => {
    const urls = Array.isArray(server.urls) ? server.urls : [server.urls];
    return urls.some((url) => /stun\.l\.google\.com|stun1\.l\.google\.com/i.test(String(url)));
  });
}
