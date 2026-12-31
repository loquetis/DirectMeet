import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  desktopCapturer,
  ipcMain,
  nativeImage,
  session,
  shell,
  systemPreferences,
} from 'electron';
import type { WebSocket } from 'ws';
import { PROTOCOL_SCHEME } from '../shared/constants';
import type { HostNetworkDto, JoinRequestDto, MainToRendererEvent } from '../shared/ipc';
import type { ClientMessage, ServerMessage } from '../shared/protocol';
import { isValidFingerprint } from '../shared/fingerprint';
import { isValidHost, isValidPort, isValidRoomCode, normalizeRoomCode } from '../shared/invite';
import { isValidDisplayName, sanitizeDisplayName } from '../shared/validation';
import { FileStore } from './files/fileStore';
import { connectPinnedWebSocket } from './network/tlsClient';
import { HostSession } from './session/hostSession';

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
let mainWindow: BrowserWindow | null = null;
const hostSession = new HostSession();
const fileStore = new FileStore();
let signalingSocket: WebSocket | null = null;
let pendingProtocolInvite: string | null = null;
let shutdownStarted = false;
const clientSessionId = `sess-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

function emit(event: MainToRendererEvent): void {
  mainWindow?.webContents.send('directmeet:event', event);
}

function toNetworkDto(): HostNetworkDto | null {
  if (!hostSession.network) return null;
  return hostSession.network;
}

async function closeSignaling(reason: string): Promise<void> {
  if (signalingSocket) {
    const socket = signalingSocket;
    signalingSocket = null;
    try {
      socket.close();
    } catch {
      socket.terminate();
    }
    emit({ type: 'signaling-closed', reason });
  }
}

async function attachSignaling(socket: WebSocket): Promise<void> {
  await closeSignaling('Replaced by a new connection');
  signalingSocket = socket;
  socket.on('message', (raw) => {
    try {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      emit({ type: 'signaling', message });
    } catch {
      emit({
        type: 'signaling',
        message: { type: 'error', code: 'bad-json', message: 'Received a malformed server message.' },
      });
    }
  });
  socket.on('close', () => {
    if (signalingSocket === socket) {
      signalingSocket = null;
      emit({ type: 'signaling-closed', reason: 'Disconnected from the meeting host.' });
    }
  });
  socket.on('error', () => {
    if (signalingSocket === socket) {
      signalingSocket = null;
      emit({ type: 'signaling-closed', reason: 'The signaling connection failed.' });
    }
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0b0d12',
    title: 'DirectMeet',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAppNavigation(url)) {
      event.preventDefault();
    }
  });

  if (isDev && process.env.VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.webContents.on('did-finish-load', () => {
    if (pendingProtocolInvite) {
      emit({ type: 'protocol-invite', invite: pendingProtocolInvite });
      pendingProtocolInvite = null;
    }
  });
}

function registerIpc(): void {
  ipcMain.handle('host:start', async (_event, displayNameRaw: string, usePublicServersRaw?: boolean) => {
    const displayName = sanitizeDisplayName(displayNameRaw ?? '');
    if (!isValidDisplayName(displayName)) {
      throw new Error('Enter a display name (1–32 characters).');
    }
    const usePublicServers = Boolean(usePublicServersRaw);
    const started = await hostSession.start(displayName, undefined, usePublicServers);
    const socket = await connectPinnedWebSocket({
      host: '127.0.0.1',
      port: started.network.port,
      fingerprint: started.certificate.fingerprint,
    });
    await attachSignaling(socket);
    socket.send(
      JSON.stringify({
        type: 'join',
        roomCode: started.network.roomCode,
        displayName,
        hostToken: started.hostToken,
        sessionId: `host-${started.hostToken.slice(0, 16)}`,
      } satisfies ClientMessage),
    );

    void hostSession.mapPorts(started.network.port).then((upnp) => {
      if (hostSession.network) {
        hostSession.network = { ...hostSession.network, upnp };
        emit({ type: 'host-network', network: hostSession.network });
      }
    });
    if (usePublicServers) {
      const publicIpTimer = setInterval(() => {
        if (hostSession.network?.publicIp) {
          emit({ type: 'host-network', network: hostSession.network });
          clearInterval(publicIpTimer);
        }
      }, 500);
      setTimeout(() => clearInterval(publicIpTimer), 8000);
    }

    return {
      hostToken: started.hostToken,
      fingerprint: started.certificate.fingerprint,
      network: started.network,
    };
  });

  ipcMain.handle('host:lookup-public', async () => {
    const network = await hostSession.lookupPublicIp();
    if (network) emit({ type: 'host-network', network });
    return network;
  });

  ipcMain.handle('host:stop', async () => {
    await closeSignaling('Host stopped the meeting');
    await hostSession.stop();
  });

  ipcMain.handle('join:connect', async (_event, request: JoinRequestDto) => {
    const displayName = sanitizeDisplayName(request.displayName ?? '');
    if (!isValidDisplayName(displayName)) {
      throw new Error('Enter a display name (1–32 characters).');
    }
    if (!isValidHost(request.host)) {
      throw new Error('Enter a valid host IP address.');
    }
    if (!isValidPort(Number(request.port))) {
      throw new Error('Enter a valid port.');
    }
    const roomCode = normalizeRoomCode(request.roomCode ?? '');
    if (!isValidRoomCode(roomCode)) {
      throw new Error('Enter a valid room code.');
    }
    if (!isValidFingerprint(request.fingerprint ?? '')) {
      throw new Error('A SHA-256 certificate fingerprint is required to join securely.');
    }

    try {
      const socket = await connectPinnedWebSocket({
        host: request.host.trim(),
        port: Number(request.port),
        fingerprint: request.fingerprint,
      });
      await attachSignaling(socket);
      socket.send(
        JSON.stringify({
          type: 'join',
        roomCode,
        displayName,
        sessionId: clientSessionId,
      } satisfies ClientMessage),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (message.toLowerCase().includes('fingerprint')) {
        throw new Error('Could not verify the host certificate fingerprint. Check the invite and try again.');
      }
      if (message.toLowerCase().includes('timed out') || message.toLowerCase().includes('econnrefused')) {
        throw new Error(
          `Could not reach ${request.host}:${request.port}. Confirm the host is running and the port is reachable.`,
        );
      }
      throw new Error(`Unable to join the meeting: ${message}`);
    }
  });

  ipcMain.handle('signaling:send', async (_event, message: ClientMessage) => {
    if (!signalingSocket || signalingSocket.readyState !== signalingSocket.OPEN) {
      throw new Error('Not connected to a meeting.');
    }
    signalingSocket.send(JSON.stringify(message));
  });

  ipcMain.handle('signaling:disconnect', async () => {
    await closeSignaling('Left the meeting');
  });

  ipcMain.handle('desktop:sources', async () => {
    if (process.platform === 'darwin') {
      const status = systemPreferences.getMediaAccessStatus('screen');
      if (status !== 'granted') {
        emit({
          type: 'permission-error',
          permission: 'screen',
          message:
            'Screen Recording permission is required. Enable DirectMeet in System Settings → Privacy & Security → Screen Recording.',
        });
      }
    }
    const sources = await desktopCapturer.getSources({
      types: ['screen', 'window'],
      thumbnailSize: { width: 360, height: 202 },
      fetchWindowIcons: true,
    });
    return sources.map((source) => ({
      id: source.id,
      name: source.name,
      kind: source.id.startsWith('screen:') ? 'screen' : 'window',
      thumbnailDataUrl: source.thumbnail.isEmpty() ? '' : source.thumbnail.toDataURL(),
      appIconDataUrl: source.appIcon && !source.appIcon.isEmpty() ? source.appIcon.toDataURL() : null,
    }));
  });

  ipcMain.handle('host:network', async () => toNetworkDto());

  ipcMain.handle('clipboard:write', async (_event, text: string) => {
    clipboard.writeText(String(text ?? ''));
  });

  ipcMain.handle('shell:open', async (_event, url: string) => {
    if (typeof url === 'string' && isAllowedExternalUrl(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle('file:temp-create', async (_event, fileId: string) => {
    await fileStore.createTemp(String(fileId ?? ''));
  });
  ipcMain.handle('file:temp-write', async (_event, fileId: string, chunk: Uint8Array) => {
    return fileStore.appendTemp(String(fileId ?? ''), chunk);
  });
  ipcMain.handle('file:temp-finish', async (_event, fileId: string) => {
    const finished = await fileStore.finishTemp(String(fileId ?? ''));
    return { sha256: finished.sha256, size: finished.size };
  });
  ipcMain.handle('file:temp-delete', async (_event, fileId: string) => {
    await fileStore.deleteTemp(String(fileId ?? ''));
  });
  ipcMain.handle('file:save', async (_event, fileId: string, fileName: string) => {
    return fileStore.saveTemp(String(fileId ?? ''), String(fileName ?? 'shared-file'));
  });
}

function configurePermissions(): void {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    const allowed = permission === 'media' || permission === 'fullscreen' || String(permission) === 'display-capture';
    callback(allowed);
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => {
    return permission === 'media' || permission === 'fullscreen' || String(permission) === 'display-capture';
  });
}

function isAllowedExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isAppNavigation(url: string): boolean {
  if (isDev && process.env.VITE_DEV_SERVER_URL && url.startsWith(process.env.VITE_DEV_SERVER_URL)) {
    return true;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'file:') return false;
    const appIndex = path.join(__dirname, '../dist/index.html');
    return path.normalize(decodeURIComponent(parsed.pathname)) === path.normalize(appIndex);
  } catch {
    return false;
  }
}

function extractInviteFromArgv(argv: string[]): string | null {
  const found = argv.find((arg) => arg.startsWith(`${PROTOCOL_SCHEME}://`));
  return found ?? null;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', (_event, argv) => {
    const invite = extractInviteFromArgv(argv);
    if (invite) {
      if (mainWindow) {
        emit({ type: 'protocol-invite', invite });
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      } else {
        pendingProtocolInvite = invite;
      }
    }
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (mainWindow) {
      emit({ type: 'protocol-invite', invite: url });
    } else {
      pendingProtocolInvite = url;
    }
  });

  app.whenReady().then(() => {
    if (process.defaultApp) {
      if (process.argv.length >= 2) {
        app.setAsDefaultProtocolClient(PROTOCOL_SCHEME, process.execPath, [path.resolve(process.argv[1]!)]);
      }
    } else {
      app.setAsDefaultProtocolClient(PROTOCOL_SCHEME);
    }

    const iconPath = path.join(__dirname, '../build/icon.png');
    const icon = nativeImage.createFromPath(iconPath);
    if (!icon.isEmpty() && process.platform === 'darwin') {
      app.dock?.setIcon(icon);
    }

    configurePermissions();
    registerIpc();
    pendingProtocolInvite = extractInviteFromArgv(process.argv);
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      }
    });
  });

  const shutdownApp = async (reason: string) => {
    if (shutdownStarted) return;
    shutdownStarted = true;
    await closeSignaling(reason);
    await Promise.race([
      hostSession.stop(),
      new Promise<void>((resolve) => {
        setTimeout(resolve, 2500);
      }),
    ]);
    await fileStore.cleanupAll();
  };

  app.on('window-all-closed', () => {
    void shutdownApp('Application closed').finally(() => {
      if (process.platform !== 'darwin') {
        app.quit();
      } else {
        shutdownStarted = false;
      }
    });
  });

  app.on('before-quit', (event) => {
    if (shutdownStarted) return;
    event.preventDefault();
    void shutdownApp('Application closed').finally(() => {
      app.quit();
    });
  });
}
