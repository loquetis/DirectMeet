import { afterEach, describe, expect, it } from 'vitest';
import { connectClient, startTestMeeting, type TestClient, type TestMeeting } from './helpers';

describe('signaling hardening', () => {
  let meeting: TestMeeting | null = null;
  const clients: TestClient[] = [];

  afterEach(async () => {
    for (const client of clients) client.close();
    clients.length = 0;
    if (meeting) {
      await meeting.server.stop();
      meeting = null;
    }
  });

  it('keeps the host up after malformed messages', async () => {
    meeting = await startTestMeeting();
    const host = await connectClient(meeting);
    clients.push(host);
    host.send({ type: 'join', roomCode: meeting.roomCode, displayName: 'Host', hostToken: meeting.hostToken });
    await host.waitFor('admitted');

    const attacker = await connectClient(meeting);
    clients.push(attacker);
    attacker.socket.send(JSON.stringify({ type: 'join', displayName: 123, roomCode: meeting.roomCode }));
    attacker.socket.send(JSON.stringify({ type: 'join', displayName: 'Bad', roomCode: 99 }));
    attacker.socket.send('not-json');
    attacker.socket.send(JSON.stringify({ type: 'chat', text: { nope: true } }));

    host.send({ type: 'chat', text: 'still here' });
    const chat = await host.waitFor('chat');
    expect(chat.message.text).toBe('still here');
    expect(meeting.server.isRunning).toBe(true);
  });

  it('rejects a reused file ID from another guest', async () => {
    meeting = await startTestMeeting();
    const host = await connectClient(meeting);
    clients.push(host);
    host.send({ type: 'join', roomCode: meeting.roomCode, displayName: 'Host', hostToken: meeting.hostToken });
    await host.waitFor('admitted');

    const first = await connectClient(meeting);
    const second = await connectClient(meeting);
    clients.push(first, second);
    first.send({ type: 'join', roomCode: meeting.roomCode, displayName: 'Ann' });
    second.send({ type: 'join', roomCode: meeting.roomCode, displayName: 'Bea' });
    await first.waitFor('lobby-waiting');
    await second.waitFor('lobby-waiting');
    const lobby = await host.waitFor('lobby-update', 4000, (message) => message.pending.length === 2);
    for (const guest of lobby.pending) host.send({ type: 'lobby-allow', guestId: guest.id });
    await first.waitFor('admitted');
    await second.waitFor('admitted');

    const file = {
      id: 'shared-file-id',
      name: 'notes.txt',
      size: 12,
      mime: 'text/plain',
      chunkCount: 1,
    };
    first.send({ type: 'file-offer', file });
    await host.waitFor('file-offer');
    second.send({ type: 'file-offer', file: { ...file, name: 'swap.txt' } });
    const error = await second.waitFor('error');
    expect(error.code).toBe('bad-file');
  });
});
