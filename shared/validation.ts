import { CHAT_FILE_CHUNK_BYTES, CHAT_FILE_RELAY_CHUNK_BYTES, MAX_CHAT_FILE_NAME_LENGTH, MAX_CHAT_LENGTH, MAX_DISPLAY_NAME_LENGTH } from './constants';
import { chunkCountForSize } from './fileTransfer';
import type { ChatFileInfo } from './protocol';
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

export function sanitizeFileName(name: string): string {
  const trimmed = name.replace(/\\/g, '/').split('/').pop() ?? '';
  const cleaned = trimmed.replace(/[\u0000-\u001f<>:"|?*]/g, '_').replace(/^\.+$/, '_').trim();
  const fallback = cleaned || 'shared-file';
  return fallback.slice(0, MAX_CHAT_FILE_NAME_LENGTH);
}

export function isValidChatFileSize(size: number): boolean {
  return Number.isSafeInteger(size) && size > 0;
}

export function isValidChatFileInfo(file: ChatFileInfo): boolean {
  if (!file || typeof file !== 'object') return false;
  if (typeof file.id !== 'string' || file.id.length < 8 || file.id.length > 80) return false;
  if (sanitizeFileName(file.name) !== file.name) return false;
  if (!isValidChatFileSize(file.size)) return false;
  if (typeof file.mime !== 'string' || file.mime.length > 120) return false;
  if (!Number.isSafeInteger(file.chunkCount) || file.chunkCount !== chunkCountForSize(file.size, CHAT_FILE_CHUNK_BYTES)) {
    return false;
  }
  return true;
}

export function isValidRelayChunk(index: number, data: string, chunkCount: number): boolean {
  if (!Number.isSafeInteger(index) || index < 0 || index >= chunkCount) return false;
  if (typeof data !== 'string' || data.length === 0) return false;
  if (data.length > Math.ceil(CHAT_FILE_RELAY_CHUNK_BYTES * 1.5) + 16) return false;
  return /^[A-Za-z0-9+/]+={0,2}$/.test(data);
}

export function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  if (size < 1024 * 1024 * 1024) return `${(size / (1024 * 1024)).toFixed(1)} MB`;
  return `${(size / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function isSha256Hex(value: string): boolean {
  return /^[a-f0-9]{64}$/.test(value);
}

export function assertRoomCode(code: string): string {
  const normalized = normalizeRoomCode(code);
  if (!isValidRoomCode(normalized)) {
    throw new Error('Invalid room code');
  }
  return normalized;
}
