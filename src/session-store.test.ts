import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type session from 'express-session';
import { EncryptedSessionStore } from './session-store.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function save(store: EncryptedSessionStore, id: string, value: session.SessionData): Promise<void> {
  return new Promise((resolve, reject) => store.set(id, value, (error) => error ? reject(error) : resolve()));
}

function get(store: EncryptedSessionStore, id: string): Promise<session.SessionData | null | undefined> {
  return new Promise((resolve, reject) => store.get(id, (error, value) => error ? reject(error) : resolve(value)));
}

describe('EncryptedSessionStore', () => {
  it('encrypts session data at rest and reloads it with the same secret', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'document-agent-'));
    directories.push(directory);
    const file = path.join(directory, 'sessions.enc');
    const original = new EncryptedSessionStore(file, 'test-encryption-secret');
    const data = {
      cookie: { expires: new Date(Date.now() + 60_000) },
      appAuthenticated: true,
      documents: {},
    } as session.SessionData;

    await save(original, 'session-id', data);
    expect(await get(original, 'session-id')).toMatchObject({ appAuthenticated: true });

    const disk = await readFile(file, 'utf8');
    expect(disk).not.toContain('session-id');
    const reloaded = new EncryptedSessionStore(file, 'test-encryption-secret');
    expect(await get(reloaded, 'session-id')).toMatchObject({ appAuthenticated: true });
  });

  it('rejects the store when the encryption secret changed', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'document-agent-'));
    directories.push(directory);
    const file = path.join(directory, 'sessions.enc');
    const original = new EncryptedSessionStore(file, 'secret-one');
    await save(original, 'session-id', {
      cookie: { expires: new Date(Date.now() + 60_000) },
      documents: {},
    } as session.SessionData);
    expect(() => new EncryptedSessionStore(file, 'secret-two')).toThrow(/SESSION_SECRET/);
  });
});
