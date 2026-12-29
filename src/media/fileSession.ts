import {
  CHAT_FILE_CHUNK_BYTES,
  CHAT_FILE_RELAY_CHUNK_BYTES,
  CHAT_FILE_RELAY_WINDOW,
} from '../../shared/constants';
import {
  attachDataChannelBackpressure,
  chunkCountForSize,
  decodeFileChunk,
  encodeFileChunk,
  sendWithBackpressure,
} from '../../shared/fileTransfer';
import type { ChatFileInfo, ServerMessage } from '../../shared/protocol';
import { Sha256 } from '../../shared/sha256';
import type { DirectMeetApi } from '../../shared/ipc';
import type { MeshManager } from '../webrtc/mesh';
import { base64ToBytes, bytesToBase64, describeLocalFile, readBlobChunk } from './chatFiles';

export type TransferStatus = 'offered' | 'transferring' | 'complete' | 'failed' | 'cancelled' | 'declined';

export interface TransferView {
  fileId: string;
  peerId: string;
  direction: 'send' | 'receive';
  status: TransferStatus;
  bytesDone: number;
  size: number;
  startedAt: number;
  updatedAt: number;
  error?: string;
}

interface OutgoingFile {
  file: File;
  meta: ChatFileInfo;
  cancelled: boolean;
}

interface IncomingFile {
  meta: ChatFileInfo;
  from: string;
  nextIndex: number;
  bytesDone: number;
  cancelled: boolean;
  hasher: Sha256;
}

export class FileSession {
  readonly transfers = new Map<string, TransferView>();
  private readonly outgoing = new Map<string, OutgoingFile>();
  private readonly incoming = new Map<string, IncomingFile>();
  private readonly relayWaiters = new Map<string, Array<(chunk: { index: number; payload: Uint8Array } | null) => void>>();
  private readonly ackWaiters = new Map<string, Array<(index: number) => void>>();
  private mesh: MeshManager | null = null;

  constructor(
    private readonly api: DirectMeetApi,
    private readonly selfId: () => string,
    private readonly onChange: () => void,
    private readonly onError: (message: string) => void,
  ) {}

  setMesh(mesh: MeshManager | null): void {
    this.mesh = mesh;
  }

  snapshot(): TransferView[] {
    return [...this.transfers.values()];
  }

  async offerFile(file: File): Promise<ChatFileInfo> {
    const meta = describeLocalFile(file);
    this.outgoing.set(meta.id, { file, meta, cancelled: false });
    this.update(meta.id, this.selfId(), 'send', 'offered', 0, meta.size);
    await this.api.send({ type: 'file-offer', file: meta });
    return meta;
  }

  async accept(fileId: string, from: string): Promise<void> {
    const incoming = this.incoming.get(fileId);
    if (!incoming) return;
    await this.api.fileTempCreate(fileId);
    incoming.nextIndex = 0;
    incoming.bytesDone = 0;
    incoming.hasher = new Sha256();
    this.update(fileId, from, 'receive', 'transferring', 0, incoming.meta.size);
    await this.api.send({ type: 'file-accept', fileId, to: from, offset: 0 });
    void this.receiveLoop(fileId);
  }

  async decline(fileId: string, from: string): Promise<void> {
    this.update(fileId, from, 'receive', 'declined', 0, this.incoming.get(fileId)?.meta.size ?? 0);
    await this.api.send({ type: 'file-decline', fileId, to: from });
  }

  async cancel(fileId: string): Promise<void> {
    const outgoing = this.outgoing.get(fileId);
    if (outgoing) outgoing.cancelled = true;
    const incoming = this.incoming.get(fileId);
    if (incoming) incoming.cancelled = true;
    const view = this.transfers.get(fileId);
    if (view) this.update(fileId, view.peerId, view.direction, 'cancelled', view.bytesDone, view.size);
    await this.api.fileTempDelete(fileId).catch(() => undefined);
    await this.api.send({ type: 'file-cancel', fileId });
  }

  async save(fileId: string, fileName: string): Promise<void> {
    await this.api.fileSave(fileId, fileName);
  }

  handleChannelMessage(from: string, data: ArrayBuffer | string): void {
    if (typeof data === 'string') {
      try {
        const parsed = JSON.parse(data) as { t?: string; fileId?: string; sha256?: string };
        if (parsed.t === 'file-done' && parsed.fileId && parsed.sha256) {
          void this.finishIncoming(parsed.fileId, parsed.sha256);
        }
        if (parsed.t === 'file-cancel' && parsed.fileId) {
          void this.fail(parsed.fileId, 'The other participant cancelled the transfer.');
        }
      } catch {
        // Ignore malformed control frames.
      }
      return;
    }
    const frame = decodeFileChunk(data);
    if (!frame) return;
    const incoming = this.incoming.get(frame.fileId);
    if (!incoming || incoming.from !== from) return;
    void this.writeIncomingChunk(frame.fileId, frame.index, frame.payload, from);
  }

  async handleServerMessage(message: ServerMessage): Promise<void> {
    switch (message.type) {
      case 'file-offer':
        if (message.from === this.selfId()) return;
        if (this.incoming.has(message.file.id) && this.incoming.get(message.file.id)?.from !== message.from) return;
        this.incoming.set(message.file.id, {
          meta: message.file,
          from: message.from,
          nextIndex: 0,
          bytesDone: 0,
          cancelled: false,
          hasher: new Sha256(),
        });
        this.update(message.file.id, message.from, 'receive', 'offered', 0, message.file.size);
        break;
      case 'file-accept':
        await this.sendToPeer(message.fileId, message.from, message.offset);
        break;
      case 'file-decline':
        this.update(message.fileId, message.from, 'send', 'declined', 0, this.outgoing.get(message.fileId)?.meta.size ?? 0);
        break;
      case 'file-cancel':
        await this.fail(message.fileId, 'The transfer was cancelled.');
        break;
      case 'file-resume':
        await this.sendToPeer(message.fileId, message.from, message.offset);
        break;
      case 'file-relay-chunk': {
        const waiters = this.relayWaiters.get(message.fileId);
        const chunk = { index: message.index, payload: base64ToBytes(message.data) };
        if (waiters?.length) waiters.shift()?.(chunk);
        else {
          const incoming = this.incoming.get(message.fileId);
          if (incoming) await this.writeIncomingChunk(message.fileId, message.index, chunk.payload, message.from);
        }
        await this.api.send({ type: 'file-relay-ack', fileId: message.fileId, to: message.from, index: message.index });
        break;
      }
      case 'file-relay-ack':
        this.ackWaiters.get(message.fileId)?.shift()?.(message.index);
        break;
      case 'file-complete':
        await this.finishIncoming(message.fileId, message.sha256);
        break;
      case 'file-fail':
        await this.fail(message.fileId, message.reason);
        break;
      case 'participant-left':
        for (const [fileId, view] of this.transfers) {
          if (view.peerId === message.participantId && (view.status === 'transferring' || view.status === 'offered')) {
            await this.fail(fileId, 'The other participant left before the transfer finished.');
          }
        }
        break;
      default:
        break;
    }
  }

  async cleanup(): Promise<void> {
    for (const fileId of this.transfers.keys()) {
      await this.api.fileTempDelete(fileId).catch(() => undefined);
    }
    this.transfers.clear();
    this.outgoing.clear();
    this.incoming.clear();
    this.onChange();
  }

  private async sendToPeer(fileId: string, peerId: string, offset: number): Promise<void> {
    const outgoing = this.outgoing.get(fileId);
    if (!outgoing || outgoing.cancelled) return;
    const startIndex = Math.max(0, Math.floor(offset / CHAT_FILE_CHUNK_BYTES));
    this.update(fileId, peerId, 'send', 'transferring', startIndex * CHAT_FILE_CHUNK_BYTES, outgoing.meta.size);
    const channel = this.mesh ? await this.mesh.waitForFileChannel(peerId) : null;
    try {
      if (channel) {
        await this.sendOverChannel(outgoing, peerId, channel, startIndex);
      } else {
        await this.sendOverRelay(outgoing, peerId, startIndex);
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'File transfer failed';
      await this.api.send({ type: 'file-fail', fileId, to: peerId, reason });
      this.update(fileId, peerId, 'send', outgoing.cancelled ? 'cancelled' : 'failed', this.transfers.get(fileId)?.bytesDone ?? 0, outgoing.meta.size, reason);
    }
  }

  private async sendOverChannel(
    outgoing: OutgoingFile,
    peerId: string,
    channel: RTCDataChannel,
    startIndex: number,
  ): Promise<void> {
    const backpressure = attachDataChannelBackpressure(channel);
    const hasher = new Sha256();
    if (startIndex > 0) {
      for (let index = 0; index < startIndex; index += 1) {
        hasher.update(await readBlobChunk(outgoing.file, index));
      }
    }
    for (let index = startIndex; index < outgoing.meta.chunkCount; index += 1) {
      if (outgoing.cancelled) throw new Error('Transfer cancelled');
      const payload = await readBlobChunk(outgoing.file, index);
      hasher.update(payload);
      await sendWithBackpressure(
        {
          bufferedAmount: channel.bufferedAmount,
          send: (data) => channel.send(data.slice()),
          waitForLow: backpressure.waitForLow,
        },
        encodeFileChunk(outgoing.meta.id, index, payload),
      );
      this.update(outgoing.meta.id, peerId, 'send', 'transferring', Math.min(outgoing.meta.size, (index + 1) * CHAT_FILE_CHUNK_BYTES), outgoing.meta.size);
    }
    channel.send(JSON.stringify({ t: 'file-done', fileId: outgoing.meta.id, sha256: hasher.digestHex() }));
    this.update(outgoing.meta.id, peerId, 'send', 'complete', outgoing.meta.size, outgoing.meta.size);
  }

  private async sendOverRelay(outgoing: OutgoingFile, peerId: string, startIndex: number): Promise<void> {
    const hasher = new Sha256();
    const relayChunks = chunkCountForSize(outgoing.meta.size, CHAT_FILE_RELAY_CHUNK_BYTES);
    const startRelay = Math.floor((startIndex * CHAT_FILE_CHUNK_BYTES) / CHAT_FILE_RELAY_CHUNK_BYTES);
    if (startRelay > 0) {
      for (let index = 0; index < startRelay; index += 1) {
        hasher.update(await readBlobChunk(outgoing.file, index, CHAT_FILE_RELAY_CHUNK_BYTES));
      }
    }
    let inflight = 0;
    for (let index = startRelay; index < relayChunks; index += 1) {
      if (outgoing.cancelled) throw new Error('Transfer cancelled');
      const payload = await readBlobChunk(outgoing.file, index, CHAT_FILE_RELAY_CHUNK_BYTES);
      hasher.update(payload);
      await this.api.send({
        type: 'file-relay-chunk',
        fileId: outgoing.meta.id,
        to: peerId,
        index,
        data: bytesToBase64(payload),
      });
      inflight += 1;
      this.update(
        outgoing.meta.id,
        peerId,
        'send',
        'transferring',
        Math.min(outgoing.meta.size, (index + 1) * CHAT_FILE_RELAY_CHUNK_BYTES),
        outgoing.meta.size,
      );
      if (inflight >= CHAT_FILE_RELAY_WINDOW) {
        await this.waitForAck(outgoing.meta.id);
        inflight -= 1;
      }
    }
    while (inflight > 0) {
      await this.waitForAck(outgoing.meta.id);
      inflight -= 1;
    }
    await this.api.send({ type: 'file-complete', fileId: outgoing.meta.id, to: peerId, sha256: hasher.digestHex() });
    this.update(outgoing.meta.id, peerId, 'send', 'complete', outgoing.meta.size, outgoing.meta.size);
  }

  private async receiveLoop(fileId: string): Promise<void> {
    const incoming = this.incoming.get(fileId);
    if (!incoming) return;
    const channel = this.mesh ? await this.mesh.waitForFileChannel(incoming.from, 800) : null;
    if (channel) return;
    // Relay chunks arrive through signaling; nothing else to start here.
  }

  private async writeIncomingChunk(fileId: string, index: number, payload: Uint8Array, from: string): Promise<void> {
    const incoming = this.incoming.get(fileId);
    if (!incoming || incoming.cancelled) return;
    if (index !== incoming.nextIndex) return;
    incoming.hasher.update(payload);
    incoming.bytesDone += payload.length;
    incoming.nextIndex += 1;
    await this.api.fileTempWrite(fileId, payload);
    this.update(fileId, from, 'receive', 'transferring', incoming.bytesDone, incoming.meta.size);
  }

  private async finishIncoming(fileId: string, expectedHash: string): Promise<void> {
    const incoming = this.incoming.get(fileId);
    if (!incoming) return;
    const localHash = incoming.hasher.digestHex();
    const finished = await this.api.fileTempFinish(fileId);
    if (localHash !== expectedHash || finished.sha256 !== expectedHash || finished.size !== incoming.meta.size) {
      await this.api.fileTempDelete(fileId);
      await this.fail(fileId, 'The received file failed the integrity check.');
      return;
    }
    this.update(fileId, incoming.from, 'receive', 'complete', incoming.meta.size, incoming.meta.size);
  }

  private async fail(fileId: string, reason: string): Promise<void> {
    const view = this.transfers.get(fileId);
    const outgoing = this.outgoing.get(fileId);
    if (outgoing) outgoing.cancelled = true;
    const incoming = this.incoming.get(fileId);
    if (incoming) incoming.cancelled = true;
    await this.api.fileTempDelete(fileId).catch(() => undefined);
    if (view) this.update(fileId, view.peerId, view.direction, 'failed', view.bytesDone, view.size, reason);
    this.onError(reason);
  }

  private waitForAck(fileId: string): Promise<number> {
    return new Promise((resolve) => {
      const list = this.ackWaiters.get(fileId) ?? [];
      list.push(resolve);
      this.ackWaiters.set(fileId, list);
    });
  }

  private update(
    fileId: string,
    peerId: string,
    direction: 'send' | 'receive',
    status: TransferStatus,
    bytesDone: number,
    size: number,
    error?: string,
  ): void {
    const previous = this.transfers.get(fileId);
    this.transfers.set(fileId, {
      fileId,
      peerId,
      direction,
      status,
      bytesDone,
      size,
      startedAt: previous?.startedAt ?? Date.now(),
      updatedAt: Date.now(),
      error,
    });
    this.onChange();
  }
}

