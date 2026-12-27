import { MAX_CHAT_LENGTH, MAX_DISPLAY_NAME_LENGTH } from './constants';
import { isValidRoomCode, normalizeRoomCode } from './invite';

export function sanitizeDisplayName(name: string): string {
  return name.replace(/\s+/g, ' ').trim().slice(0, MAX_DISPLAY_NAME_LENGTH);
}

export function isValidDisplayName(name: string): boolean {
  const sanitized = sanitizeDisplayName(name);
  return sanitized.length >= 1 && sanitized.length <= MAX_DISPLAY_NAME_LENGTH;
}

export function sanitizeChatText(text: string): string {
  return text.replace(/\u0000/g, '').trim().slice(0, MAX_CHAT_LENGTH);
}

export function isValidChatText(text: string): boolean {
  const sanitized = sanitizeChatText(text);
  return sanitized.length >= 1 && sanitized.length <= MAX_CHAT_LENGTH;
}

export function assertRoomCode(code: string): string {
  const normalized = normalizeRoomCode(code);
  if (!isValidRoomCode(normalized)) {
    throw new Error('Invalid room code');
  }
  return normalized;
}
