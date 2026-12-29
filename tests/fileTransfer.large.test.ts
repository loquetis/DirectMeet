import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHAT_FILE_CHUNK_BYTES } from '../shared/constants';
import { decodeFileChunk } from '../shared/fileTransfer';
import { hashFile, receiveFileToDisk, sendFileFromDisk } from '../electron/files/fileTransferEngine';

const TWO_GB = 2 * 1024 * 1024 * 1024;

async function writePatternFile(filePath: string, size: number): Promise<string> {
  const hasher = createHash('sha256');
  const writer = createWriteStream(filePath);
  const chunk = Buffer.alloc(CHAT_FILE_CHUNK_BYTES);
  let written = 0;
  while (written < size) {
    const length = Math.min(chunk.length, size - written);
    for (let i = 0; i < length; i += 1) chunk[i] = (written + i) & 0xff;
    const slice = chunk.subarray(0, length);
    hasher.update(slice);
    await new Promise<void>((resolve, reject) => writer.write(slice, (error) => (error ? reject(error) : resolve())));
    written += length;
  }
    await new Promise<void>((resolve, reject) => writer.end((error?: Error | null) => (error ? reject(error) : resolve())));
  return hasher.digest('hex');
}

describe('2 GB loopback file transfer', () => {
  it(
    'streams a 2 GB file between two endpoints with flat memory',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'directmeet-2gb-'));
      const source = path.join(dir, 'source.bin');
      const dest = path.join(dir, 'dest.bin');
      const startRss = process.memoryUsage().rss;
      let peakRss = startRss;
      const sample = () => {
        peakRss = Math.max(peakRss, process.memoryUsage().rss);
      };
      const timer = setInterval(sample, 250);
      try {
        const expectedHash = await writePatternFile(source, TWO_GB);
        const queue: Array<{ index: number; payload: Uint8Array }> = [];
        let queuedBytes = 0;
        let notify: (() => void) | null = null;
        const started = Date.now();
        const sendPromise = sendFileFromDisk({
          filePath: source,
          fileId: 'loopback-2gb',
          sink: {
            get bufferedAmount() {
              return queuedBytes;
            },
            send: (data) => {
              const decoded = decodeFileChunk(data);
              if (!decoded) return;
              const payload = Uint8Array.from(decoded.payload);
              queue.push({ index: decoded.index, payload });
              queuedBytes += payload.length;
              notify?.();
            },
            async waitForLow() {
              while (queuedBytes > 512 * 1024) {
                await new Promise((resolve) => setTimeout(resolve, 1));
              }
            },
          },
          onProgress: sample,
        });
        const received = await receiveFileToDisk({
          tempPath: dest,
          size: TWO_GB,
          nextChunk: async () => {
            while (queue.length === 0) {
              await new Promise<void>((resolve) => {
                notify = resolve;
              });
            }
            const next = queue.shift() ?? null;
            if (next) queuedBytes -= next.payload.length;
            return next;
          },
          onProgress: sample,
        });
        const sent = await sendPromise;
        const elapsedSec = (Date.now() - started) / 1000;
        const throughput = TWO_GB / elapsedSec / (1024 * 1024);
        const destStat = await stat(dest);
        expect(destStat.size).toBe(TWO_GB);
        expect(received.sha256).toBe(expectedHash);
        expect(sent.sha256).toBe(expectedHash);
        expect(await hashFile(dest)).toBe(expectedHash);
        const peakIncreaseMb = (peakRss - startRss) / (1024 * 1024);
        console.log(
          JSON.stringify({
            bytes: TWO_GB,
            elapsedSec,
            throughputMBps: Number(throughput.toFixed(2)),
            startRssMb: Number((startRss / (1024 * 1024)).toFixed(1)),
            peakRssMb: Number((peakRss / (1024 * 1024)).toFixed(1)),
            peakIncreaseMb: Number(peakIncreaseMb.toFixed(1)),
          }),
        );
        expect(peakIncreaseMb).toBeLessThan(256);
      } finally {
        clearInterval(timer);
        await rm(dir, { recursive: true, force: true });
      }
    },
    15 * 60 * 1000,
  );
});
