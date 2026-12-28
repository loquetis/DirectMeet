import { randomUUID } from 'node:crypto';
import https from 'node:https';
import { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import {
  CHAT_FILE_CHUNK_BYTES,
  MAX_CHAT_FILE_HISTORY_BYTES,
  MAX_PARTICIPANTS,
} from '../../shared/constants';
import { isValidRoomCode, normalizeRoomCode } from '../../shared/invite';
import type {
  ChatFileInfo,
  ChatPayload,
  ClientMessage,
  ParticipantInfo,
  PendingGuest,
  Role,
  ServerMessage,
  SignalData,
} from '../../shared/protocol';
import {
  chunkCountForSize,
  isValidChatFileChunk,
  isValidChatFileSize,
  isValidChatText,
  isValidDisplayName,
  sanitizeChatText,
  sanitizeDisplayName,
  sanitizeFileName,
} from '../../shared/validation';

export interface SignalingServerOptions {
  port: number;
  host?: string;
  tls: { key: string; cert: string };
  roomCode: string;
  hostToken: string;
  hostDisplayName?: string;
}

interface ClientRecord {
  id: string;
  socket: WebSocket;
  ip: string;
  displayName: string;
  role: Role | null;
  admitted: boolean;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
}

function clientIp(socket: WebSocket, reqIp?: string): string {
  const raw = reqIp || socket.url || '';
  return raw.replace('::ffff:', '') || 'unknown';
}

interface IncomingFile {
  meta: ChatFileInfo;
  chunks: Map<number, Buffer>;
  receivedBytes: number;
  from: string;
  displayName: string;
}

interface StoredFile {
  meta: ChatFileInfo;
  from: string;
  displayName: string;
  data: Buffer;
}

export class SignalingServer {
  readonly roomCode: string;
  readonly hostToken: string;
  private readonly tls: { key: string; cert: string };
  private readonly listenHost: string;
  private requestedPort: number;
  private httpsServer: https.Server | null = null;
  private wss: WebSocketServer | null = null;
  private clients = new Map<string, ClientRecord>();
  private pending = new Map<string, ClientRecord>();
  private hostId: string | null = null;
  private locked = false;
  private chatHistory: ChatPayload[] = [];
  private incomingFiles = new Map<string, IncomingFile>();
  private storedFiles = new Map<string, StoredFile>();
  private storedFileBytes = 0;
  boundPort = 0;

  constructor(options: SignalingServerOptions) {
    if (!isValidRoomCode(options.roomCode)) {
      throw new Error('Invalid room code');
    }
    this.roomCode = normalizeRoomCode(options.roomCode);
    this.hostToken = options.hostToken;
    this.tls = options.tls;
    this.listenHost = options.host ?? '0.0.0.0';
    this.requestedPort = options.port;
  }

  get isRunning(): boolean {
    return this.httpsServer !== null;
  }

  getLocked(): boolean {
    return this.locked;
  }

  getPendingGuests(): PendingGuest[] {
    return [...this.pending.values()].map((guest) => ({
      id: guest.id,
      displayName: guest.displayName,
      ip: guest.ip,
      requestedAt: Date.now(),
    }));
  }

  getParticipants(): ParticipantInfo[] {
    return [...this.clients.values()].filter((client) => client.admitted).map((client) => this.toParticipant(client));
  }

  async start(): Promise<number> {
    if (this.httpsServer) {
      throw new Error('Signaling server already running');
    }

    this.httpsServer = https.createServer({
      key: this.tls.key,
      cert: this.tls.cert,
    });

    this.wss = new WebSocketServer({ server: this.httpsServer });
    this.wss.on('connection', (socket, request) => {
      this.handleConnection(socket, request.socket.remoteAddress);
    });

    await new Promise<void>((resolve, reject) => {
      this.httpsServer!.once('error', reject);
      this.httpsServer!.listen(this.requestedPort, this.listenHost, () => resolve());
    });

    const address = this.httpsServer.address() as AddressInfo;
    this.boundPort = address.port;
    return this.boundPort;
  }

  async stop(): Promise<void> {
    for (const client of this.clients.values()) {
      this.send(client.socket, { type: 'host-ended', reason: 'The host ended the meeting.' });
      client.socket.close();
    }
    this.clients.clear();
    this.pending.clear();
    this.hostId = null;
    this.locked = false;
    this.chatHistory = [];
    this.incomingFiles.clear();
    this.storedFiles.clear();
    this.storedFileBytes = 0;

    await new Promise<void>((resolve) => {
      if (this.wss) {
        this.wss.close(() => resolve());
        this.wss = null;
      } else {
        resolve();
      }
    });

    await new Promise<void>((resolve) => {
      if (this.httpsServer) {
        this.httpsServer.close(() => resolve());
        this.httpsServer = null;
      } else {
        resolve();
      }
    });
    this.boundPort = 0;
  }

  private handleConnection(socket: WebSocket, remoteAddress?: string): void {
    const id = randomUUID();
    const record: ClientRecord = {
      id,
      socket,
      ip: clientIp(socket, remoteAddress),
      displayName: '',
      role: null,
      admitted: false,
      audioEnabled: true,
      videoEnabled: true,
      screenSharing: false,
    };
    this.clients.set(id, record);
    this.send(socket, { type: 'hello', clientId: id });

    socket.on('message', (raw) => {
      this.handleRawMessage(record, raw.toString());
    });
    socket.on('close', () => this.handleDisconnect(record));
    socket.on('error', () => this.handleDisconnect(record));
  }

  private handleRawMessage(client: ClientRecord, raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.send(client.socket, { type: 'error', code: 'bad-json', message: 'Messages must be JSON.' });
      return;
    }
    if (!parsed || typeof parsed !== 'object' || typeof (parsed as { type?: unknown }).type !== 'string') {
      this.send(client.socket, { type: 'error', code: 'bad-message', message: 'Malformed signaling message.' });
      return;
    }
    this.handleMessage(client, parsed as ClientMessage);
  }

  private handleMessage(client: ClientRecord, message: ClientMessage): void {
    switch (message.type) {
      case 'join':
        this.handleJoin(client, message);
        break;
      case 'lobby-allow':
        this.requireHost(client, () => this.allowGuest(message.guestId));
        break;
      case 'lobby-deny':
        this.requireHost(client, () => this.denyGuest(message.guestId, message.reason));
        break;
      case 'kick':
        this.requireHost(client, () => this.kickParticipant(message.participantId));
        break;
      case 'lock-room':
        this.requireHost(client, () => this.setLocked(Boolean(message.locked)));
        break;
      case 'signal':
        this.relaySignal(client, message.to, message.data);
        break;
      case 'chat':
        this.handleChat(client, message.text);
        break;
      case 'file-start':
        this.handleFileStart(client, message.file);
        break;
      case 'file-chunk':
        this.handleFileChunk(client, message.fileId, message.index, message.data);
        break;
      case 'file-end':
        this.handleFileEnd(client, message.fileId);
        break;
      case 'media-state':
        this.handleMediaState(client, message);
        break;
      case 'leave':
        client.socket.close();
        break;
      default:
        this.send(client.socket, { type: 'error', code: 'unknown-type', message: 'Unknown message type.' });
    }
  }

  private handleJoin(client: ClientRecord, message: Extract<ClientMessage, { type: 'join' }>): void {
    if (client.role) {
      this.send(client.socket, { type: 'error', code: 'already-joined', message: 'Already joined.' });
      return;
    }
    const displayName = sanitizeDisplayName(message.displayName ?? '');
    if (!isValidDisplayName(displayName)) {
      this.send(client.socket, { type: 'error', code: 'bad-name', message: 'Enter a display name (1–32 characters).' });
      return;
    }
    const roomCode = normalizeRoomCode(message.roomCode ?? '');
    if (roomCode !== this.roomCode) {
      this.send(client.socket, { type: 'error', code: 'bad-room', message: 'Room code does not match this meeting.' });
      client.socket.close();
      return;
    }

    client.displayName = displayName;
    const isHost = Boolean(message.hostToken && message.hostToken === this.hostToken);

    if (isHost) {
      if (this.hostId && this.hostId !== client.id) {
        this.send(client.socket, { type: 'error', code: 'host-exists', message: 'A host is already connected.' });
        client.socket.close();
        return;
      }
      client.role = 'host';
      client.admitted = true;
      this.hostId = client.id;
      this.admit(client);
      this.broadcastLobby();
      return;
    }

    if (this.locked) {
      this.send(client.socket, { type: 'denied', reason: 'This meeting is locked. New guests cannot join.' });
      client.socket.close();
      return;
    }

    if (!this.hostId) {
      this.send(client.socket, { type: 'error', code: 'no-host', message: 'The host is not connected yet.' });
      client.socket.close();
      return;
    }

    const admittedCount = this.getParticipants().length;
    if (admittedCount >= MAX_PARTICIPANTS) {
      this.send(client.socket, { type: 'denied', reason: 'This meeting is full.' });
      client.socket.close();
      return;
    }

    client.role = 'guest';
    client.admitted = false;
    this.pending.set(client.id, client);
    const hostName = this.clients.get(this.hostId)?.displayName ?? 'Host';
    this.send(client.socket, { type: 'lobby-waiting', roomCode: this.roomCode, hostName });
    this.broadcastLobby();
  }

  private allowGuest(guestId: string): void {
    const guest = this.pending.get(guestId);
    if (!guest) return;
    if (this.getParticipants().length >= MAX_PARTICIPANTS) {
      this.denyGuest(guestId, 'This meeting is full.');
      return;
    }
    this.pending.delete(guestId);
    guest.admitted = true;
    this.admit(guest);
    this.broadcastLobby();
  }

  private denyGuest(guestId: string, reason?: string): void {
    const guest = this.pending.get(guestId);
    if (!guest) return;
    this.pending.delete(guestId);
    this.send(guest.socket, {
      type: 'denied',
      reason: reason?.trim() || 'The host denied your request to join.',
    });
    guest.socket.close();
    this.clients.delete(guest.id);
    this.broadcastLobby();
  }

  private kickParticipant(participantId: string): void {
    if (participantId === this.hostId) return;
    const participant = this.clients.get(participantId);
    if (!participant || !participant.admitted) return;
    this.send(participant.socket, { type: 'kicked', reason: 'The host removed you from the meeting.' });
    participant.socket.close();
  }

  private setLocked(locked: boolean): void {
    this.locked = locked;
    this.broadcastAdmitted({ type: 'room-lock', locked });
    this.broadcastLobby();
  }

  private admit(client: ClientRecord): void {
    const participants = this.getParticipants();
    this.send(client.socket, {
      type: 'admitted',
      self: this.toParticipant(client),
      participants,
      locked: this.locked,
      roomCode: this.roomCode,
    });
    for (const other of this.clients.values()) {
      if (other.admitted && other.id !== client.id) {
        this.send(other.socket, { type: 'participant-joined', participant: this.toParticipant(client) });
      }
    }
    for (const message of this.chatHistory) {
      this.send(client.socket, { type: 'chat', message });
      if (message.file) {
        this.replayStoredFile(client, message);
      }
    }
  }

  private relaySignal(client: ClientRecord, to: string, data: SignalData): void {
    if (!client.admitted) return;
    const target = this.clients.get(to);
    if (!target || !target.admitted) return;
    this.send(target.socket, { type: 'signal', from: client.id, data });
  }

  private handleChat(client: ClientRecord, text: string): void {
    if (!client.admitted) return;
    if (!isValidChatText(text)) return;
    const payload: ChatPayload = {
      id: randomUUID(),
      from: client.id,
      displayName: client.displayName,
      text: sanitizeChatText(text),
      ts: Date.now(),
    };
    this.chatHistory.push(payload);
    if (this.chatHistory.length > 500) {
      this.chatHistory.shift();
    }
    this.broadcastAdmitted({ type: 'chat', message: payload });
  }

  private handleFileStart(client: ClientRecord, file: ChatFileInfo): void {
    if (!client.admitted) return;
    const name = sanitizeFileName(file?.name ?? '');
    const size = Number(file?.size);
    const mime = typeof file?.mime === 'string' ? file.mime.slice(0, 120) : 'application/octet-stream';
    const id = typeof file?.id === 'string' ? file.id : '';
    if (!id || id.length < 8 || id.length > 80 || !isValidChatFileSize(size)) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'That file cannot be shared.' });
      return;
    }
    const chunkCount = chunkCountForSize(size);
    if (file.chunkCount !== chunkCount) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'File chunk metadata is invalid.' });
      return;
    }
    const meta: ChatFileInfo = { id, name, size, mime: mime || 'application/octet-stream', chunkCount };
    this.incomingFiles.set(this.transferKey(client.id, id), {
      meta,
      chunks: new Map(),
      receivedBytes: 0,
      from: client.id,
      displayName: client.displayName,
    });
    this.broadcastAdmitted(
      { type: 'file-start', from: client.id, displayName: client.displayName, file: meta },
      client.id,
    );
  }

  private handleFileChunk(client: ClientRecord, fileId: string, index: number, data: string): void {
    if (!client.admitted) return;
    const transfer = this.incomingFiles.get(this.transferKey(client.id, fileId));
    if (!transfer) return;
    if (!isValidChatFileChunk(index, data, transfer.meta.chunkCount)) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'A file chunk was rejected.' });
      return;
    }
    if (transfer.chunks.has(index)) return;
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length === 0 || bytes.length > CHAT_FILE_CHUNK_BYTES) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'A file chunk was rejected.' });
      return;
    }
    transfer.chunks.set(index, bytes);
    transfer.receivedBytes += bytes.length;
    if (transfer.receivedBytes > transfer.meta.size) {
      this.incomingFiles.delete(this.transferKey(client.id, fileId));
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'The shared file exceeded its declared size.' });
      return;
    }
    this.broadcastAdmitted({ type: 'file-chunk', from: client.id, fileId, index, data }, client.id);
  }

  private handleFileEnd(client: ClientRecord, fileId: string): void {
    if (!client.admitted) return;
    const key = this.transferKey(client.id, fileId);
    const transfer = this.incomingFiles.get(key);
    if (!transfer) return;
    this.incomingFiles.delete(key);
    if (transfer.chunks.size !== transfer.meta.chunkCount || transfer.receivedBytes !== transfer.meta.size) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'The shared file was incomplete.' });
      return;
    }
    const payload: ChatPayload = {
      id: transfer.meta.id,
      from: client.id,
      displayName: client.displayName,
      text: transfer.meta.name,
      ts: Date.now(),
      file: transfer.meta,
    };
    this.chatHistory.push(payload);
    if (this.chatHistory.length > 500) {
      this.chatHistory.shift();
    }
    this.storeFile(transfer);
    this.broadcastAdmitted({
      type: 'file-end',
      from: client.id,
      displayName: client.displayName,
      file: transfer.meta,
      ts: payload.ts,
    });
  }

  private storeFile(transfer: IncomingFile): void {
    const parts: Buffer[] = [];
    for (let index = 0; index < transfer.meta.chunkCount; index += 1) {
      const chunk = transfer.chunks.get(index);
      if (!chunk) return;
      parts.push(chunk);
    }
    const data = Buffer.concat(parts);
    while (this.storedFileBytes + data.length > MAX_CHAT_FILE_HISTORY_BYTES && this.storedFiles.size > 0) {
      const oldest = this.storedFiles.keys().next().value;
      if (!oldest) break;
      const removed = this.storedFiles.get(oldest);
      this.storedFiles.delete(oldest);
      this.storedFileBytes -= removed?.data.length ?? 0;
    }
    if (data.length > MAX_CHAT_FILE_HISTORY_BYTES) return;
    this.storedFiles.set(transfer.meta.id, {
      meta: transfer.meta,
      from: transfer.from,
      displayName: transfer.displayName,
      data,
    });
    this.storedFileBytes += data.length;
  }

  private replayStoredFile(client: ClientRecord, message: ChatPayload): void {
    if (!message.file) return;
    const stored = this.storedFiles.get(message.file.id);
    if (!stored) return;
    this.send(client.socket, {
      type: 'file-start',
      from: stored.from,
      displayName: stored.displayName,
      file: stored.meta,
    });
    for (let index = 0; index < stored.meta.chunkCount; index += 1) {
      const start = index * CHAT_FILE_CHUNK_BYTES;
      const chunk = stored.data.subarray(start, start + CHAT_FILE_CHUNK_BYTES);
      this.send(client.socket, {
        type: 'file-chunk',
        from: stored.from,
        fileId: stored.meta.id,
        index,
        data: chunk.toString('base64'),
      });
    }
    this.send(client.socket, {
      type: 'file-end',
      from: stored.from,
      displayName: stored.displayName,
      file: stored.meta,
      ts: message.ts,
    });
  }

  private transferKey(clientId: string, fileId: string): string {
    return `${clientId}:${fileId}`;
  }

  private handleMediaState(
    client: ClientRecord,
    message: Extract<ClientMessage, { type: 'media-state' }>,
  ): void {
    if (!client.admitted) return;
    client.audioEnabled = Boolean(message.audioEnabled);
    client.videoEnabled = Boolean(message.videoEnabled);
    client.screenSharing = Boolean(message.screenSharing);
    this.broadcastAdmitted(
      {
        type: 'media-state',
        participantId: client.id,
        audioEnabled: client.audioEnabled,
        videoEnabled: client.videoEnabled,
        screenSharing: client.screenSharing,
      },
      client.id,
    );
  }

  private handleDisconnect(client: ClientRecord): void {
    if (!this.clients.has(client.id)) return;
    this.clients.delete(client.id);
    this.pending.delete(client.id);

    if (client.id === this.hostId) {
      this.hostId = null;
      for (const other of this.clients.values()) {
        this.send(other.socket, { type: 'host-ended', reason: 'The host ended the meeting.' });
        other.socket.close();
      }
      this.clients.clear();
      this.pending.clear();
      return;
    }

    if (client.admitted) {
      this.broadcastAdmitted({ type: 'participant-left', participantId: client.id });
    } else {
      this.broadcastLobby();
    }
  }

  private requireHost(client: ClientRecord, action: () => void): void {
    if (client.role !== 'host' || client.id !== this.hostId) {
      this.send(client.socket, { type: 'error', code: 'forbidden', message: 'Only the host can do that.' });
      return;
    }
    action();
  }

  private broadcastLobby(): void {
    if (!this.hostId) return;
    const host = this.clients.get(this.hostId);
    if (!host) return;
    this.send(host.socket, {
      type: 'lobby-update',
      pending: this.getPendingGuests(),
      locked: this.locked,
    });
  }

  private broadcastAdmitted(message: ServerMessage, exceptId?: string): void {
    for (const client of this.clients.values()) {
      if (!client.admitted) continue;
      if (exceptId && client.id === exceptId) continue;
      this.send(client.socket, message);
    }
  }

  private toParticipant(client: ClientRecord): ParticipantInfo {
    return {
      id: client.id,
      displayName: client.displayName,
      role: client.role ?? 'guest',
      audioEnabled: client.audioEnabled,
      videoEnabled: client.videoEnabled,
      screenSharing: client.screenSharing,
    };
  }

  private send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }
}

export async function findAvailablePort(preferred: number, host = '0.0.0.0'): Promise<number> {
  const net = await import('node:net');
  const tryPort = (port: number) =>
    new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, host, () => {
        server.close(() => resolve(true));
      });
    });

  for (let port = preferred; port < preferred + 20; port += 1) {
    if (await tryPort(port)) return port;
  }
  return preferred;
}
