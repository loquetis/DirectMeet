import { afterEach, describe, expect, it, vi } from 'vitest';
import { HostSession } from '../electron/session/hostSession';
import { buildIceServers, iceServersIncludePublicStun } from '../shared/iceServers';

describe('public server setting', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('uses no STUN servers when the setting is off', () => {
    const servers = buildIceServers(false);
    expect(servers).toEqual([]);
    expect(iceServersIncludePublicStun(servers)).toBe(false);
  });

  it('matches 1.0.2 STUN servers when the setting is on', () => {
    expect(buildIceServers(true)).toEqual([
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
    ]);
    expect(buildIceServers(true, { url: 'turn:turn.example:3478', username: 'u', credential: 'p' })).toEqual([
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'turn:turn.example:3478', username: 'u', credential: 'p' },
    ]);
  });

  it('does not look up a public IP when the setting is off', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const session = new HostSession();
    const started = await session.start('Host User', 0, false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(started.network.publicIp).toBeNull();
    expect(started.network.publicInvite).toBeNull();
    expect(started.network.lanInvites.length).toBeGreaterThan(0);
    await session.stop();
  });

  it('looks up the public IP and fills the invite when the setting is on', async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ip: '203.0.113.44' }),
    }));
    vi.stubGlobal('fetch', fetchSpy);
    const session = new HostSession();
    const started = await session.start('Host User', 0, true);
    const deadline = Date.now() + 2000;
    while (!session.network?.publicInvite && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(fetchSpy).toHaveBeenCalled();
    expect(session.network?.publicIp).toBe('203.0.113.44');
    expect(session.network?.publicInvite).toContain('203.0.113.44');
    expect(started.network.port).toBeGreaterThan(0);
    await session.stop();
  });

  it('fills the public invite after the setting is turned on during a host session', async () => {
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ip: '203.0.113.77' }),
    }));
    vi.stubGlobal('fetch', fetchSpy);
    const session = new HostSession();
    await session.start('Host User', 0, false);
    expect(fetchSpy).not.toHaveBeenCalled();
    await session.lookupPublicIp();
    expect(fetchSpy).toHaveBeenCalled();
    expect(session.network?.publicInvite).toContain('203.0.113.77');
    await session.stop();
  });
});
