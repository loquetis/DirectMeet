import { describe, expect, it } from 'vitest';
import { buildInviteUri, parseInviteUri, tryParseInviteUri } from '../shared/invite';

const fingerprint = 'a'.repeat(64);

describe('invite URI generation and parsing', () => {
  it('builds a public IP invite with port, room code, and fingerprint', () => {
    const uri = buildInviteUri({
      host: '203.0.113.10',
      port: 47821,
      roomCode: 'AB2CD3',
      fingerprint,
    });
    expect(uri).toBe(`directmeet://203.0.113.10:47821/AB2CD3?fp=${fingerprint}`);
  });

  it('builds a LAN invite and round-trips it', () => {
    const uri = buildInviteUri({
      host: '192.168.1.24',
      port: 47821,
      roomCode: 'ZX9K2M',
      fingerprint: fingerprint.toUpperCase(),
    });
    const parsed = parseInviteUri(uri);
    expect(parsed.host).toBe('192.168.1.24');
    expect(parsed.port).toBe(47821);
    expect(parsed.roomCode).toBe('ZX9K2M');
    expect(parsed.fingerprint).toBe(fingerprint);
  });

  it('parses invites without a scheme when host:port/code is provided', () => {
    const parsed = parseInviteUri(`198.51.100.8:5000/HJKMNP?fp=${fingerprint}`);
    expect(parsed.host).toBe('198.51.100.8');
    expect(parsed.port).toBe(5000);
    expect(parsed.roomCode).toBe('HJKMNP');
  });

  it('normalizes room codes and colon-separated fingerprints', () => {
    const colon = fingerprint.match(/.{2}/g)!.join(':');
    const parsed = parseInviteUri(`directmeet://10.0.0.5:47821/ab2cd3?fp=${colon}`);
    expect(parsed.roomCode).toBe('AB2CD3');
    expect(parsed.fingerprint).toBe(fingerprint);
  });

  it('rejects invites missing a fingerprint or room code', () => {
    expect(() => parseInviteUri('directmeet://203.0.113.10:47821/AB2CD3')).toThrow(/fingerprint/i);
    expect(() => parseInviteUri(`directmeet://203.0.113.10:47821/?fp=${fingerprint}`)).toThrow(/room code/i);
    expect(tryParseInviteUri('not-an-invite')).toBeNull();
  });

  it('rejects invalid hosts and ports when building', () => {
    expect(() =>
      buildInviteUri({ host: '', port: 47821, roomCode: 'AB2CD3', fingerprint }),
    ).toThrow(/host/i);
    expect(() =>
      buildInviteUri({ host: '203.0.113.10', port: 70000, roomCode: 'AB2CD3', fingerprint }),
    ).toThrow(/port/i);
  });
});
