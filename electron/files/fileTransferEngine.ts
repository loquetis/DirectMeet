import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { CHAT_FILE_CHUNK_BYTES } from '../../shared/constants';
import {
  attachDataChannelBackpressure,
  chunkBounds,
  chunkCountForSize,
  encodeFileChunk,
  sendWithBackpressure,
  type BackpressureSink,
} from '../../shared/fileTransfer';
import { Sha256 } from '../../shared/sha256';

export interface TransferControl {
  cancelled: boolean;
  resumeFrom?: number;
}

export interface DiskTransferResult {
  bytes: number;
  sha256: string;
  peakRss: number;
}

export async function hashFile(filePath: string, chunkBytes = CHAT_FILE_CHUNK_BYTES): Promise<string> {
  const hasher = new Sha256();
  const stream = createReadStream(filePath, { highWaterMark: chunkBytes });
  for await (const chunk of stream) {
    hasher.update(chunk as Buffer);
  }
  return hasher.digestHex();
}

export async function sendFileFromDisk(options: {
  filePath: string;
  fileId: string;
  sink: BackpressureSink;
  chunkBytes?: number;
  startIndex?: number;
  control?: TransferControl;
  onProgress?: (bytesDone: number, size: number) => void;
}): Promise<DiskTransferResult> {
  const chunkBytes = options.chunkBytes ?? CHAT_FILE_CHUNK_BYTES;
  const info = await stat(options.filePath);
  const size = info.size;
  const startIndex = options.startIndex ?? 0;
  const hasher = new Sha256();
  let bytesDone = startIndex * chunkBytes;
  if (startIndex > 0) {
    const prefix = createReadStream(options.filePath, { start: 0, end: Math.min(size, bytesDone) - 1, highWaterMark: chunkBytes });
    for await (const chunk of prefix) hasher.update(chunk as Buffer);
  }
  let peakRss = process.memoryUsage().rss;
  const stream = createReadStream(options.filePath, {
    start: Math.min(size, startIndex * chunkBytes),
    highWaterMark: chunkBytes,
  });
  let index = startIndex;
  for await (const chunk of stream) {
    if (options.control?.cancelled) {
      stream.destroy();
      throw new Error('Transfer cancelled');
    }
    const payload = chunk as Buffer;
    hasher.update(payload);
    await sendWithBackpressure(options.sink, encodeFileChunk(options.fileId, index, payload));
    bytesDone += payload.length;
    peakRss = Math.max(peakRss, process.memoryUsage().rss);
    options.onProgress?.(bytesDone, size);
    index += 1;
  }
  return { bytes: bytesDone, sha256: hasher.digestHex(), peakRss };
}

export async function receiveFileToDisk(options: {
  tempPath: string;
  size: number;
  chunkBytes?: number;
  startIndex?: number;
  control?: TransferControl;
  nextChunk: () => Promise<{ index: number; payload: Uint8Array } | null>;
  onProgress?: (bytesDone: number, size: number) => void;
}): Promise<DiskTransferResult> {
  const chunkBytes = options.chunkBytes ?? CHAT_FILE_CHUNK_BYTES;
  await mkdir(path.dirname(options.tempPath), { recursive: true });
  const startIndex = options.startIndex ?? 0;
  const hasher = new Sha256();
  let bytesDone = 0;
  if (startIndex > 0) {
    const prefix = createReadStream(options.tempPath, { highWaterMark: chunkBytes });
    for await (const chunk of prefix) {
      hasher.update(chunk as Buffer);
      bytesDone += (chunk as Buffer).length;
    }
  }
  const writer = createWriteStream(options.tempPath, { flags: startIndex > 0 ? 'a' : 'w' });
  let peakRss = process.memoryUsage().rss;
  let expected = startIndex;
  const totalChunks = chunkCountForSize(options.size, chunkBytes);
  try {
    while (expected < totalChunks) {
      if (options.control?.cancelled) throw new Error('Transfer cancelled');
      const chunk = await options.nextChunk();
      if (!chunk) throw new Error('Transfer ended before the file was complete');
      if (chunk.index !== expected) throw new Error(`Unexpected chunk ${chunk.index}, expected ${expected}`);
      const bounds = chunkBounds(options.size, chunk.index, chunkBytes);
      if (chunk.payload.length !== bounds.end - bounds.start) {
        throw new Error('Chunk length does not match the declared file size');
      }
      hasher.update(chunk.payload);
      await new Promise<void>((resolve, reject) => {
        writer.write(chunk.payload, (error) => (error ? reject(error) : resolve()));
      });
      bytesDone += chunk.payload.length;
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
      options.onProgress?.(bytesDone, options.size);
      expected += 1;
    }
  } catch (error) {
    writer.destroy();
    await rm(options.tempPath, { force: true });
    throw error;
  }
  await new Promise<void>((resolve, reject) => writer.end((error?: Error | null) => (error ? reject(error) : resolve())));
  return { bytes: bytesDone, sha256: hasher.digestHex(), peakRss };
}

export async function moveCompletedFile(tempPath: string, destination: string): Promise<void> {
  await mkdir(path.dirname(destination), { recursive: true });
  await rename(tempPath, destination);
}

export function createMemorySink(options?: {
  highWater?: number;
  onSend?: (data: Uint8Array) => void;
}): BackpressureSink & { queue: Uint8Array[]; drain: () => void } {
  const sink = {
    bufferedAmount: 0,
    queue: [] as Uint8Array[],
    send(data: Uint8Array) {
      this.bufferedAmount += data.length;
      this.queue.push(data);
      options?.onSend?.(data);
    },
    drain() {
      this.bufferedAmount = 0;
    },
    async waitForLow() {
      while (this.bufferedAmount > (options?.highWater ?? 0) && this.bufferedAmount > 0) {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (this.bufferedAmount > 0) this.drain();
      }
    },
  };
  return sink;
}

export { attachDataChannelBackpressure };
