import { afterEach, describe, expect, it, vi } from 'vitest';
import { isScreenTransceiver, MeshManager } from '../src/webrtc/mesh';

class FakeTrack {
  enabled = true;
  readyState = 'live';
  onunmute: (() => void) | null = null;
  onended: (() => void) | null = null;
  constructor(
    readonly kind: 'audio' | 'video',
    readonly id: string,
  ) {}
  stop(): void {
    this.readyState = 'ended';
  }
}

class FakeMediaStream {
  private tracks: FakeTrack[] = [];
  addTrack(track: FakeTrack): void {
    if (!this.tracks.includes(track)) this.tracks.push(track);
  }
  removeTrack(track: FakeTrack): void {
    this.tracks = this.tracks.filter((item) => item !== track);
  }
  getTracks(): FakeTrack[] {
    return [...this.tracks];
  }
  getAudioTracks(): FakeTrack[] {
    return this.tracks.filter((track) => track.kind === 'audio');
  }
  getVideoTracks(): FakeTrack[] {
    return this.tracks.filter((track) => track.kind === 'video');
  }
}

class FakeTransceiver {
  mid: string | null = null;
  direction: RTCRtpTransceiverDirection = 'sendrecv';
  readonly sender: { track: FakeTrack | null; replaceTrack: (track: FakeTrack | null) => Promise<void> };
  readonly receiver: { track: FakeTrack };
  createdByAddTrack: boolean;

  constructor(kind: 'audio' | 'video', track: FakeTrack | null, createdByAddTrack: boolean) {
    this.createdByAddTrack = createdByAddTrack;
    this.sender = {
      track,
      replaceTrack: async (next) => {
        this.sender.track = next;
      },
    };
    this.receiver = { track: new FakeTrack(kind, `recv-${kind}-${Math.random()}`) };
  }
}

class FakePeerConnection {
  signalingState: RTCSignalingState = 'stable';
  connectionState: RTCPeerConnectionState = 'new';
  remoteDescription: RTCSessionDescriptionInit | null = null;
  localDescription: RTCSessionDescriptionInit | null = null;
  onicecandidate: ((event: { candidate: null }) => void) | null = null;
  ontrack: ((event: { track: FakeTrack; transceiver: FakeTransceiver }) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  transceivers: FakeTransceiver[] = [];
  addTrackCalls = 0;
  addTransceiverCalls = 0;

  addTrack(track: FakeTrack): { track: FakeTrack | null; replaceTrack: (next: FakeTrack | null) => Promise<void> } {
    this.addTrackCalls += 1;
    const transceiver = new FakeTransceiver(track.kind, track, true);
    this.transceivers.push(transceiver);
    return transceiver.sender;
  }

  addTransceiver(trackOrKind: FakeTrack | string): FakeTransceiver {
    this.addTransceiverCalls += 1;
    const kind = typeof trackOrKind === 'string' ? (trackOrKind as 'audio' | 'video') : trackOrKind.kind;
    const track = typeof trackOrKind === 'string' ? null : trackOrKind;
    const transceiver = new FakeTransceiver(kind, track, false);
    this.transceivers.push(transceiver);
    return transceiver;
  }

  getTransceivers(): FakeTransceiver[] {
    return this.transceivers;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'offer', sdp: 'v=0-offer' };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: 'answer', sdp: 'v=0-answer' };
  }

  async setLocalDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.localDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
    this.transceivers.forEach((transceiver, index) => {
      if (transceiver.mid == null) transceiver.mid = String(index);
    });
  }

  async setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDescription = description;
    this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
    if (description.type === 'offer') {
      const kinds: Array<'audio' | 'video' | 'video'> = ['audio', 'video', 'video'];
      kinds.forEach((kind, index) => {
        const reusable = this.transceivers.find(
          (transceiver) => transceiver.createdByAddTrack && transceiver.receiver.track.kind === kind && transceiver.mid == null,
        );
        const transceiver = reusable ?? new FakeTransceiver(kind, null, false);
        if (!reusable) {
          transceiver.direction = 'recvonly';
          this.transceivers.push(transceiver);
        }
        transceiver.mid = String(index);
        this.ontrack?.({ track: transceiver.receiver.track, transceiver });
      });
    }
  }

  async addIceCandidate(): Promise<void> {}
  close(): void {
    this.connectionState = 'closed';
  }
}

describe('mesh join negotiation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('classifies the second negotiated video transceiver as screen share', () => {
    const camera = { mid: '1' } as RTCRtpTransceiver;
    const screen = { mid: '2' } as RTCRtpTransceiver;
    expect(isScreenTransceiver(camera, screen, [camera, screen])).toBe(false);
    expect(isScreenTransceiver(screen, screen, [camera, screen])).toBe(true);
    expect(isScreenTransceiver(camera, null, [camera, screen])).toBe(false);
    expect(isScreenTransceiver(screen, null, [camera, screen])).toBe(true);
  });

  it('adds camera and microphone with addTrack so the first answer can send media', async () => {
    const pcs: FakePeerConnection[] = [];
    vi.stubGlobal(
      'RTCPeerConnection',
      class extends FakePeerConnection {
        constructor() {
          super();
          pcs.push(this);
        }
      },
    );
    vi.stubGlobal('MediaStream', FakeMediaStream);

    const signals: Array<{ to: string; kind: string }> = [];
    const remote: Array<{ camera: number; screen: number }> = [];
    const mesh = new MeshManager({
      sendSignal: (to, data) => signals.push({ to, kind: data.kind }),
      onRemoteMedia: (media) =>
        remote.push({
          camera: media.cameraStream.getTracks().length,
          screen: media.screenStream.getTracks().length,
        }),
      onPeerClosed: () => undefined,
    });

    mesh.setSelfId('guest');
    mesh.setLocalTracks(new FakeTrack('audio', 'a') as unknown as MediaStreamTrack, new FakeTrack('video', 'v') as unknown as MediaStreamTrack);
    await mesh.connectToParticipant(
      {
        id: 'host',
        displayName: 'Host',
        role: 'host',
        audioEnabled: true,
        videoEnabled: true,
        screenSharing: false,
      },
      false,
    );

    expect(pcs[0]?.addTrackCalls).toBe(2);
    expect(pcs[0]?.addTransceiverCalls).toBe(0);

    await mesh.handleSignal('host', { kind: 'offer', sdp: 'v=0-offer' });
    expect(signals).toEqual([{ to: 'host', kind: 'answer' }]);
    const negotiated = pcs[0]!.getTransceivers().filter((transceiver) => transceiver.mid != null);
    expect(negotiated).toHaveLength(3);
    expect(negotiated.every((transceiver) => transceiver.direction === 'sendrecv')).toBe(true);
    expect(negotiated[0]?.sender.track?.kind).toBe('audio');
    expect(negotiated[1]?.sender.track?.kind).toBe('video');
    expect(remote.at(-1)).toEqual({ camera: 2, screen: 1 });
  });
});
