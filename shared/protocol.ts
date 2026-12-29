export type Role = 'host' | 'guest';

export interface ParticipantInfo {
  id: string;
  displayName: string;
  role: Role;
  audioEnabled: boolean;
  videoEnabled: boolean;
  screenSharing: boolean;
}

export interface PendingGuest {
  id: string;
  displayName: string;
  ip: string;
  requestedAt: number;
}

export interface ChatFileInfo {
  id: string;
  name: string;
  size: number;
  mime: string;
  chunkCount: number;
}

export interface ChatPayload {
  id: string;
  from: string;
  displayName: string;
  text: string;
  ts: number;
  file?: ChatFileInfo;
}

export type SignalData =
  | { kind: 'offer'; sdp: string }
  | { kind: 'answer'; sdp: string }
  | { kind: 'ice'; candidate: RTCIceCandidateInitLike | null };

export interface RTCIceCandidateInitLike {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export type ClientMessage =
  | { type: 'join'; roomCode: string; displayName: string; hostToken?: string; sessionId?: string }
  | { type: 'lobby-allow'; guestId: string }
  | { type: 'lobby-deny'; guestId: string; reason?: string }
  | { type: 'kick'; participantId: string }
  | { type: 'lock-room'; locked: boolean }
  | { type: 'signal'; to: string; data: SignalData }
  | { type: 'chat'; text: string }
  | { type: 'file-offer'; file: ChatFileInfo }
  | { type: 'file-accept'; fileId: string; to: string; offset: number }
  | { type: 'file-decline'; fileId: string; to: string }
  | { type: 'file-cancel'; fileId: string; to?: string }
  | { type: 'file-resume'; fileId: string; to: string; offset: number }
  | { type: 'file-relay-chunk'; fileId: string; to: string; index: number; data: string }
  | { type: 'file-relay-ack'; fileId: string; to: string; index: number }
  | { type: 'file-complete'; fileId: string; to: string; sha256: string }
  | { type: 'file-fail'; fileId: string; to?: string; reason: string }
  | { type: 'media-state'; audioEnabled: boolean; videoEnabled: boolean; screenSharing: boolean }
  | { type: 'media-map'; screenStreamId: string | null }
  | { type: 'leave' };

export type ServerMessage =
  | { type: 'hello'; clientId: string }
  | { type: 'lobby-waiting'; roomCode: string; hostName: string }
  | { type: 'lobby-update'; pending: PendingGuest[]; locked: boolean }
  | { type: 'denied'; reason: string }
  | {
      type: 'admitted';
      self: ParticipantInfo;
      participants: ParticipantInfo[];
      locked: boolean;
      roomCode: string;
    }
  | { type: 'participant-joined'; participant: ParticipantInfo }
  | { type: 'participant-left'; participantId: string }
  | { type: 'kicked'; reason: string }
  | { type: 'room-lock'; locked: boolean }
  | { type: 'signal'; from: string; data: SignalData }
  | { type: 'chat'; message: ChatPayload }
  | { type: 'file-offer'; from: string; displayName: string; file: ChatFileInfo; ts: number }
  | { type: 'file-accept'; from: string; fileId: string; offset: number }
  | { type: 'file-decline'; from: string; fileId: string }
  | { type: 'file-cancel'; from: string; fileId: string }
  | { type: 'file-resume'; from: string; fileId: string; offset: number }
  | { type: 'file-relay-chunk'; from: string; fileId: string; index: number; data: string }
  | { type: 'file-relay-ack'; from: string; fileId: string; index: number }
  | { type: 'file-complete'; from: string; fileId: string; sha256: string }
  | { type: 'file-fail'; from: string; fileId: string; reason: string }
  | { type: 'media-state'; participantId: string; audioEnabled: boolean; videoEnabled: boolean; screenSharing: boolean }
  | { type: 'media-map'; participantId: string; screenStreamId: string | null }
  | { type: 'host-ended'; reason: string }
  | { type: 'error'; code: string; message: string };

export function isClientMessage(value: unknown): value is ClientMessage {
  if (!value || typeof value !== 'object') return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string';
}
