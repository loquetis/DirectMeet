import { MAX_CHAT_FILE_NAME_LENGTH, MAX_CHAT_LENGTH, MAX_DISPLAY_NAME_LENGTH } from './constants';
import type { ClientMessage, SignalData } from './protocol';
import { isValidChatFileInfo } from './validation';

const ID_RE = /^[A-Za-z0-9._:-]{1,80}$/;
const SHA_RE = /^[a-f0-9]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isString(value: unknown, max: number, min = 0): value is string {
  return typeof value === 'string' && value.length >= min && value.length <= max;
}

function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function isSafeInt(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

function parseSignal(value: unknown): SignalData | null {
  if (!isRecord(value) || typeof value.kind !== 'string') return null;
  if (value.kind === 'offer' || value.kind === 'answer') {
    if (!isString(value.sdp, 200_000, 1)) return null;
    return { kind: value.kind, sdp: value.sdp };
  }
  if (value.kind !== 'ice') return null;
  if (value.candidate === null) return { kind: 'ice', candidate: null };
  if (!isRecord(value.candidate)) return null;
  const candidate = value.candidate;
  if (candidate.candidate !== undefined && !isString(candidate.candidate, 2048)) return null;
  if (candidate.sdpMid !== undefined && candidate.sdpMid !== null && !isString(candidate.sdpMid, 64)) return null;
  if (
    candidate.sdpMLineIndex !== undefined &&
    candidate.sdpMLineIndex !== null &&
    !isSafeInt(candidate.sdpMLineIndex, 0, 64)
  ) {
    return null;
  }
  if (
    candidate.usernameFragment !== undefined &&
    candidate.usernameFragment !== null &&
    !isString(candidate.usernameFragment, 256)
  ) {
    return null;
  }
  return {
    kind: 'ice',
    candidate: {
      candidate: typeof candidate.candidate === 'string' ? candidate.candidate : undefined,
      sdpMid: candidate.sdpMid === undefined ? undefined : (candidate.sdpMid as string | null),
      sdpMLineIndex: candidate.sdpMLineIndex === undefined ? undefined : (candidate.sdpMLineIndex as number | null),
      usernameFragment:
        candidate.usernameFragment === undefined ? undefined : (candidate.usernameFragment as string | null),
    },
  };
}

export function parseClientMessage(value: unknown): ClientMessage | null {
  if (!isRecord(value) || typeof value.type !== 'string') return null;
  switch (value.type) {
    case 'join':
      if (!isString(value.roomCode, 16, 1) || !isString(value.displayName, MAX_DISPLAY_NAME_LENGTH, 1)) return null;
      if (value.hostToken !== undefined && !isString(value.hostToken, 128, 1)) return null;
      if (value.sessionId !== undefined && !isString(value.sessionId, 80, 8)) return null;
      return {
        type: 'join',
        roomCode: value.roomCode,
        displayName: value.displayName,
        hostToken: typeof value.hostToken === 'string' ? value.hostToken : undefined,
        sessionId: typeof value.sessionId === 'string' ? value.sessionId : undefined,
      };
    case 'lobby-allow':
      return isId(value.guestId) ? { type: 'lobby-allow', guestId: value.guestId } : null;
    case 'lobby-deny':
      if (!isId(value.guestId)) return null;
      if (value.reason !== undefined && !isString(value.reason, 200)) return null;
      return { type: 'lobby-deny', guestId: value.guestId, reason: typeof value.reason === 'string' ? value.reason : undefined };
    case 'kick':
      return isId(value.participantId) ? { type: 'kick', participantId: value.participantId } : null;
    case 'lock-room':
      return isBoolean(value.locked) ? { type: 'lock-room', locked: value.locked } : null;
    case 'signal': {
      if (!isId(value.to)) return null;
      const data = parseSignal(value.data);
      return data ? { type: 'signal', to: value.to, data } : null;
    }
    case 'chat':
      return isString(value.text, MAX_CHAT_LENGTH, 1) ? { type: 'chat', text: value.text } : null;
    case 'file-offer': {
      if (!isRecord(value.file)) return null;
      const file = value.file;
      if (
        !isString(file.name, MAX_CHAT_FILE_NAME_LENGTH, 1) ||
        !isSafeInt(file.size, 1, Number.MAX_SAFE_INTEGER) ||
        !isString(file.mime, 120) ||
        !isSafeInt(file.chunkCount, 1, Number.MAX_SAFE_INTEGER)
      ) {
        return null;
      }
      const info = {
        id: typeof file.id === 'string' ? file.id : 'pending1',
        name: file.name,
        size: file.size,
        mime: file.mime || 'application/octet-stream',
        chunkCount: file.chunkCount,
      };
      return isValidChatFileInfo({ ...info, id: 'pending1' }) ? { type: 'file-offer', file: info } : null;
    }
    case 'file-accept':
    case 'file-resume':
      if (!isId(value.fileId) || !isId(value.to) || !isSafeInt(value.offset, 0, Number.MAX_SAFE_INTEGER)) return null;
      return { type: value.type, fileId: value.fileId, to: value.to, offset: value.offset };
    case 'file-decline':
      return isId(value.fileId) && isId(value.to) ? { type: 'file-decline', fileId: value.fileId, to: value.to } : null;
    case 'file-cancel':
      if (!isId(value.fileId)) return null;
      if (value.to !== undefined && !isId(value.to)) return null;
      return { type: 'file-cancel', fileId: value.fileId, to: typeof value.to === 'string' ? value.to : undefined };
    case 'file-relay-chunk':
      if (!isId(value.fileId) || !isId(value.to) || !isSafeInt(value.index, 0, Number.MAX_SAFE_INTEGER)) return null;
      if (!isString(value.data, 120_000, 1)) return null;
      return { type: 'file-relay-chunk', fileId: value.fileId, to: value.to, index: value.index, data: value.data };
    case 'file-relay-ack':
      if (!isId(value.fileId) || !isId(value.to) || !isSafeInt(value.index, 0, Number.MAX_SAFE_INTEGER)) return null;
      return { type: 'file-relay-ack', fileId: value.fileId, to: value.to, index: value.index };
    case 'file-complete':
      if (!isId(value.fileId) || !isId(value.to) || typeof value.sha256 !== 'string' || !SHA_RE.test(value.sha256)) return null;
      return { type: 'file-complete', fileId: value.fileId, to: value.to, sha256: value.sha256 };
    case 'file-fail':
      if (!isId(value.fileId) || !isString(value.reason, 200, 1)) return null;
      if (value.to !== undefined && !isId(value.to)) return null;
      return { type: 'file-fail', fileId: value.fileId, to: typeof value.to === 'string' ? value.to : undefined, reason: value.reason };
    case 'media-state':
      if (!isBoolean(value.audioEnabled) || !isBoolean(value.videoEnabled) || !isBoolean(value.screenSharing)) return null;
      return {
        type: 'media-state',
        audioEnabled: value.audioEnabled,
        videoEnabled: value.videoEnabled,
        screenSharing: value.screenSharing,
      };
    case 'media-map':
      if (value.screenStreamId !== null && !isString(value.screenStreamId, 80, 1)) return null;
      return { type: 'media-map', screenStreamId: value.screenStreamId === null ? null : String(value.screenStreamId) };
    case 'leave':
      return { type: 'leave' };
    default:
      return null;
  }
}
