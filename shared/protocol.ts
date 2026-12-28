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
  | { type: 'join'; roomCode: string; displayName: string; hostToken?: string }
  | { type: 'lobby-allow'; guestId: string }
  | { type: 'lobby-deny'; guestId: string; reason?: string }
  | { type: 'kick'; participantId: string }
  | { type: 'lock-room'; locked: boolean }
  | { type: 'signal'; to: string; data: SignalData }
  | { type: 'chat'; text: string }
  | { type: 'file-start'; file: ChatFileInfo }
  | { type: 'file-chunk'; fileId: string; index: number; data: string }
  | { type: 'file-end'; fileId: string }
  | { type: 'media-state'; audioEnabled: boolean; videoEnabled: boolean; screenSharing: boolean }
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
  | { type: 'file-start'; from: string; displayName: string; file: ChatFileInfo }
  | { type: 'file-chunk'; from: string; fileId: string; index: number; data: string }
  | { type: 'file-end'; from: string; displayName: string; file: ChatFileInfo; ts: number }
  | { type: 'media-state'; participantId: string; audioEnabled: boolean; videoEnabled: boolean; screenSharing: boolean }
  | { type: 'host-ended'; reason: string }
  | { type: 'error'; code: string; message: string };

export function isClientMessage(value: unknown): value is ClientMessage {
  if (!value || typeof value !== 'object') return false;
  const type = (value as { type?: unknown }).type;
  return typeof type === 'string';
}
