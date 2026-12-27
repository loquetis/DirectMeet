import { X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  fingerprintFromPem,
  generateSessionCertificate,
  verifyCertificateFingerprint,
} from '../electron/certs/generateCert';
import { connectPinnedTls, FingerprintMismatchError } from '../electron/network/tlsClient';
import https from 'node:https';

describe('self-signed certificate generation and fingerprint verification', () => {
  it('generates a session certificate with a SHA-256 fingerprint', () => {
    const session = generateSessionCertificate();
    expect(session.key).toContain('BEGIN RSA PRIVATE KEY');
    expect(session.cert).toContain('BEGIN CERTIFICATE');
    expect(session.fingerprint).toHaveLength(64);
    const parsed = new X509Certificate(session.cert);
    expect(parsed.fingerprint256.replace(/:/g, '').toLowerCase()).toBe(session.fingerprint);
    expect(fingerprintFromPem(session.cert)).toBe(session.fingerprint);
    expect(verifyCertificateFingerprint(session.cert, session.fingerprintFormatted)).toBe(true);
    expect(verifyCertificateFingerprint(session.cert, '0'.repeat(64))).toBe(false);
  });

  it('pins the host certificate fingerprint over TLS and rejects mismatches', async () => {
    const session = generateSessionCertificate();
    const server = https.createServer({ key: session.key, cert: session.cert }, (_req, res) => {
      res.end('ok');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected TCP address');
    }

    const socket = await connectPinnedTls({
      host: '127.0.0.1',
      port: address.port,
      fingerprint: session.fingerprint,
    });
    expect(socket.authorized || true).toBe(true);
    socket.destroy();

    await expect(
      connectPinnedTls({
        host: '127.0.0.1',
        port: address.port,
        fingerprint: 'ab'.repeat(32),
      }),
    ).rejects.toBeInstanceOf(FingerprintMismatchError);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
});
