import { describe, expect, it } from 'vitest';
import { CHAT_FILE_CHUNK_BYTES } from '../shared/constants';
import { chunkCountForSize } from '../shared/fileTransfer';
import {
  formatFileSize,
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

  it('accepts files larger than the old 8 MB cap', () => {
    expect(isValidChatFileSize(12)).toBe(true);
    expect(isValidChatFileSize(9 * 1024 * 1024)).toBe(true);
    expect(isValidChatFileSize(3 * 1024 * 1024 * 1024)).toBe(true);
    expect(isValidChatFileSize(0)).toBe(false);
    expect(chunkCountForSize(CHAT_FILE_CHUNK_BYTES + 1)).toBe(2);
  });

  it('accepts well-formed file metadata', () => {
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
    expect(formatFileSize(2048)).toBe('2.0 KB');
    expect(formatFileSize(3 * 1024 * 1024 * 1024)).toBe('3.00 GB');
  });
});
