import { readFile } from 'node:fs/promises';
import path from 'node:path';
import SftpClient from 'ssh2-sftp-client';
import { extractPdfText } from './pdf-text.js';
import { config } from './config.js';
import { chunkText } from './retrieval.js';
import type { DriveFileSummary, IndexedDocument } from './types.js';

const MAX_FILE_BYTES = 10 * 1024 * 1024;
const EXTENSIONS = new Set(['.pdf', '.txt', '.md', '.markdown', '.csv']);

export interface HiDriveFolder {
  id: string;
  name: string;
  kind: 'folder';
  sourcePath: string;
}

function requireHiDrive() {
  if (!config.hidriveEnabled) throw new Error('HiDrive is not configured on the server.');
}

async function withClient<T>(operation: (client: SftpClient) => Promise<T>): Promise<T> {
  requireHiDrive();
  const privateKey = await readFile(config.hidriveKeyPath);
  const client = new SftpClient();
  try {
    await client.connect({
      host: config.hidriveHost,
      port: config.hidrivePort,
      username: config.hidriveUsername,
      privateKey,
      readyTimeout: 15_000,
    });
    return await operation(client);
  } finally {
    await client.end().catch(() => undefined);
  }
}

function mimeType(filePath: string): string {
  if (filePath.toLocaleLowerCase().endsWith('.pdf')) return 'application/pdf';
  if (filePath.toLocaleLowerCase().endsWith('.csv')) return 'text/csv';
  if (/\.md|\.markdown$/i.test(filePath)) return 'text/markdown';
  return 'text/plain';
}

function toSummary(remotePath: string): DriveFileSummary {
  return {
    id: Buffer.from(remotePath).toString('base64url'),
    name: path.posix.basename(remotePath),
    mimeType: mimeType(remotePath),
    modifiedTime: '',
    webViewLink: '',
    provider: 'hidrive',
    sourcePath: remotePath,
  };
}

export async function testHiDriveConnection(): Promise<void> {
  await withClient(async (client) => {
    await client.stat(config.hidriveRoot);
  });
}

function resolveRemotePath(candidate: string): string {
  const root = path.posix.resolve(config.hidriveRoot);
  const requested = path.posix.resolve(root, candidate);
  const insideRoot = root === '/' || requested === root || requested.startsWith(`${root}/`);
  if (!insideRoot) {
    throw new Error('That HiDrive path is outside the configured root.');
  }
  return requested;
}

export function decodeHiDriveId(id: string): string {
  let decoded: string;
  try {
    decoded = Buffer.from(id, 'base64url').toString('utf8');
  } catch {
    throw new Error('Invalid HiDrive file identifier.');
  }
  return resolveRemotePath(decoded);
}

export async function listHiDriveDirectory(directory?: string): Promise<{
  path: string;
  parentPath: string | null;
  files: DriveFileSummary[];
  folders: HiDriveFolder[];
}> {
  const root = path.posix.resolve(config.hidriveRoot);
  const resolved = directory ? resolveRemotePath(directory) : root;
  return withClient(async (client) => {
    const entries = await client.list(resolved);
    const files: DriveFileSummary[] = [];
    const folders: HiDriveFolder[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.' || entry.name === '..') continue;
      const remotePath = path.posix.join(resolved, entry.name);
      if (entry.type === 'd') {
        folders.push({
          id: Buffer.from(remotePath).toString('base64url'),
          name: entry.name,
          kind: 'folder',
          sourcePath: remotePath,
        });
      } else if (entry.type === '-' && entry.size <= MAX_FILE_BYTES
        && EXTENSIONS.has(path.posix.extname(entry.name).toLocaleLowerCase())) {
        files.push(toSummary(remotePath));
      }
    }
    return {
      path: resolved,
      parentPath: resolved === root ? null : path.posix.dirname(resolved),
      files,
      folders,
    };
  });
}

export async function getHiDriveFile(id: string): Promise<DriveFileSummary> {
  const remotePath = decodeHiDriveId(id);
  if (!EXTENSIONS.has(path.posix.extname(remotePath).toLocaleLowerCase())) {
    throw new Error('This HiDrive file type is not supported.');
  }
  const file = toSummary(remotePath);
  await withClient(async (client) => {
    const stats = await client.stat(remotePath);
    if (typeof stats.size === 'number' && stats.size > MAX_FILE_BYTES) {
      throw new Error(`“${file.name}” is larger than the 10 MB limit.`);
    }
  });
  return file;
}

async function indexFileWithClient(client: SftpClient, file: DriveFileSummary): Promise<IndexedDocument> {
  if (!file.sourcePath) throw new Error('The HiDrive file path is missing.');
  const stats = await client.stat(file.sourcePath);
  if (typeof stats.size === 'number' && stats.size > MAX_FILE_BYTES) {
    throw new Error(`“${file.name}” is larger than the 10 MB limit.`);
  }
  const data = await client.get(file.sourcePath) as Buffer;
  const text = file.mimeType === 'application/pdf'
    ? await extractPdfText(data)
    : data.toString('utf8');
  const chunks = chunkText(file, text);
  if (!chunks.length) throw new Error(`No readable text was found in “${file.name}”.`);
  return { ...file, chunks };
}

export async function uploadHiDriveFile(remotePath: string, data: Buffer): Promise<void> {
  const safePath = resolveRemotePath(remotePath);
  if (!EXTENSIONS.has(path.posix.extname(safePath).toLocaleLowerCase())) {
    throw new Error('HiDrive uploads must use a supported file type.');
  }
  await withClient(async (client) => {
    const exists = await client.exists(safePath);
    if (exists) throw new Error('A file with that name already exists. Choose another name.');
    await client.put(data, safePath);
  });
}

export async function indexHiDriveFile(file: DriveFileSummary): Promise<IndexedDocument> {
  return withClient((client) => indexFileWithClient(client, file));
}

export interface HiDriveIndexCandidate {
  file: DriveFileSummary;
  signature: string;
}

export async function scanHiDriveIndexCandidates(): Promise<HiDriveIndexCandidate[]> {
  return withClient(async (client) => {
    const candidates: HiDriveIndexCandidate[] = [];
    const root = path.posix.resolve(config.hidriveRoot);
    const walk = async (directory: string, depth: number): Promise<void> => {
      if (depth > 12) return;
      const entries = await client.list(directory);
      for (const entry of entries) {
        if (entry.name === '.' || entry.name === '..') continue;
        const remotePath = path.posix.join(directory, entry.name);
        if (entry.type === 'd') {
          await walk(remotePath, depth + 1);
        } else if (entry.type === '-' && entry.size <= MAX_FILE_BYTES
          && EXTENSIONS.has(path.posix.extname(entry.name).toLocaleLowerCase())) {
          candidates.push({
            file: toSummary(remotePath),
            signature: `${entry.size}:${entry.modifyTime ?? ''}`,
          });
        }
      }
    };
    await walk(root, 0);
    return candidates;
  });
}

export async function indexHiDriveCandidates(
  candidates: HiDriveIndexCandidate[],
  onProgress: (completed: number, total: number, name: string) => void,
  onResult?: (candidate: HiDriveIndexCandidate, result: { id: string; document?: IndexedDocument; error?: string }) => void,
): Promise<Array<{ id: string; document?: IndexedDocument; error?: string }>> {
  if (!candidates.length) return [];
  return withClient(async (client) => {
    const results: Array<{ id: string; document?: IndexedDocument; error?: string }> = [];
    let completed = 0;
    for (const candidate of candidates) {
      onProgress(completed, candidates.length, candidate.file.name);
      let result: { id: string; document?: IndexedDocument; error?: string };
      try {
        result = { id: candidate.file.id, document: await indexFileWithClient(client, candidate.file) };
      } catch (error) {
        result = { id: candidate.file.id, error: error instanceof Error ? error.message : 'Indexing failed.' };
      }
      results.push(result);
      onResult?.(candidate, result);
      completed += 1;
      onProgress(completed, candidates.length, candidate.file.name);
    }
    return results;
  });
}
