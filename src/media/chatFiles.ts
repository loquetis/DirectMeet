import { CHAT_FILE_CHUNK_BYTES, CHAT_FILE_RELAY_CHUNK_BYTES } from '../../shared/constants';
import { chunkCountForSize } from '../../shared/fileTransfer';
import type { ChatFileInfo } from '../../shared/protocol';
import { sanitizeFileName } from '../../shared/validation';

export function createFileId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `file-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function describeLocalFile(file: File): ChatFileInfo {
  if (!Number.isSafeInteger(file.size) || file.size <= 0) {
    throw new Error('Choose a file that is larger than 0 bytes.');
  }
  return {
    id: createFileId(),
    name: sanitizeFileName(file.name),
    size: file.size,
    mime: file.type || 'application/octet-stream',
    chunkCount: chunkCountForSize(file.size, CHAT_FILE_CHUNK_BYTES),
  };
}

export async function readBlobChunk(file: Blob, index: number, chunkBytes = CHAT_FILE_CHUNK_BYTES): Promise<Uint8Array> {
  const start = index * chunkBytes;
  const buffer = await file.slice(start, start + chunkBytes).arrayBuffer();
  return new Uint8Array(buffer);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export function base64ToBytes(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export { CHAT_FILE_CHUNK_BYTES, CHAT_FILE_RELAY_CHUNK_BYTES };
