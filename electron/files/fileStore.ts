import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, type WriteStream } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { app, dialog } from 'electron';
import { sanitizeFileName } from '../../shared/validation';

interface TempFile {
  path: string;
  stream: WriteStream;
  hasher: ReturnType<typeof createHash>;
  bytes: number;
}

export class FileStore {
  private readonly files = new Map<string, TempFile>();

  private tempDir(): string {
    return path.join(app.getPath('temp'), 'directmeet-files');
  }

  async createTemp(fileId: string): Promise<void> {
    await this.deleteTemp(fileId);
    await mkdir(this.tempDir(), { recursive: true });
    const filePath = path.join(this.tempDir(), `${fileId}.part`);
    const stream = createWriteStream(filePath);
    this.files.set(fileId, { path: filePath, stream, hasher: createHash('sha256'), bytes: 0 });
  }

  async appendTemp(fileId: string, chunk: Uint8Array): Promise<number> {
    const file = this.files.get(fileId);
    if (!file) throw new Error('No temp file is open for this transfer.');
    const buffer = Buffer.from(chunk);
    file.hasher.update(buffer);
    await new Promise<void>((resolve, reject) => {
      file.stream.write(buffer, (error) => (error ? reject(error) : resolve()));
    });
    file.bytes += buffer.length;
    return file.bytes;
  }

  async finishTemp(fileId: string): Promise<{ path: string; sha256: string; size: number }> {
    const file = this.files.get(fileId);
    if (!file) throw new Error('No temp file is open for this transfer.');
    await new Promise<void>((resolve, reject) => file.stream.end((error?: Error | null) => (error ? reject(error) : resolve())));
    const sha256 = file.hasher.digest('hex');
    const finished = file.path.replace(/\.part$/, '.bin');
    await rename(file.path, finished);
    this.files.delete(fileId);
    this.completed.set(fileId, finished);
    return { path: finished, sha256, size: file.bytes };
  }

  private readonly completed = new Map<string, string>();

  async deleteTemp(fileId: string): Promise<void> {
    const open = this.files.get(fileId);
    if (open) {
      open.stream.destroy();
      this.files.delete(fileId);
      await rm(open.path, { force: true });
    }
    const done = this.completed.get(fileId);
    if (done) {
      this.completed.delete(fileId);
      await rm(done, { force: true });
    }
  }

  async saveTemp(fileId: string, suggestedName: string): Promise<string | null> {
    const source = this.completed.get(fileId);
    if (!source) throw new Error('That file is not ready to save.');
    const safeName = sanitizeFileName(suggestedName);
    const result = await dialog.showSaveDialog({
      defaultPath: path.join(app.getPath('downloads'), safeName),
    });
    const destination = result.canceled || !result.filePath ? path.join(app.getPath('downloads'), safeName) : result.filePath;
    if (result.canceled) return null;
    await mkdir(path.dirname(destination), { recursive: true });
    await rename(source, destination).catch(async () => {
      const reader = createReadStream(source);
      const writer = createWriteStream(destination);
      await new Promise<void>((resolve, reject) => {
        reader.pipe(writer);
        writer.on('finish', () => resolve());
        writer.on('error', reject);
        reader.on('error', reject);
      });
      await rm(source, { force: true });
    });
    this.completed.delete(fileId);
    return destination;
  }

  async cleanupAll(): Promise<void> {
    for (const id of [...this.files.keys(), ...this.completed.keys()]) {
      await this.deleteTemp(id);
    }
  }

  async tempSize(fileId: string): Promise<number> {
    const open = this.files.get(fileId);
    if (open) return open.bytes;
    const done = this.completed.get(fileId);
    if (!done) return 0;
    return (await stat(done)).size;
  }
}
