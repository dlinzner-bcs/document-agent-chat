import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import session from 'express-session';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import {
  authorizationUrl,
  exchangeCode,
  getGoogleEmail,
  indexDriveFile,
  listDriveFiles,
} from './google.js';
import { getHiDriveFile, indexHiDriveFile, listHiDriveDirectory, testHiDriveConnection } from './hidrive.js';
import { answerQuestion } from './mistral.js';
import { retrieveSemantic } from './retrieval.js';
import type { IndexedDocument } from './types.js';
import { EncryptedSessionStore } from './session-store.js';
import { HiDriveIndexer } from './hidrive-indexer.js';

const app = express();
const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const publicDirectory = path.resolve(currentDirectory, '../public');
const hidriveIndexer = config.hidriveEnabled && config.hidriveAutoIndex ? new HiDriveIndexer() : null;

app.disable('x-powered-by');
app.use((_request, response, next) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'same-origin');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'");
  next();
});
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use('/api', rateLimit({ windowMs: 60_000, limit: 180, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use(session({
  name: 'document_chat_session',
  secret: config.sessionSecret,
  store: new EncryptedSessionStore(config.sessionStorePath, config.sessionSecret),
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: 'auto',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  },
}));
app.use((request, _response, next) => {
  request.session.documents ??= {};
  next();
});

const loginLimiter = rateLimit({ windowMs: 15 * 60_000, limit: 8, skipSuccessfulRequests: true, standardHeaders: true, legacyHeaders: false });

function passwordMatches(candidate: string, expected: string): boolean {
  const candidateHash = crypto.createHash('sha256').update(candidate).digest();
  const expectedHash = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(candidateHash, expectedHash);
}

app.post('/api/access/login', loginLimiter, (request, response) => {
  const password = request.body?.password;
  if (typeof password !== 'string' || password.length > 512 || !passwordMatches(password, config.accessPassword)) {
    response.status(401).json({ error: 'Incorrect access password.' });
    return;
  }
  request.session.regenerate((regenerateError) => {
    if (regenerateError) return response.status(500).json({ error: 'Could not create a secure session.' });
    request.session.appAuthenticated = true;
    request.session.documents = {};
    response.json({ ok: true });
  });
});

app.use((request, response, next) => {
  if (request.session.appAuthenticated) return next();
  if (request.path === '/login.html' || request.path === '/login.js' || request.path === '/styles.css') return next();
  if (request.path.startsWith('/api/')) {
    response.status(401).json({ error: 'Sign in to access this document server.' });
    return;
  }
  response.redirect('/login.html');
});

function requireGoogle(request: express.Request, response: express.Response, next: express.NextFunction) {
  if (!config.googleEnabled) {
    response.status(503).json({ error: 'Google Drive is not configured on this server.' });
    return;
  }
  if (!request.session.googleTokens?.access_token) {
    response.status(401).json({ error: 'Connect Google Drive first.' });
    return;
  }
  next();
}

app.get('/auth/google', (request, response) => {
  if (!config.googleEnabled) {
    response.status(503).send('Google Drive is not configured on this server.');
    return;
  }
  const state = crypto.randomBytes(24).toString('hex');
  request.session.oauthState = state;
  response.redirect(authorizationUrl(state));
});

app.get('/auth/google/callback', async (request, response, next) => {
  try {
    const state = typeof request.query.state === 'string' ? request.query.state : '';
    const code = typeof request.query.code === 'string' ? request.query.code : '';
    if (!state || !code || state !== request.session.oauthState) {
      throw new Error('The Google sign-in request could not be verified. Please try again.');
    }
    delete request.session.oauthState;
    const tokens = await exchangeCode(code);
    request.session.googleTokens = tokens;
    request.session.googleEmail = await getGoogleEmail(tokens);
    response.redirect('/');
  } catch (error) {
    next(error);
  }
});

app.post('/auth/logout', (request, response, next) => {
  request.session.destroy((error) => {
    if (error) return next(error);
    response.json({ ok: true });
  });
});

app.get('/api/session', (request, response) => {
  const documents = Object.values(request.session.documents ?? {}) as IndexedDocument[];
  response.json({
    connected: Boolean(request.session.googleTokens?.access_token),
    email: request.session.googleEmail ?? null,
    googleConfigured: config.googleEnabled,
    hidriveConfigured: config.hidriveEnabled,
    mistralConfigured: config.mistralEnabled,
    index: hidriveIndexer?.getStatus() ?? null,
    documents: documents.map(({ id, name, mimeType, modifiedTime, webViewLink, chunks, provider, sourcePath }) => ({
      id, name, mimeType, modifiedTime, webViewLink, chunks: chunks.length, provider, sourcePath,
    })),
  });
});

app.get('/api/files', requireGoogle, async (request, response, next) => {
  try {
    response.json({ files: await listDriveFiles(request.session.googleTokens!) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/documents/sync', requireGoogle, async (request, response, next) => {
  try {
    const ids = request.body?.fileIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 20
      || ids.some((id) => typeof id !== 'string' || id.length > 200)) {
      response.status(400).json({ error: 'Select between 1 and 20 files to sync.' });
      return;
    }
    const available = await listDriveFiles(request.session.googleTokens!);
    const selected = available.filter((file) => ids.includes(file.id));
    if (!selected.length) {
      response.status(400).json({ error: 'None of the selected files are available in your Drive.' });
      return;
    }
    const results = await Promise.allSettled(selected.map((file) => indexDriveFile(request.session.googleTokens!, file)));
    const errors: string[] = [];
    results.forEach((result) => {
      if (result.status === 'fulfilled') request.session.documents![result.value.id] = result.value;
      else errors.push(result.reason instanceof Error ? result.reason.message : 'A file could not be indexed.');
    });
    response.json({
      indexed: results.filter((result) => result.status === 'fulfilled').length,
      errors,
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/hidrive/status', async (_request, response, next) => {
  try {
    if (!config.hidriveEnabled) {
      response.json({ configured: false, connected: false });
      return;
    }
    await testHiDriveConnection();
    response.json({ configured: true, connected: true });
  } catch (error) {
    next(error);
  }
});

app.get('/api/hidrive/index', (_request, response) => {
  response.json(hidriveIndexer?.getStatus() ?? { state: 'disabled', documentCount: 0 });
});

app.post('/api/hidrive/index/refresh', (_request, response) => {
  if (!hidriveIndexer) {
    response.status(503).json({ error: 'Automatic HiDrive indexing is disabled.' });
    return;
  }
  hidriveIndexer.start();
  response.json(hidriveIndexer.getStatus());
});

app.get('/api/hidrive/files', async (request, response, next) => {
  try {
    const directory = typeof request.query.path === 'string' ? request.query.path : undefined;
    response.json(await listHiDriveDirectory(directory));
  } catch (error) {
    next(error);
  }
});

app.post('/api/hidrive/documents/sync', async (request, response, next) => {
  try {
    const ids = request.body?.fileIds;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 20
      || ids.some((id) => typeof id !== 'string' || id.length > 1_024)) {
      response.status(400).json({ error: 'Select between 1 and 20 HiDrive files to sync.' });
      return;
    }
    let indexed = 0;
    const errors: string[] = [];
    for (const id of ids as string[]) {
      try {
        const file = await getHiDriveFile(id);
        const document = await indexHiDriveFile(file);
        request.session.documents![document.id] = document;
        indexed += 1;
      } catch (error) {
        errors.push(error instanceof Error ? error.message : 'A HiDrive file could not be indexed.');
      }
    }
    response.json({ indexed, errors });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/documents/:id', (request, response) => {
  delete request.session.documents![request.params.id];
  response.status(204).end();
});

app.post('/api/chat', async (request, response, next) => {
  try {
    const question = request.body?.question;
    if (typeof question !== 'string' || !question.trim() || question.length > 4_000) {
      response.status(400).json({ error: 'Enter a question between 1 and 4,000 characters.' });
      return;
    }
    const selectedDocuments = Object.values(request.session.documents ?? {}) as IndexedDocument[];
    const cachedDocuments = hidriveIndexer?.documents() ?? [];
    const cachedIds = new Set(cachedDocuments.map((document) => document.id));
    const documents = [...cachedDocuments, ...selectedDocuments.filter((document) => !cachedIds.has(document.id))];
    if (!documents.length) {
      response.status(400).json({ error: 'Sync at least one document before asking a question.' });
      return;
    }
    const matches = await retrieveSemantic(question, documents);
    if (!matches.length) {
      response.json({ answer: 'I could not find relevant information in the documents you have synced.', sources: [] });
      return;
    }
    response.json(await answerQuestion(question.trim(), matches));
  } catch (error) {
    next(error);
  }
});

app.use(express.static(publicDirectory));
app.get('*', (_request, response) => response.sendFile(path.join(publicDirectory, 'index.html')));

app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
  console.error(error);
  const message = error instanceof Error ? error.message : 'Unexpected server error.';
  response.status(500).json({ error: message });
});

if (hidriveIndexer) {
  hidriveIndexer.start();
  setInterval(() => hidriveIndexer.start(), config.hidriveIndexIntervalMinutes * 60_000).unref();
}

app.listen(config.port, config.host, () => {
  console.log(`Document Agent Chat is running at ${config.appUrl} (${config.host})`);
});
