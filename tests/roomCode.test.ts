import { describe, expect, it } from 'vitest';
import { isValidRoomCode } from '../shared/invite';
import { generateRoomCode } from '../electron/server/roomCode';
import { SignalingServer } from '../electron/server/signalingServer';
import { generateSessionCertificate } from '../electron/certs/generateCert';

describe('room code validation', () => {
  it('generates valid room codes', () => {
    for (let i = 0; i < 20; i += 1) {
      expect(isValidRoomCode(generateRoomCode())).toBe(true);
    }
  });

  it('refuses to construct a server with an invalid room code', () => {
    const cert = generateSessionCertificate();
    expect(
      () =>
        new SignalingServer({
          port: 0,
          tls: { key: cert.key, cert: cert.cert },
          roomCode: 'nope',
          hostToken: 'token',
        }),
    ).toThrow(/room code/i);
  });
});
