import { FILE_CHANNEL_LABEL } from '../../shared/fileTransfer';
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
  onFileChannel?: (participantId: string, channel: RTCDataChannel) => void;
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
  screenTransceiver: RTCRtpTransceiver | null;
  fileChannel: RTCDataChannel | null;
}

const DEFAULT_ICE_SERVERS: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }, { urls: 'stun:stun1.l.google.com:19302' }];

export function negotiatedTransceivers(pc: RTCPeerConnection): RTCRtpTransceiver[] {
  return pc.getTransceivers().filter((transceiver) => transceiver.mid != null && transceiver.direction !== 'stopped');
}

export function videoTransceiversOf(pc: RTCPeerConnection): RTCRtpTransceiver[] {
  return negotiatedTransceivers(pc).filter((transceiver) => transceiver.receiver.track?.kind === 'video');
}

export function isScreenTransceiver(
  transceiver: RTCRtpTransceiver,
  screenTransceiver: RTCRtpTransceiver | null,
  videoTransceivers: RTCRtpTransceiver[],
): boolean {
  if (screenTransceiver) {
    if (transceiver === screenTransceiver) return true;
    if (screenTransceiver.mid != null && transceiver.mid === screenTransceiver.mid) return true;
  }
  // DirectMeet always negotiates camera video first and screen video second.
  if (videoTransceivers.length >= 2) {
    return transceiver === videoTransceivers[videoTransceivers.length - 1];
  }
  return false;
}

export class MeshManager {
  private peers = new Map<string, PeerEntry>();
  private localAudio: MediaStreamTrack | null = null;
  private localVideo: MediaStreamTrack | null = null;
  private localScreen: MediaStreamTrack | null = null;
  private localScreenStream: MediaStream | null = null;
  private remoteScreenStreamIds = new Map<string, string>();
  private iceServers: RTCIceServer[] = DEFAULT_ICE_SERVERS;
  private selfId = '';

  setIceServers(servers: RTCIceServer[]): void {
    this.iceServers = servers.length > 0 ? servers : DEFAULT_ICE_SERVERS;
  }

  setRemoteScreenStreamId(participantId: string, streamId: string | null): void {
    if (streamId) this.remoteScreenStreamIds.set(participantId, streamId);
    else this.remoteScreenStreamIds.delete(participantId);
    const peer = this.peers.get(participantId);
    if (peer) this.routeExistingTracks(peer);
  }

  getLocalScreenStreamId(): string | null {
    return this.localScreenStream?.id ?? null;
  }

  constructor(private readonly callbacks: MeshCallbacks) {}

  setSelfId(id: string): void {
    this.selfId = id;
  }

  setLocalTracks(audio: MediaStreamTrack | null, video: MediaStreamTrack | null): void {
    this.localAudio = audio;
    this.localVideo = video;
    for (const [id, peer] of this.peers) {
      void this.applyLocalCameraTracks(id, peer);
    }
  }

  async setScreenTrack(track: MediaStreamTrack | null): Promise<void> {
    this.localScreen = track;
    this.localScreenStream = track ? new MediaStream([track]) : null;
    for (const [id, peer] of this.peers) {
      if (peer.screenSender) {
        await peer.screenSender.replaceTrack(track);
      } else if (track && this.localScreenStream) {
        peer.screenSender = peer.pc.addTrack(track, this.localScreenStream);
        peer.screenTransceiver =
          peer.pc.getTransceivers().find((transceiver) => transceiver.sender === peer.screenSender) ?? null;
      }
      await this.negotiate(id);
    }
  }

  async connectToParticipant(participant: ParticipantInfo, initiate: boolean): Promise<void> {
    if (participant.id === this.selfId) return;
    const peer = this.ensurePeer(participant.id);
    if (initiate) {
      this.prepareOfferMedia(peer);
      this.ensureFileChannel(participant.id, peer);
      await this.negotiate(participant.id);
    }
  }

  getFileChannel(participantId: string): RTCDataChannel | null {
    const channel = this.peers.get(participantId)?.fileChannel ?? null;
    return channel && channel.readyState === 'open' ? channel : null;
  }

  async waitForFileChannel(participantId: string, timeoutMs = 2500): Promise<RTCDataChannel | null> {
    const existing = this.getFileChannel(participantId);
    if (existing) return existing;
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      const channel = this.getFileChannel(participantId);
      if (channel) return channel;
    }
    return this.getFileChannel(participantId);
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
      if (offerCollision && peer.polite) {
        try {
          await pc.setLocalDescription({ type: 'rollback' });
        } catch {
          // Rollback is best-effort; setRemoteDescription will surface a hard failure.
        }
      }
      await pc.setRemoteDescription(description);
      this.syncNegotiatedSenders(peer);
      await this.attachLocalMediaToNegotiatedTransceivers(peer);
      this.routeExistingTracks(peer);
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

    const pc = new RTCPeerConnection({ iceServers: this.iceServers });
    const cameraStream = new MediaStream();
    const screenStream = new MediaStream();
    const polite = this.selfId > participantId;

    const entry: PeerEntry = {
      pc,
      makingOffer: false,
      ignoreOffer: false,
      polite,
      pendingIce: [],
      cameraStream,
      screenStream,
      audioSender: null,
      videoSender: null,
      screenSender: null,
      screenTransceiver: null,
      fileChannel: null,
    };

    pc.ondatachannel = (event) => {
      if (event.channel.label === FILE_CHANNEL_LABEL) {
        this.bindFileChannel(participantId, entry, event.channel);
      }
    };

    // addTrack() transceivers are reused when answering a remote offer.
    // addTransceiver() transceivers are not, which left the first join one-way
    // until a later screenshare renegotiation.
    if (this.localAudio) {
      entry.audioSender = pc.addTrack(this.localAudio);
    }
    if (this.localVideo) {
      entry.videoSender = pc.addTrack(this.localVideo);
    }
    if (this.localScreen) {
      entry.screenSender = pc.addTrack(this.localScreen);
      entry.screenTransceiver =
        pc.getTransceivers().find((transceiver) => transceiver.sender === entry.screenSender) ?? null;
    }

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
      this.routeTrack(entry, event.track, event.transceiver, event.streams);
      event.track.onunmute = () => {
        this.callbacks.onRemoteMedia({
          participantId,
          cameraStream: entry.cameraStream,
          screenStream: entry.screenStream,
        });
      };
      event.track.onended = () => {
        entry.cameraStream.removeTrack(event.track);
        entry.screenStream.removeTrack(event.track);
        this.callbacks.onRemoteMedia({
          participantId,
          cameraStream: entry.cameraStream,
          screenStream: entry.screenStream,
        });
      };
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.closePeer(participantId);
      }
    };

    this.peers.set(participantId, entry);
    return entry;
  }

  private ensureFileChannel(participantId: string, peer: PeerEntry): void {
    if (peer.fileChannel && peer.fileChannel.readyState !== 'closed') return;
    const channel = peer.pc.createDataChannel(FILE_CHANNEL_LABEL, { ordered: true });
    this.bindFileChannel(participantId, peer, channel);
  }

  private bindFileChannel(participantId: string, peer: PeerEntry, channel: RTCDataChannel): void {
    channel.binaryType = 'arraybuffer';
    peer.fileChannel = channel;
    const notify = () => this.callbacks.onFileChannel?.(participantId, channel);
    if (channel.readyState === 'open') notify();
    else channel.addEventListener('open', notify);
  }

  private prepareOfferMedia(peer: PeerEntry): void {
    const { pc } = peer;
    if (!peer.audioSender) {
      const transceiver = pc.addTransceiver('audio', { direction: 'recvonly' });
      peer.audioSender = transceiver.sender;
    }
    if (!peer.videoSender) {
      const transceiver = pc.addTransceiver('video', { direction: 'recvonly' });
      peer.videoSender = transceiver.sender;
    }
    if (!peer.screenSender) {
      const transceiver = pc.addTransceiver(this.localScreen ?? 'video', { direction: 'sendrecv' });
      peer.screenTransceiver = transceiver;
      peer.screenSender = transceiver.sender;
    }
  }

  private syncNegotiatedSenders(peer: PeerEntry): void {
    const negotiated = negotiatedTransceivers(peer.pc);
    const audio = negotiated.find((transceiver) => transceiver.receiver.track?.kind === 'audio');
    const videos = negotiated.filter((transceiver) => transceiver.receiver.track?.kind === 'video');
    if (audio) peer.audioSender = audio.sender;
    if (videos[0]) peer.videoSender = videos[0].sender;
    if (videos.length >= 2) {
      peer.screenTransceiver = videos[videos.length - 1] ?? null;
      peer.screenSender = peer.screenTransceiver?.sender ?? null;
    } else if (videos.length === 1 && this.localScreen && !this.localVideo) {
      peer.screenTransceiver = videos[0] ?? null;
      peer.screenSender = peer.screenTransceiver?.sender ?? null;
    }
  }

  private async attachLocalMediaToNegotiatedTransceivers(peer: PeerEntry): Promise<void> {
    const negotiated = negotiatedTransceivers(peer.pc);
    const audio = negotiated.find((transceiver) => transceiver.receiver.track?.kind === 'audio');
    const videos = negotiated.filter((transceiver) => transceiver.receiver.track?.kind === 'video');
    const camera = videos[0];
    const screen = videos.length >= 2 ? videos[videos.length - 1] : peer.screenTransceiver;

    if (audio) {
      if (this.localAudio) {
        await audio.sender.replaceTrack(this.localAudio);
        audio.direction = 'sendrecv';
      } else if (audio.direction === 'recvonly') {
        audio.direction = 'recvonly';
      }
      peer.audioSender = audio.sender;
    }

    if (camera) {
      if (this.localVideo) {
        await camera.sender.replaceTrack(this.localVideo);
        camera.direction = 'sendrecv';
      }
      peer.videoSender = camera.sender;
    }

    if (screen) {
      screen.direction = 'sendrecv';
      if (this.localScreen) {
        await screen.sender.replaceTrack(this.localScreen);
      }
      peer.screenTransceiver = screen;
      peer.screenSender = screen.sender;
    }
  }

  private async applyLocalCameraTracks(participantId: string, peer: PeerEntry): Promise<void> {
    let needsNegotiation = false;
    if (peer.audioSender) {
      await peer.audioSender.replaceTrack(this.localAudio);
    } else if (this.localAudio) {
      peer.audioSender = peer.pc.addTrack(this.localAudio);
      needsNegotiation = peer.pc.signalingState !== 'stable' || Boolean(peer.pc.remoteDescription);
    }

    if (peer.videoSender) {
      await peer.videoSender.replaceTrack(this.localVideo);
    } else if (this.localVideo) {
      peer.videoSender = peer.pc.addTrack(this.localVideo);
      needsNegotiation = peer.pc.signalingState !== 'stable' || Boolean(peer.pc.remoteDescription);
    }

    if (needsNegotiation && peer.pc.signalingState === 'stable') {
      await this.negotiate(participantId);
    }
  }

  private routeExistingTracks(peer: PeerEntry): void {
    for (const transceiver of negotiatedTransceivers(peer.pc)) {
      const track = transceiver.receiver.track;
      if (track) this.routeTrack(peer, track, transceiver, []);
    }
  }

  private routeTrack(
    peer: PeerEntry,
    track: MediaStreamTrack,
    transceiver: RTCRtpTransceiver,
    streams: readonly MediaStream[],
  ): void {
    const participantId = [...this.peers.entries()].find(([, entry]) => entry === peer)?.[0];
    const announced = participantId ? this.remoteScreenStreamIds.get(participantId) : undefined;
    const screenByStream = Boolean(announced && streams.some((stream) => stream.id === announced));
    if (screenByStream) peer.screenTransceiver = transceiver;
    const screen =
      track.kind === 'video' &&
      (screenByStream ||
        transceiver === peer.screenTransceiver ||
        (!announced && isScreenTransceiver(transceiver, peer.screenTransceiver, videoTransceiversOf(peer.pc))));
    const target = track.kind === 'video' && screen ? peer.screenStream : peer.cameraStream;
    const other = target === peer.screenStream ? peer.cameraStream : peer.screenStream;
    if (other.getTracks().includes(track)) {
      other.removeTrack(track);
    }
    if (!target.getTracks().includes(track)) {
      target.addTrack(track);
    }
    if (!participantId) return;
    this.callbacks.onRemoteMedia({
      participantId,
      cameraStream: peer.cameraStream,
      screenStream: peer.screenStream,
    });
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
