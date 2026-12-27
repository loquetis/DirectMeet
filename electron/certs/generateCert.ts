import { createHash, X509Certificate } from 'node:crypto';
import selfsigned from 'selfsigned';
import { CERT_COMMON_NAME } from '../../shared/constants';
import { normalizeFingerprint } from '../../shared/fingerprint';

export interface SessionCertificate {
  key: string;
  cert: string;
  fingerprint: string;
  fingerprintFormatted: string;
  notAfter: string;
}

function pemToDer(pem: string): Buffer {
  const body = pem
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');
  return Buffer.from(body, 'base64');
}

export function fingerprintFromPem(certPem: string): string {
  const der = pemToDer(certPem);
  return createHash('sha256').update(der).digest('hex');
}

export function fingerprintFromDer(der: Buffer): string {
  return createHash('sha256').update(der).digest('hex');
}

export function generateSessionCertificate(options?: { days?: number; commonName?: string }): SessionCertificate {
  const days = options?.days ?? 2;
  const commonName = options?.commonName ?? CERT_COMMON_NAME;
  const attrs = [{ name: 'commonName', value: commonName }];
  const pems = selfsigned.generate(attrs, {
    days,
    keySize: 2048,
    algorithm: 'sha256',
    extensions: [
      {
        name: 'basicConstraints',
        cA: false,
      },
      {
        name: 'keyUsage',
        digitalSignature: true,
        keyEncipherment: true,
      },
      {
        name: 'extKeyUsage',
        serverAuth: true,
      },
      {
        name: 'subjectAltName',
        altNames: [
          { type: 2, value: 'localhost' },
          { type: 7, ip: '127.0.0.1' },
        ],
      },
    ],
  });

  const fingerprint = fingerprintFromPem(pems.cert);
  const parsed = new X509Certificate(pems.cert);
  const fromNode = normalizeFingerprint(parsed.fingerprint256);

  if (fromNode !== fingerprint) {
    throw new Error('Certificate fingerprint mismatch between PEM hash and X509Certificate');
  }

  return {
    key: pems.private,
    cert: pems.cert,
    fingerprint,
    fingerprintFormatted: parsed.fingerprint256,
    notAfter: parsed.validTo,
  };
}

export function verifyCertificateFingerprint(certPem: string, expectedFingerprint: string): boolean {
  const actual = fingerprintFromPem(certPem);
  return actual === normalizeFingerprint(expectedFingerprint);
}
