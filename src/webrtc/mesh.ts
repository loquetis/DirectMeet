import type { ParticipantInfo, SignalData } from '../../shared/protocol';

export interface RemotePeerMedia {
  participantId: string;
  cameraStream: MediaStream;
  screenStream: MediaStream;
}

export interface MeshCallbacks {
  sendSignal: (to: string, data: SignalData) => void;
  onRemoteMedia: (media: RemotePeerMedia) => void;
  onPeerClosed: (participantId: string) => void;
}

interface PeerEntry {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  polite: boolean;
  pendingIce: RTCIceCandidateInit[];
  cameraStream: MediaStream;
  screenStream: MediaStream;
  audioSender: RTCRtpSender | null;
  videoSender: RTCRtpSender | null;
  screenSender: RTCRtpSender | null;
}

const ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];

export class MeshManager {
  private peers = new Map<string, PeerEntry>();
  private localAudio: MediaStreamTrack | null = null;
  private localVideo: MediaStreamTrack | null = null;
  private localScreen: MediaStreamTrack | null = null;
  private selfId = '';

  constructor(private readonly callbacks: MeshCallbacks) {}

  setSelfId(id: string): void {
    this.selfId = id;
  }

  setLocalTracks(audio: MediaStreamTrack | null, video: MediaStreamTrack | null): void {
    this.localAudio = audio;
    this.localVideo = video;
    for (const peer of this.peers.values()) {
      void peer.audioSender?.replaceTrack(audio);
      void peer.videoSender?.replaceTrack(video);
    }
  }

  async setScreenTrack(track: MediaStreamTrack | null): Promise<void> {
    this.localScreen = track;
    for (const [id, peer] of this.peers) {
      await peer.screenSender?.replaceTrack(track);
      await this.negotiate(id);
    }
  }

  async connectToParticipant(participant: ParticipantInfo, initiate: boolean): Promise<void> {
    if (participant.id === this.selfId) return;
    const peer = this.ensurePeer(participant.id);
    if (initiate) {
      await this.negotiate(participant.id);
    }
    void peer;
  }

  async handleSignal(from: string, data: SignalData): Promise<void> {
    const peer = this.ensurePeer(from);
    const { pc } = peer;

    if (data.kind === 'offer' || data.kind === 'answer') {
      const description: RTCSessionDescriptionInit = { type: data.kind, sdp: data.sdp };
      const offerCollision = data.kind === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
      peer.ignoreOffer = !peer.polite && offerCollision;
      if (peer.ignoreOffer) {
        return;
      }
      await pc.setRemoteDescription(description);
      await this.flushIce(peer);
      if (data.kind === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this.callbacks.sendSignal(from, { kind: 'answer', sdp: pc.localDescription?.sdp ?? answer.sdp ?? '' });
      }
      return;
    }

    if (data.kind === 'ice') {
      if (!data.candidate) return;
      if (pc.remoteDescription) {
        try {
          await pc.addIceCandidate(data.candidate);
        } catch (error) {
          if (!peer.ignoreOffer) {
            console.warn('Failed to add ICE candidate', error);
          }
        }
      } else {
        peer.pendingIce.push(data.candidate);
      }
    }
  }

  closePeer(participantId: string): void {
    const peer = this.peers.get(participantId);
    if (!peer) return;
    peer.pc.close();
    this.peers.delete(participantId);
    this.callbacks.onPeerClosed(participantId);
  }

  closeAll(): void {
    for (const id of [...this.peers.keys()]) {
      this.closePeer(id);
    }
  }

  private ensurePeer(participantId: string): PeerEntry {
    const existing = this.peers.get(participantId);
    if (existing) return existing;

    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const cameraStream = new MediaStream();
    const screenStream = new MediaStream();
    const polite = this.selfId > participantId;

    const audioTransceiver = pc.addTransceiver(this.localAudio ?? 'audio', { direction: 'sendrecv' });
    const videoTransceiver = pc.addTransceiver(this.localVideo ?? 'video', { direction: 'sendrecv' });
    const screenTransceiver = pc.addTransceiver(this.localScreen ?? 'video', { direction: 'sendrecv' });

    const entry: PeerEntry = {
      pc,
      makingOffer: false,
      ignoreOffer: false,
      polite,
      pendingIce: [],
      cameraStream,
      screenStream,
      audioSender: audioTransceiver.sender,
      videoSender: videoTransceiver.sender,
      screenSender: screenTransceiver.sender,
    };

    pc.onicecandidate = (event) => {
      this.callbacks.sendSignal(participantId, {
        kind: 'ice',
        candidate: event.candidate
          ? {
              candidate: event.candidate.candidate,
              sdpMid: event.candidate.sdpMid,
              sdpMLineIndex: event.candidate.sdpMLineIndex,
              usernameFragment: event.candidate.usernameFragment,
            }
          : null,
      });
    };

    pc.ontrack = (event) => {
      const track = event.track;
      const isScreen = event.transceiver === screenTransceiver || event.transceiver.mid === screenTransceiver.mid;
      const target = isScreen ? screenStream : cameraStream;
      if (!target.getTracks().includes(track)) {
        target.addTrack(track);
      }
      track.onunmute = () => {
        this.callbacks.onRemoteMedia({ participantId, cameraStream, screenStream });
      };
      track.onended = () => {
        target.removeTrack(track);
        this.callbacks.onRemoteMedia({ participantId, cameraStream, screenStream });
      };
      this.callbacks.onRemoteMedia({ participantId, cameraStream, screenStream });
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closePeer(participantId);
      }
    };

    this.peers.set(participantId, entry);
    return entry;
  }

  private async negotiate(participantId: string): Promise<void> {
    const peer = this.peers.get(participantId);
    if (!peer) return;
    try {
      peer.makingOffer = true;
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      this.callbacks.sendSignal(participantId, {
        kind: 'offer',
        sdp: peer.pc.localDescription?.sdp ?? offer.sdp ?? '',
      });
    } finally {
      peer.makingOffer = false;
    }
  }

  private async flushIce(peer: PeerEntry): Promise<void> {
    const queued = peer.pendingIce.splice(0, peer.pendingIce.length);
    for (const candidate of queued) {
      try {
        await peer.pc.addIceCandidate(candidate);
      } catch (error) {
        console.warn('Failed to add queued ICE candidate', error);
      }
    }
  }
}
