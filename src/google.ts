import { google } from 'googleapis';
import pdf from 'pdf-parse';
import { config } from './config.js';
import { chunkText } from './retrieval.js';
import type { DriveFileSummary, GoogleTokens, IndexedDocument } from './types.js';

const SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/drive.readonly',
];
const MAX_FILE_BYTES = 10 * 1024 * 1024;

export const SUPPORTED_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/vnd.google-apps.document',
  'application/vnd.google-apps.spreadsheet',
  'application/vnd.google-apps.presentation',
]);

export function createOAuthClient(tokens?: GoogleTokens) {
  const client = new google.auth.OAuth2(
    config.googleClientId,
    config.googleClientSecret,
    config.googleRedirectUri,
  );
  if (tokens) client.setCredentials(tokens);
  return client;
}

export function authorizationUrl(state: string): string {
  return createOAuthClient().generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: true,
    scope: SCOPES,
    state,
  });
}

export async function exchangeCode(code: string): Promise<GoogleTokens> {
  const { tokens } = await createOAuthClient().getToken(code);
  return {
    access_token: tokens.access_token ?? undefined,
    refresh_token: tokens.refresh_token ?? undefined,
    scope: tokens.scope ?? undefined,
    token_type: tokens.token_type ?? undefined,
    expiry_date: tokens.expiry_date ?? undefined,
  };
}

export async function getGoogleEmail(tokens: GoogleTokens): Promise<string> {
  const oauth2 = google.oauth2({ version: 'v2', auth: createOAuthClient(tokens) });
  const profile = await oauth2.userinfo.get();
  return profile.data.email ?? 'Google account';
}

export async function listDriveFiles(tokens: GoogleTokens): Promise<DriveFileSummary[]> {
  const drive = google.drive({ version: 'v3', auth: createOAuthClient(tokens) });
  const mimeTypes = [...SUPPORTED_MIME_TYPES].map((value) => `mimeType = '${value}'`).join(' or ');
  const result = await drive.files.list({
    q: `trashed = false and (${mimeTypes})`,
    fields: 'files(id,name,mimeType,modifiedTime,webViewLink)',
    orderBy: 'modifiedTime desc',
    pageSize: 100,
  });

  return (result.data.files ?? []).flatMap((file) => {
    if (!file.id || !file.name || !file.mimeType) return [];
    return [{
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      modifiedTime: file.modifiedTime ?? '',
      webViewLink: file.webViewLink ?? `https://drive.google.com/file/d/${file.id}/view`,
      provider: 'google',
    }];
  });
}

async function extractText(
  tokens: GoogleTokens,
  file: DriveFileSummary,
): Promise<string> {
  const drive = google.drive({ version: 'v3', auth: createOAuthClient(tokens) });
  let responseBody: unknown;

  if (file.mimeType === 'application/vnd.google-apps.document'
    || file.mimeType === 'application/vnd.google-apps.presentation') {
    const exported = await drive.files.export(
      { fileId: file.id, mimeType: 'text/plain' },
      { responseType: 'arraybuffer' },
    );
    responseBody = exported.data;
  } else if (file.mimeType === 'application/vnd.google-apps.spreadsheet') {
    const exported = await drive.files.export(
      { fileId: file.id, mimeType: 'text/csv' },
      { responseType: 'arraybuffer' },
    );
    responseBody = exported.data;
  } else {
    const downloaded = await drive.files.get(
      { fileId: file.id, alt: 'media' },
      { responseType: 'arraybuffer' },
    );
    responseBody = downloaded.data;
  }

  const buffer = Buffer.from(responseBody as ArrayBuffer);
  if (buffer.byteLength > MAX_FILE_BYTES) {
    throw new Error(`“${file.name}” is larger than the 10 MB limit.`);
  }
  if (file.mimeType === 'application/pdf') {
    const parsed = await pdf(buffer);
    return parsed.text;
  }
  return buffer.toString('utf8');
}

export async function indexDriveFile(
  tokens: GoogleTokens,
  file: DriveFileSummary,
): Promise<IndexedDocument> {
  if (!SUPPORTED_MIME_TYPES.has(file.mimeType)) {
    throw new Error(`“${file.name}” has an unsupported file type.`);
  }
  const text = await extractText(tokens, file);
  const chunks = chunkText(file, text);
  if (!chunks.length) throw new Error(`No readable text was found in “${file.name}”.`);
  return { ...file, chunks };
}
