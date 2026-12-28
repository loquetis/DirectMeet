import { describe, expect, it } from 'vitest';
import { CHAT_FILE_CHUNK_BYTES, MAX_CHAT_FILE_BYTES } from '../shared/constants';
import {
  chunkCountForSize,
  formatFileSize,
  isValidChatFileChunk,
  isValidChatFileInfo,
  isValidChatFileSize,
  sanitizeFileName,
} from '../shared/validation';

describe('chat file validation', () => {
  it('strips paths and unsafe filename characters', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('notes?.txt')).toBe('notes_.txt');
    expect(sanitizeFileName('')).toBe('shared-file');
  });

  it('enforces the size limit and chunk counts', () => {
    expect(isValidChatFileSize(12)).toBe(true);
    expect(isValidChatFileSize(MAX_CHAT_FILE_BYTES + 1)).toBe(false);
    expect(chunkCountForSize(CHAT_FILE_CHUNK_BYTES + 1)).toBe(2);
  });

  it('accepts well-formed file metadata and rejects bad chunks', () => {
    const size = CHAT_FILE_CHUNK_BYTES + 10;
    expect(
      isValidChatFileInfo({
        id: 'abcdefgh',
        name: 'agenda.pdf',
        size,
        mime: 'application/pdf',
        chunkCount: chunkCountForSize(size),
      }),
    ).toBe(true);
    expect(isValidChatFileChunk(0, Buffer.from('hello').toString('base64'), 1)).toBe(true);
    expect(isValidChatFileChunk(3, Buffer.from('hello').toString('base64'), 1)).toBe(false);
    expect(formatFileSize(2048)).toBe('2.0 KB');
  });
});
