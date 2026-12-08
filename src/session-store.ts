import crypto from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import session from 'express-session';

interface EncryptedPayload {
  version: 1;
  iv: string;
  authTag: string;
  ciphertext: string;
}

interface StoredSession {
  expiresAt: number;
  data: session.SessionData;
}

type SessionRecord = Record<string, StoredSession>;

export class EncryptedSessionStore extends session.Store {
  private sessions: SessionRecord = {};
  private readonly key: Buffer;
  private readonly directory: string;
  private writing = Promise.resolve();

  constructor(private readonly filePath: string, secret: string) {
    super();
    this.key = crypto.createHash('sha256').update(secret).digest();
    this.directory = path.dirname(filePath);
    mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      const envelope = JSON.parse(readFileSync(this.filePath, 'utf8')) as EncryptedPayload;
      const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(envelope.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(envelope.authTag, 'base64'));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      this.sessions = JSON.parse(plaintext) as SessionRecord;
      const now = Date.now();
      for (const [id, stored] of Object.entries(this.sessions)) {
        if (stored.expiresAt <= now) delete this.sessions[id];
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new Error('Unable to decrypt the session store. Verify SESSION_SECRET has not changed.', { cause: error });
      }
    }
  }

  private schedulePersist(callback: (error?: unknown) => void): void {
    const snapshot = JSON.stringify(this.sessions);
    this.writing = this.writing
      .then(() => this.persist(snapshot))
      .then(() => callback())
      .catch((error) => callback(error));
  }

  private async persist(snapshot: string): Promise<void> {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
    const ciphertext = Buffer.concat([cipher.update(snapshot, 'utf8'), cipher.final()]);
    const envelope: EncryptedPayload = {
      version: 1,
      iv: iv.toString('base64'),
      authTag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
    const temporaryPath = `${this.filePath}.tmp-${process.pid}`;
    writeFileSync(temporaryPath, JSON.stringify(envelope), { mode: 0o600 });
    renameSync(temporaryPath, this.filePath);
  }

  get(sid: string, callback: (error: unknown, result?: session.SessionData | null) => void): void {
    const stored = this.sessions[sid];
    if (!stored || stored.expiresAt <= Date.now()) {
      callback(null, null);
      return;
    }
    callback(null, structuredClone(stored.data));
  }

  set(sid: string, value: session.SessionData, callback?: (error?: unknown) => void): void {
    const cookieExpiry = value.cookie.expires;
    const expiresAt = cookieExpiry instanceof Date ? cookieExpiry.getTime() : Date.now() + 24 * 60 * 60 * 1000;
    this.sessions[sid] = { expiresAt, data: structuredClone(value) };
    this.schedulePersist(callback ?? (() => undefined));
  }

  destroy(sid: string, callback?: (error?: unknown) => void): void {
    delete this.sessions[sid];
    this.schedulePersist(callback ?? (() => undefined));
  }

  touch(sid: string, value: session.SessionData, callback?: () => void): void {
    const stored = this.sessions[sid];
    if (stored) {
      const expires = value.cookie.expires;
      stored.expiresAt = expires instanceof Date ? expires.getTime() : Date.now() + 24 * 60 * 60 * 1000;
    }
    if (callback) callback();
  }
}
