import { WebSocket } from 'ws';
import type { ClientMessage, ServerMessage } from '../shared/protocol';
import { generateSessionCertificate } from '../electron/certs/generateCert';
import { connectPinnedWebSocket } from '../electron/network/tlsClient';
import { generateHostToken, generateRoomCode } from '../electron/server/roomCode';
import { SignalingServer } from '../electron/server/signalingServer';

export interface TestMeeting {
  server: SignalingServer;
  port: number;
  roomCode: string;
  hostToken: string;
  fingerprint: string;
  cert: string;
  key: string;
}

export async function startTestMeeting(): Promise<TestMeeting> {
  const certificate = generateSessionCertificate();
  const roomCode = generateRoomCode();
  const hostToken = generateHostToken();
  const server = new SignalingServer({
    port: 0,
    host: '127.0.0.1',
    tls: { key: certificate.key, cert: certificate.cert },
    roomCode,
    hostToken,
  });
  const port = await server.start();
  return {
    server,
    port,
    roomCode,
    hostToken,
    fingerprint: certificate.fingerprint,
    cert: certificate.cert,
    key: certificate.key,
  };
}

export class TestClient {
  readonly inbox: ServerMessage[] = [];
  private waiters: Array<(message: ServerMessage) => void> = [];

  constructor(readonly socket: WebSocket) {
    socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as ServerMessage;
      const waiter = this.waiters.shift();
      if (waiter) waiter(message);
      else this.inbox.push(message);
    });
  }

  send(message: ClientMessage): void {
    this.socket.send(JSON.stringify(message));
  }

  async next(timeoutMs = 4000): Promise<ServerMessage> {
    if (this.inbox.length > 0) {
      return this.inbox.shift()!;
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for signaling message')), timeoutMs);
      this.waiters.push((message) => {
        clearTimeout(timer);
        resolve(message);
      });
    });
  }

  async waitFor<T extends ServerMessage['type']>(
    type: T,
    timeoutMs = 4000,
    predicate?: (message: Extract<ServerMessage, { type: T }>) => boolean,
  ): Promise<Extract<ServerMessage, { type: T }>> {
    const started = Date.now();
    const deferred: ServerMessage[] = [];
    try {
      while (Date.now() - started < timeoutMs) {
        const message = await this.next(Math.max(50, timeoutMs - (Date.now() - started)));
        if (message.type === type) {
          const typed = message as Extract<ServerMessage, { type: T }>;
          if (!predicate || predicate(typed)) {
            return typed;
          }
        }
        deferred.push(message);
      }
      throw new Error(`Did not receive ${type}`);
    } finally {
      this.inbox.unshift(...deferred);
    }
  }

  close(): void {
    this.socket.close();
  }
}

export async function connectClient(meeting: TestMeeting, fingerprint = meeting.fingerprint): Promise<TestClient> {
  const socket = await connectPinnedWebSocket({
    host: '127.0.0.1',
    port: meeting.port,
    fingerprint,
  });
  const client = new TestClient(socket);
  await client.waitFor('hello');
  return client;
}
