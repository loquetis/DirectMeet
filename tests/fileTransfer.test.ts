import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_FILE_CHUNK_BYTES } from '../shared/constants';
import {
  chunkCountForSize,
  decodeFileChunk,
  encodeFileChunk,
  sendWithBackpressure,
} from '../shared/fileTransfer';
import {
  createMemorySink,
  hashFile,
  receiveFileToDisk,
  sendFileFromDisk,
} from '../electron/files/fileTransferEngine';
import { sha256Hex } from '../shared/sha256';

describe('streamed file transfer', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function tempDir(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'directmeet-xfer-'));
    dirs.push(dir);
    return dir;
  }

  it('chunks, frames, and hashes data without a size cap', async () => {
    const payload = Buffer.alloc(CHAT_FILE_CHUNK_BYTES + 25, 7);
    expect(chunkCountForSize(payload.length)).toBe(2);
    const frame = encodeFileChunk('file-1234', 1, payload.subarray(CHAT_FILE_CHUNK_BYTES));
    const decoded = decodeFileChunk(frame);
    expect(decoded?.index).toBe(1);
    expect(decoded?.payload.length).toBe(25);
    expect(sha256Hex(payload)).toBe(createHash('sha256').update(payload).digest('hex'));
  });

  it('applies backpressure before sending another chunk', async () => {
    const sink = createMemorySink({ highWater: 10 });
    sink.bufferedAmount = 50;
    let waited = false;
    const originalWait = sink.waitForLow?.bind(sink);
    sink.waitForLow = async () => {
      waited = true;
      await originalWait?.();
    };
    await sendWithBackpressure(sink, new Uint8Array([1, 2, 3]), 10);
    expect(waited).toBe(true);
    expect(sink.queue).toHaveLength(1);
  });

  it('cancels a transfer and removes the partial temp file', async () => {
    const dir = await tempDir();
    const source = path.join(dir, 'source.bin');
    const dest = path.join(dir, 'dest.bin');
    await writeFile(source, Buffer.alloc(CHAT_FILE_CHUNK_BYTES * 3, 3));
    const control = { cancelled: false };
    const chunks: Array<{ index: number; payload: Uint8Array }> = [];
    const sendPromise = sendFileFromDisk({
      filePath: source,
      fileId: 'cancel-file',
      sink: {
        bufferedAmount: 0,
        send: (data) => {
          const decoded = decodeFileChunk(data);
          if (decoded) chunks.push({ index: decoded.index, payload: decoded.payload });
        },
      },
      control,
    });
    const sendOutcome = sendPromise.then(
      () => null,
      (error: unknown) => error,
    );
    await expect(
      receiveFileToDisk({
        tempPath: dest,
        size: CHAT_FILE_CHUNK_BYTES * 3,
        control,
        nextChunk: async () => {
          const started = Date.now();
          while (chunks.length === 0 && Date.now() - started < 2000) {
            await new Promise((resolve) => setTimeout(resolve, 5));
          }
          if (chunks.length === 0) return null;
          const next = chunks.shift()!;
          if (next.index === 1) control.cancelled = true;
          return next;
        },
      }),
    ).rejects.toThrow(/cancelled/i);
    expect(await sendOutcome).toBeInstanceOf(Error);
    await expect(readFile(dest)).rejects.toThrow();
  });

  it('resumes from a byte offset and verifies SHA-256', async () => {
    const dir = await tempDir();
    const source = path.join(dir, 'source.bin');
    const dest = path.join(dir, 'dest.bin');
    const payload = Buffer.alloc(CHAT_FILE_CHUNK_BYTES * 2 + 40, 9);
    await writeFile(source, payload);
    await writeFile(dest, payload.subarray(0, CHAT_FILE_CHUNK_BYTES));

    const frames: Uint8Array[] = [];
    const sent = await sendFileFromDisk({
      filePath: source,
      fileId: 'resume-file',
      startIndex: 1,
      sink: {
        bufferedAmount: 0,
        send: (data) => frames.push(data),
      },
    });

    const received = await receiveFileToDisk({
      tempPath: dest,
      size: payload.length,
      startIndex: 1,
      nextChunk: async () => {
        const frame = frames.shift();
        if (!frame) return null;
        const decoded = decodeFileChunk(frame);
        return decoded ? { index: decoded.index, payload: decoded.payload } : null;
      },
    });

    expect(received.sha256).toBe(sent.sha256);
    expect(received.sha256).toBe(await hashFile(source));
    expect(Buffer.compare(await readFile(dest), payload)).toBe(0);
  });
});
