import {
  CHAT_FILE_BUFFERED_AMOUNT_HIGH,
  CHAT_FILE_BUFFERED_AMOUNT_LOW,
  CHAT_FILE_CHUNK_BYTES,
} from './constants';

export const FILE_CHANNEL_LABEL = 'directmeet-files';
export const FILE_CHUNK_MAGIC = 0x444d4631; // DMF1

export interface FileChunkFrame {
  fileId: string;
  index: number;
  payload: Uint8Array;
}

export interface TransferProgress {
  bytesDone: number;
  size: number;
  startedAt: number;
  updatedAt: number;
}

export function chunkCountForSize(size: number, chunkBytes = CHAT_FILE_CHUNK_BYTES): number {
  if (size <= 0) return 0;
  return Math.ceil(size / chunkBytes);
}

export function chunkBounds(size: number, index: number, chunkBytes = CHAT_FILE_CHUNK_BYTES): { start: number; end: number } {
  const start = index * chunkBytes;
  return { start, end: Math.min(size, start + chunkBytes) };
}

export function encodeFileChunk(fileId: string, index: number, payload: Uint8Array): Uint8Array {
  const idBytes = new TextEncoder().encode(fileId);
  const frame = new Uint8Array(16 + idBytes.length + payload.length);
  const view = new DataView(frame.buffer);
  view.setUint32(0, FILE_CHUNK_MAGIC);
  view.setUint32(4, idBytes.length);
  view.setUint32(8, index);
  view.setUint32(12, payload.length);
  frame.set(idBytes, 16);
  frame.set(payload, 16 + idBytes.length);
  return frame;
}

export function decodeFileChunk(data: ArrayBuffer | Uint8Array): FileChunkFrame | null {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
  if (bytes.length < 16) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== FILE_CHUNK_MAGIC) return null;
  const idLength = view.getUint32(4);
  const index = view.getUint32(8);
  const payloadLength = view.getUint32(12);
  if (16 + idLength + payloadLength !== bytes.length) return null;
  const fileId = new TextDecoder().decode(bytes.subarray(16, 16 + idLength));
  return { fileId, index, payload: bytes.subarray(16 + idLength) };
}

export function progressPercent(bytesDone: number, size: number): number {
  if (size <= 0) return 0;
  return Math.max(0, Math.min(100, (bytesDone / size) * 100));
}

export function transferRateBps(progress: TransferProgress): number {
  const elapsed = Math.max(0.001, (progress.updatedAt - progress.startedAt) / 1000);
  return progress.bytesDone / elapsed;
}

export function transferEtaSeconds(progress: TransferProgress): number | null {
  const rate = transferRateBps(progress);
  if (rate <= 0) return null;
  return Math.max(0, (progress.size - progress.bytesDone) / rate);
}

export function formatTransferRate(bytesPerSecond: number): string {
  if (bytesPerSecond < 1024) return `${bytesPerSecond.toFixed(0)} B/s`;
  if (bytesPerSecond < 1024 * 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  if (seconds < 60) return `${Math.ceil(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const remain = Math.ceil(seconds % 60);
  return `${minutes}m ${remain}s`;
}

export interface BackpressureSink {
  bufferedAmount: number;
  send: (data: Uint8Array) => void;
  waitForLow?: () => Promise<void>;
}

export async function sendWithBackpressure(
  sink: BackpressureSink,
  data: Uint8Array,
  highWater = CHAT_FILE_BUFFERED_AMOUNT_HIGH,
): Promise<void> {
  if (sink.bufferedAmount > highWater) {
    if (sink.waitForLow) {
      await sink.waitForLow();
    } else {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  sink.send(data);
}

export function attachDataChannelBackpressure(channel: {
  bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  addEventListener: (type: 'bufferedamountlow', listener: () => void) => void;
  removeEventListener: (type: 'bufferedamountlow', listener: () => void) => void;
}): { waitForLow: () => Promise<void> } {
  channel.bufferedAmountLowThreshold = CHAT_FILE_BUFFERED_AMOUNT_LOW;
  return {
    waitForLow: () =>
      new Promise((resolve) => {
        if (channel.bufferedAmount <= CHAT_FILE_BUFFERED_AMOUNT_LOW) {
          resolve();
          return;
        }
        const onLow = () => {
          channel.removeEventListener('bufferedamountlow', onLow);
          resolve();
        };
        channel.addEventListener('bufferedamountlow', onLow);
      }),
  };
}
