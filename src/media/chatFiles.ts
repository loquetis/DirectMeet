import { CHAT_FILE_CHUNK_BYTES, MAX_CHAT_FILE_BYTES } from '../../shared/constants';
import type { ChatFileInfo } from '../../shared/protocol';
import { chunkCountForSize, sanitizeFileName } from '../../shared/validation';

export function createFileId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `file-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function describeLocalFile(file: File): ChatFileInfo {
  if (file.size <= 0 || file.size > MAX_CHAT_FILE_BYTES) {
    throw new Error(`Files must be between 1 byte and ${Math.round(MAX_CHAT_FILE_BYTES / (1024 * 1024))} MB.`);
  }
  return {
    id: createFileId(),
    name: sanitizeFileName(file.name),
    size: file.size,
    mime: file.type || 'application/octet-stream',
    chunkCount: chunkCountForSize(file.size),
  };
}

export async function readFileChunk(file: File, index: number): Promise<string> {
  const start = index * CHAT_FILE_CHUNK_BYTES;
  const blob = file.slice(start, start + CHAT_FILE_CHUNK_BYTES);
  const buffer = await blob.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (const value of bytes) {
    binary += String.fromCharCode(value);
  }
  return btoa(binary);
}

export function decodeChunk(data: string): Uint8Array {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function assembleFile(chunks: Map<number, Uint8Array>, chunkCount: number, mime: string): Blob {
  const parts: Uint8Array[] = [];
  for (let index = 0; index < chunkCount; index += 1) {
    const chunk = chunks.get(index);
    if (!chunk) {
      throw new Error('The shared file is missing one or more chunks.');
    }
    parts.push(chunk);
  }
  return new Blob(parts as BlobPart[], { type: mime || 'application/octet-stream' });
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
