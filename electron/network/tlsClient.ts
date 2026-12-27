import { createHash } from 'node:crypto';
import tls from 'node:tls';
import { WebSocket } from 'ws';
import { fingerprintsEqual, normalizeFingerprint } from '../../shared/fingerprint';

export interface PinnedConnectOptions {
  host: string;
  port: number;
  fingerprint: string;
  timeoutMs?: number;
}

export class FingerprintMismatchError extends Error {
  constructor(expected: string, actual: string) {
    super(`Host certificate fingerprint mismatch. Expected ${expected}, got ${actual}.`);
    this.name = 'FingerprintMismatchError';
  }
}

function peerFingerprint(socket: tls.TLSSocket): string {
  const cert = socket.getPeerCertificate(true);
  if (!cert || !cert.raw) {
    throw new Error('Host did not present a TLS certificate');
  }
  return createHash('sha256').update(cert.raw).digest('hex');
}

/**
 * Open a TLS socket and pin the peer certificate SHA-256 fingerprint.
 * Verification is scoped to this connection: the presented certificate must
 * match the invite fingerprint. Chromium/Electron global TLS settings are unused.
 */
export function connectPinnedTls(options: PinnedConnectOptions): Promise<tls.TLSSocket> {
  const expected = normalizeFingerprint(options.fingerprint);
  const timeoutMs = options.timeoutMs ?? 10000;

  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: options.host,
      port: options.port,
      servername: /^\d{1,3}(\.\d{1,3}){3}$/.test(options.host) || options.host.includes(':') ? undefined : options.host,
      // The invite carries a fingerprint rather than a CA-signed name. We still
      // authenticate the host by pinning SHA-256 of the presented certificate
      // before any application data is sent.
      rejectUnauthorized: false,
    });

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Timed out connecting to ${options.host}:${options.port}`));
    }, timeoutMs);

    const fail = (error: Error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };

    socket.once('error', (error) => fail(error));
    socket.once('secureConnect', () => {
      try {
        const actual = peerFingerprint(socket);
        if (!fingerprintsEqual(actual, expected)) {
          fail(new FingerprintMismatchError(expected, actual));
          return;
        }
        clearTimeout(timer);
        resolve(socket);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}

export async function connectPinnedWebSocket(options: PinnedConnectOptions): Promise<WebSocket> {
  const tlsSocket = await connectPinnedTls(options);
  const hostForUrl = options.host.includes(':') ? `[${options.host}]` : options.host;
  const ws = new WebSocket(`wss://${hostForUrl}:${options.port}`, {
    createConnection: () => tlsSocket,
    perMessageDeflate: false,
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('Timed out during WebSocket handshake'));
    }, options.timeoutMs ?? 10000);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  return ws;
}
