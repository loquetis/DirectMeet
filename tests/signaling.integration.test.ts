import { afterEach, describe, expect, it } from 'vitest';
import { connectClient, startTestMeeting, type TestClient, type TestMeeting } from './helpers';

describe('embedded TLS/WSS signaling server', () => {
  let meeting: TestMeeting | null = null;
  const clients: TestClient[] = [];

  afterEach(async () => {
    for (const client of clients) {
      client.close();
    }
    clients.length = 0;
    if (meeting) {
      await meeting.server.stop();
      meeting = null;
    }
  });

  async function boot() {
    meeting = await startTestMeeting();
    return meeting;
  }

  async function joinHost(current: TestMeeting) {
    const host = await connectClient(current);
    clients.push(host);
    host.send({
      type: 'join',
      roomCode: current.roomCode,
      displayName: 'Host User',
      hostToken: current.hostToken,
    });
    const admitted = await host.waitFor('admitted');
    return { host, admitted };
  }

  it('starts and stops the TLS signaling server', async () => {
    const current = await boot();
    expect(current.port).toBeGreaterThan(0);
    expect(current.server.isRunning).toBe(true);
    await current.server.stop();
    expect(current.server.isRunning).toBe(false);
    meeting = null;
  });

  it('rejects an invalid room code', async () => {
    const current = await boot();
    await joinHost(current);
    const guest = await connectClient(current);
    clients.push(guest);
    guest.send({ type: 'join', roomCode: 'ZZZZZZ', displayName: 'Guest' });
    const error = await guest.waitFor('error');
    expect(error.code).toBe('bad-room');
  });

  it('holds guests in the lobby until the host allows or denies them', async () => {
    const current = await boot();
    const { host } = await joinHost(current);

    const guest = await connectClient(current);
    clients.push(guest);
    guest.send({ type: 'join', roomCode: current.roomCode, displayName: 'Alex' });
    const waiting = await guest.waitFor('lobby-waiting');
    expect(waiting.roomCode).toBe(current.roomCode);

    const lobby = await host.waitFor('lobby-update', 4000, (message) => message.pending.length > 0);
    expect(lobby.pending).toHaveLength(1);
    expect(lobby.pending[0]?.displayName).toBe('Alex');
    expect(lobby.pending[0]?.ip).toBeTruthy();

    host.send({ type: 'lobby-allow', guestId: lobby.pending[0]!.id });
    const admitted = await guest.waitFor('admitted');
    expect(admitted.self.displayName).toBe('Alex');
    expect(admitted.participants.some((person) => person.role === 'host')).toBe(true);
    const joined = await host.waitFor('participant-joined');
    expect(joined.participant.displayName).toBe('Alex');

    const deniedGuest = await connectClient(current);
    clients.push(deniedGuest);
    deniedGuest.send({ type: 'join', roomCode: current.roomCode, displayName: 'Riley' });
    await deniedGuest.waitFor('lobby-waiting');
    const lobby2 = await host.waitFor('lobby-update', 4000, (message) =>
      message.pending.some((person) => person.displayName === 'Riley'),
    );
    const riley = lobby2.pending.find((person) => person.displayName === 'Riley');
    expect(riley).toBeTruthy();
    host.send({ type: 'lobby-deny', guestId: riley!.id });
    const denied = await deniedGuest.waitFor('denied');
    expect(denied.reason).toMatch(/denied/i);
  });

  it('kicks an admitted participant and locks the room', async () => {
    const current = await boot();
    const { host } = await joinHost(current);
    const guest = await connectClient(current);
    clients.push(guest);
    guest.send({ type: 'join', roomCode: current.roomCode, displayName: 'Sam' });
    await guest.waitFor('lobby-waiting');
    const lobby = await host.waitFor('lobby-update', 4000, (message) => message.pending.length > 0);
    host.send({ type: 'lobby-allow', guestId: lobby.pending[0]!.id });
    const admitted = await guest.waitFor('admitted');
    await host.waitFor('participant-joined');

    host.send({ type: 'kick', participantId: admitted.self.id });
    const kicked = await guest.waitFor('kicked');
    expect(kicked.reason).toMatch(/removed/i);
    const left = await host.waitFor('participant-left');
    expect(left.participantId).toBe(admitted.self.id);

    host.send({ type: 'lock-room', locked: true });
    const lock = await host.waitFor('room-lock');
    expect(lock.locked).toBe(true);

    const late = await connectClient(current);
    clients.push(late);
    late.send({ type: 'join', roomCode: current.roomCode, displayName: 'Late' });
    const denied = await late.waitFor('denied');
    expect(denied.reason).toMatch(/locked/i);
  });

  it('relays WebRTC SDP/ICE between admitted participants', async () => {
    const current = await boot();
    const { host, admitted } = await joinHost(current);
    const guest = await connectClient(current);
    clients.push(guest);
    guest.send({ type: 'join', roomCode: current.roomCode, displayName: 'Pat' });
    await guest.waitFor('lobby-waiting');
    const lobby = await host.waitFor('lobby-update', 4000, (message) => message.pending.length > 0);
    host.send({ type: 'lobby-allow', guestId: lobby.pending[0]!.id });
    const guestAdmitted = await guest.waitFor('admitted');
    await host.waitFor('participant-joined');

    host.send({
      type: 'signal',
      to: guestAdmitted.self.id,
      data: { kind: 'offer', sdp: 'v=0-offer' },
    });
    const offer = await guest.waitFor('signal');
    expect(offer.from).toBe(admitted.self.id);
    expect(offer.data).toEqual({ kind: 'offer', sdp: 'v=0-offer' });

    guest.send({
      type: 'signal',
      to: admitted.self.id,
      data: { kind: 'answer', sdp: 'v=0-answer' },
    });
    const answer = await host.waitFor('signal');
    expect(answer.data).toEqual({ kind: 'answer', sdp: 'v=0-answer' });

    guest.send({
      type: 'signal',
      to: admitted.self.id,
      data: { kind: 'ice', candidate: { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 } },
    });
    const ice = await host.waitFor('signal');
    expect(ice.data.kind).toBe('ice');
  });

  it('broadcasts chat to admitted participants only', async () => {
    const current = await boot();
    const { host } = await joinHost(current);
    const guest = await connectClient(current);
    clients.push(guest);
    guest.send({ type: 'join', roomCode: current.roomCode, displayName: 'Chat Guest' });
    await guest.waitFor('lobby-waiting');

    host.send({ type: 'chat', text: 'should not reach lobby' });
    const hostChat = await host.waitFor('chat');
    expect(hostChat.message.text).toBe('should not reach lobby');

    const lobby = await host.waitFor('lobby-update', 4000, (message) => message.pending.length > 0);
    host.send({ type: 'lobby-allow', guestId: lobby.pending[0]!.id });
    await guest.waitFor('admitted');
    const history = await guest.waitFor('chat');
    expect(history.message.text).toBe('should not reach lobby');

    guest.send({ type: 'chat', text: 'hello from guest' });
    const guestEcho = await guest.waitFor('chat');
    const hostHeard = await host.waitFor('chat');
    expect(guestEcho.message.text).toBe('hello from guest');
    expect(hostHeard.message.displayName).toBe('Chat Guest');
  });

  it('relays chunked chat files between admitted participants', async () => {
    const current = await boot();
    const { host } = await joinHost(current);
    const guest = await connectClient(current);
    clients.push(guest);
    guest.send({ type: 'join', roomCode: current.roomCode, displayName: 'File Guest' });
    await guest.waitFor('lobby-waiting');
    const lobby = await host.waitFor('lobby-update', 4000, (message) => message.pending.length > 0);
    host.send({ type: 'lobby-allow', guestId: lobby.pending[0]!.id });
    await guest.waitFor('admitted');
    await host.waitFor('participant-joined');

    const payload = Buffer.from('hello-directmeet-file');
    const file = {
      id: 'file-transfer-1',
      name: 'notes.txt',
      size: payload.length,
      mime: 'text/plain',
      chunkCount: 1,
    };
    guest.send({ type: 'file-start', file });
    const start = await host.waitFor('file-start');
    expect(start.file.name).toBe('notes.txt');
    expect(start.displayName).toBe('File Guest');

    guest.send({ type: 'file-chunk', fileId: file.id, index: 0, data: payload.toString('base64') });
    const chunk = await host.waitFor('file-chunk');
    expect(Buffer.from(chunk.data, 'base64').toString()).toBe('hello-directmeet-file');

    guest.send({ type: 'file-end', fileId: file.id });
    const end = await host.waitFor('file-end');
    expect(end.file.size).toBe(payload.length);

    guest.send({
      type: 'file-start',
      file: { id: 'too-big-file', name: 'huge.bin', size: 9 * 1024 * 1024, mime: 'application/octet-stream', chunkCount: 576 },
    });
    const error = await guest.waitFor('error');
    expect(error.code).toBe('bad-file');
  });

  it('rejects a TLS client that pins the wrong fingerprint', async () => {
    const current = await boot();
    await expect(connectClient(current, 'cd'.repeat(32))).rejects.toThrow(/fingerprint/i);
  });
});
