import crypto from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { indexHiDriveCandidates, scanHiDriveIndexCandidates } from './hidrive.js';
import type { IndexedDocument } from './types.js';
import { embedMissingChunks } from './embeddings.js';

interface CachedDocument {
  signature: string;
  document: IndexedDocument;
}

interface CacheFile {
  documents: Record<string, CachedDocument>;
  completedAt: number | null;
}

interface IndexStatus {
  state: 'idle' | 'scanning' | 'indexing' | 'embedding' | 'error';
  total: number;
  completed: number;
  cached: number;
  currentFile: string | null;
  error: string | null;
  lastCompletedAt: number | null;
}

export class HiDriveIndexer {
  private readonly key = crypto.createHash('sha256').update(`${config.sessionSecret}:hidrive-index`).digest();
  private cache: CacheFile = { documents: {}, completedAt: null };
  private running: Promise<void> | null = null;
  private status: IndexStatus = {
    state: 'idle', total: 0, completed: 0, cached: 0, currentFile: null, error: null, lastCompletedAt: null,
  };

  constructor(private readonly filePath = config.hidriveIndexPath) {
    this.load();
  }

  documents(): IndexedDocument[] {
    return Object.values(this.cache.documents).map(({ document }) => document);
  }

  folders(): string[] {
    const folders = new Set<string>();
    for (const { document } of Object.values(this.cache.documents)) {
      if (document.sourcePath) folders.add(path.posix.dirname(document.sourcePath));
    }
    return [...folders].sort((a, b) => a.localeCompare(b));
  }

  getStatus() {
    return {
      ...this.status,
      documentCount: this.documents().length,
      lastCompletedAt: this.cache.completedAt,
    };
  }

  start(): void {
    if (this.running) return;
    this.running = this.run().finally(() => { this.running = null; });
  }

  private load(): void {
    try {
      const envelope = JSON.parse(readFileSync(this.filePath, 'utf8')) as {
        iv: string; authTag: string; ciphertext: string;
      };
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(envelope.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
      const text = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      this.cache = JSON.parse(text) as CacheFile;
      this.status.cached = Object.keys(this.cache.documents).length;
      this.status.lastCompletedAt = this.cache.completedAt;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error('Unable to decrypt the HiDrive index cache. Verify SESSION_SECRET has not changed.', { cause: error });
      }
    }
  }

  private persist(): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(this.cache), 'utf8'),
      cipher.final(),
    ]);
    const temporary = `${this.filePath}.tmp-${process.pid}`;
    writeFileSync(temporary, JSON.stringify({
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    }), { mode: 0o600 });
    renameSync(temporary, this.filePath);
  }

  private async run(): Promise<void> {
    this.status = { ...this.status, state: 'scanning', total: 0, completed: 0, currentFile: null, error: null };
    try {
      const candidates = await scanHiDriveIndexCandidates();
      const toIndex = candidates.filter(({ file, signature }) => this.cache.documents[file.id]?.signature !== signature);
      const currentIds = new Set(candidates.map(({ file }) => file.id));
      for (const id of Object.keys(this.cache.documents)) {
        if (!currentIds.has(id)) delete this.cache.documents[id];
      }
      this.status.total = candidates.length;
      this.status.cached = candidates.length - toIndex.length;
      this.status.completed = this.status.cached;
      this.status.state = toIndex.length ? 'indexing' : 'idle';

      let processedSinceSave = 0;
      await indexHiDriveCandidates(toIndex, (completed, total, name) => {
        this.status.state = 'indexing';
        this.status.completed = this.status.cached + completed;
        this.status.total = candidates.length;
        this.status.currentFile = name;
      }, (candidate, result) => {
        if (result.document) {
          this.cache.documents[result.id] = { signature: candidate.signature, document: result.document };
        } else if (result.error) {
          console.error(`HiDrive indexing failed for ${candidate.file.name}: ${result.error}`);
        }
        processedSinceSave += 1;
        if (processedSinceSave >= 10) {
          this.persist();
          processedSinceSave = 0;
        }
      });
      const indexedDocuments = this.documents();
      if (config.mistralEnabled) {
        this.status.state = 'embedding';
        this.status.currentFile = null;
        await embedMissingChunks(indexedDocuments, (completed, total) => {
          this.status.completed = completed;
          this.status.total = total;
          this.persist();
        });
      }
      this.cache.completedAt = Date.now();
      this.persist();
      this.status.state = 'idle';
      this.status.currentFile = null;
      this.status.lastCompletedAt = this.cache.completedAt;
      this.status.cached = Object.keys(this.cache.documents).length;
    } catch (error) {
      this.status.state = 'error';
      this.status.error = error instanceof Error ? error.message : 'HiDrive indexing failed.';
      console.error('Automatic HiDrive indexing failed:', error);
    }
  }
}
