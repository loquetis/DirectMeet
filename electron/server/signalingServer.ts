import { randomUUID } from 'node:crypto';
import https from 'node:https';
import { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import {
  JOIN_TIMEOUT_MS,
  MAX_CONCURRENT_TRANSFERS_PER_GUEST,
  MAX_CONNECTIONS_PER_IP,
  MAX_JOINS_PER_MINUTE,
  MAX_MESSAGES_PER_SECOND,
  MAX_PARTICIPANTS,
  MAX_PENDING_GUESTS,
  WS_MAX_PAYLOAD_JOINED_BYTES,
  WS_MAX_PAYLOAD_PREJOIN_BYTES,
} from '../../shared/constants';
import { parseClientMessage } from '../../shared/messageSchema';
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
  isSha256Hex,
  isValidChatFileInfo,
  isValidChatFileSize,
  isValidChatText,
  isValidDisplayName,
  isValidRelayChunk,
  sanitizeChatText,
  sanitizeDisplayName,
  sanitizeFileName,
} from '../../shared/validation';
import { chunkCountForSize } from '../../shared/fileTransfer';
import { CHAT_FILE_CHUNK_BYTES } from '../../shared/constants';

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
  requestedAt: number;
  screenStreamId: string | null;
  sessionId: string | null;
  messageWindowStart: number;
  messageCount: number;
}

function clientIp(socket: WebSocket, reqIp?: string): string {
  const raw = reqIp || socket.url || '';
  return raw.replace('::ffff:', '') || 'unknown';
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
  private connectionsByIp = new Map<string, number>();
  private joinAttempts = new Map<string, number[]>();
  private kickedSessions = new Set<string>();
  private fileOwners = new Map<string, string>();
  private activeTransfers = new Map<string, Set<string>>();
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
      requestedAt: guest.requestedAt,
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

    this.wss = new WebSocketServer({ server: this.httpsServer, maxPayload: WS_MAX_PAYLOAD_JOINED_BYTES });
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
    this.connectionsByIp.clear();
    this.joinAttempts.clear();
    this.kickedSessions.clear();
    this.fileOwners.clear();
    this.activeTransfers.clear();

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
    const ip = clientIp(socket, remoteAddress);
    const ipCount = this.connectionsByIp.get(ip) ?? 0;
    if (ipCount >= MAX_CONNECTIONS_PER_IP) {
      socket.close();
      return;
    }
    this.connectionsByIp.set(ip, ipCount + 1);

    const id = randomUUID();
    const record: ClientRecord = {
      id,
      socket,
      ip,
      displayName: '',
      role: null,
      admitted: false,
      audioEnabled: true,
      videoEnabled: true,
      screenSharing: false,
      requestedAt: 0,
      screenStreamId: null,
      sessionId: null,
      messageWindowStart: Date.now(),
      messageCount: 0,
    };
    this.clients.set(id, record);
    this.send(socket, { type: 'hello', clientId: id });

    const joinTimer = setTimeout(() => {
      if (!record.role && this.clients.has(record.id)) {
        this.send(socket, { type: 'error', code: 'join-timeout', message: 'Join timed out.' });
        socket.close();
      }
    }, JOIN_TIMEOUT_MS);

    socket.on('message', (raw) => {
      try {
        this.handleRawMessage(record, raw.toString());
      } catch (error) {
        console.error('Signaling message failed', error);
        socket.close();
      }
    });
    socket.on('close', () => {
      clearTimeout(joinTimer);
      this.handleDisconnect(record);
    });
    socket.on('error', () => {
      clearTimeout(joinTimer);
      this.handleDisconnect(record);
    });
  }

  private handleRawMessage(client: ClientRecord, raw: string): void {
    const limit = client.role ? WS_MAX_PAYLOAD_JOINED_BYTES : WS_MAX_PAYLOAD_PREJOIN_BYTES;
    if (raw.length > limit) {
      client.socket.close();
      return;
    }
    const now = Date.now();
    if (now - client.messageWindowStart > 1000) {
      client.messageWindowStart = now;
      client.messageCount = 0;
    }
    client.messageCount += 1;
    if (client.messageCount > MAX_MESSAGES_PER_SECOND) {
      client.socket.close();
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      this.send(client.socket, { type: 'error', code: 'bad-json', message: 'Messages must be JSON.' });
      return;
    }
    const message = parseClientMessage(parsed);
    if (!message) {
      this.send(client.socket, { type: 'error', code: 'bad-message', message: 'Malformed signaling message.' });
      return;
    }
    try {
      this.handleMessage(client, message);
    } catch (error) {
      console.error('Signaling handler failed', error);
      client.socket.close();
    }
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
      case 'file-offer':
        this.handleFileOffer(client, message.file);
        break;
      case 'file-accept':
        this.relayTargeted(client, message.to, { type: 'file-accept', from: client.id, fileId: message.fileId, offset: message.offset });
        break;
      case 'file-decline':
        this.relayTargeted(client, message.to, { type: 'file-decline', from: client.id, fileId: message.fileId });
        break;
      case 'file-cancel':
        this.relayFileControl(client, message.to, { type: 'file-cancel', from: client.id, fileId: message.fileId });
        break;
      case 'file-resume':
        this.relayTargeted(client, message.to, { type: 'file-resume', from: client.id, fileId: message.fileId, offset: message.offset });
        break;
      case 'file-relay-chunk':
        this.handleRelayChunk(client, message);
        break;
      case 'file-relay-ack':
        this.relayTargeted(client, message.to, { type: 'file-relay-ack', from: client.id, fileId: message.fileId, index: message.index });
        break;
      case 'file-complete':
        if (isSha256Hex(message.sha256) && this.fileOwners.get(message.fileId) === client.id) {
          this.relayTargeted(client, message.to, { type: 'file-complete', from: client.id, fileId: message.fileId, sha256: message.sha256 });
        }
        break;
      case 'file-fail':
        this.relayFileControl(client, message.to, { type: 'file-fail', from: client.id, fileId: message.fileId, reason: message.reason });
        break;
      case 'media-state':
        this.handleMediaState(client, message);
        break;
      case 'media-map':
        this.handleMediaMap(client, message.screenStreamId);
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

    const attempts = (this.joinAttempts.get(client.ip) ?? []).filter((stamp) => Date.now() - stamp < 60_000);
    attempts.push(Date.now());
    this.joinAttempts.set(client.ip, attempts);
    if (attempts.length > MAX_JOINS_PER_MINUTE) {
      this.send(client.socket, { type: 'error', code: 'rate-limited', message: 'Too many join attempts.' });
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

    client.sessionId = message.sessionId ?? null;
    if (client.sessionId && this.kickedSessions.has(client.sessionId)) {
      this.send(client.socket, { type: 'denied', reason: 'You were removed from this meeting and cannot rejoin yet.' });
      client.socket.close();
      return;
    }

    if (this.locked) {
      this.send(client.socket, { type: 'denied', reason: 'This meeting is locked. New guests cannot join.' });
      client.socket.close();
      return;
    }

    if (this.pending.size >= MAX_PENDING_GUESTS) {
      this.send(client.socket, { type: 'denied', reason: 'The waiting room is full.' });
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
    client.requestedAt = Date.now();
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
    if (participant.sessionId) this.kickedSessions.add(participant.sessionId);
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
    }
    for (const other of this.clients.values()) {
      if (other.admitted && other.screenStreamId) {
        this.send(client.socket, {
          type: 'media-map',
          participantId: other.id,
          screenStreamId: other.screenStreamId,
        });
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

  private handleFileOffer(client: ClientRecord, file: ChatFileInfo): void {
    if (!client.admitted) return;
    const name = sanitizeFileName(file?.name ?? '');
    const size = Number(file?.size);
    const mime = typeof file?.mime === 'string' ? file.mime.slice(0, 120) : 'application/octet-stream';
    const requestedId = typeof file?.id === 'string' ? file.id : '';
    if (requestedId && this.fileOwners.has(requestedId)) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'That file ID is already in use.' });
      return;
    }
    const id = requestedId && requestedId.length >= 8 ? requestedId : randomUUID();
    const meta: ChatFileInfo = {
      id,
      name,
      size,
      mime: mime || 'application/octet-stream',
      chunkCount: chunkCountForSize(size, CHAT_FILE_CHUNK_BYTES),
    };
    if (!isValidChatFileSize(size) || !isValidChatFileInfo(meta)) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'That file cannot be shared.' });
      return;
    }
    const active = this.activeTransfers.get(client.id) ?? new Set<string>();
    if (active.size >= MAX_CONCURRENT_TRANSFERS_PER_GUEST) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'Too many files are already being shared.' });
      return;
    }
    active.add(id);
    this.activeTransfers.set(client.id, active);
    this.fileOwners.set(id, client.id);
    const ts = Date.now();
    const payload: ChatPayload = {
      id: meta.id,
      from: client.id,
      displayName: client.displayName,
      text: meta.name,
      ts,
      file: meta,
    };
    this.chatHistory.push(payload);
    if (this.chatHistory.length > 500) this.chatHistory.shift();
    this.broadcastAdmitted({ type: 'file-offer', from: client.id, displayName: client.displayName, file: meta, ts });
  }

  private handleRelayChunk(
    client: ClientRecord,
    message: Extract<ClientMessage, { type: 'file-relay-chunk' }>,
  ): void {
    if (!client.admitted) return;
    if (this.fileOwners.get(message.fileId) !== client.id) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'Only the original sender can send this file.' });
      return;
    }
    if (!isValidRelayChunk(message.index, message.data, Number.MAX_SAFE_INTEGER)) {
      this.send(client.socket, { type: 'error', code: 'bad-file', message: 'A file chunk was rejected.' });
      return;
    }
    this.relayTargeted(client, message.to, {
      type: 'file-relay-chunk',
      from: client.id,
      fileId: message.fileId,
      index: message.index,
      data: message.data,
    });
  }

  private relayTargeted(client: ClientRecord, to: string, message: ServerMessage): void {
    if (!client.admitted) return;
    const target = this.clients.get(to);
    if (!target || !target.admitted) return;
    this.send(target.socket, message);
  }

  private relayFileControl(client: ClientRecord, to: string | undefined, message: ServerMessage): void {
    if (to) {
      this.relayTargeted(client, to, message);
      return;
    }
    this.broadcastAdmitted(message, client.id);
  }

  private handleMediaMap(client: ClientRecord, screenStreamId: string | null): void {
    if (!client.admitted) return;
    client.screenStreamId = screenStreamId;
    this.broadcastAdmitted({ type: 'media-map', participantId: client.id, screenStreamId }, client.id);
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
    const ipCount = this.connectionsByIp.get(client.ip) ?? 1;
    if (ipCount <= 1) this.connectionsByIp.delete(client.ip);
    else this.connectionsByIp.set(client.ip, ipCount - 1);
    const owned = this.activeTransfers.get(client.id);
    if (owned) {
      for (const fileId of owned) this.fileOwners.delete(fileId);
      this.activeTransfers.delete(client.id);
    }
    client.screenStreamId = null;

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
