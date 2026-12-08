import 'dotenv/config';

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  host: process.env.APP_HOST ?? '127.0.0.1',
  appUrl: process.env.APP_URL?.replace(/\/$/, '') ?? 'http://localhost:3000',
  sessionSecret: required('SESSION_SECRET'),
  accessPassword: required('APP_ACCESS_PASSWORD'),
  sessionStorePath: process.env.SESSION_STORE_PATH || `${process.env.HOME ?? '.'}/.document-agent-chat/sessions.enc`,
  googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
  googleEnabled: Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET),
  googleRedirectUri: process.env.GOOGLE_REDIRECT_URI ?? 'http://localhost:3000/auth/google/callback',
  mistralApiKey: process.env.MISTRAL_API_KEY ?? '',
  mistralEnabled: Boolean(process.env.MISTRAL_API_KEY),
  mistralModel: process.env.MISTRAL_MODEL ?? 'mistral-small-latest',
  hidriveHost: process.env.HIDRIVE_HOST ?? 'sftp.hidrive.ionos.com',
  hidrivePort: Number(process.env.HIDRIVE_PORT ?? 22),
  hidriveUsername: process.env.HIDRIVE_USERNAME ?? '',
  hidriveKeyPath: process.env.HIDRIVE_KEY_PATH ?? '',
  hidriveRoot: process.env.HIDRIVE_ROOT ?? '/',
  hidriveEnabled: Boolean(process.env.HIDRIVE_USERNAME && process.env.HIDRIVE_KEY_PATH),
  hidriveAutoIndex: process.env.HIDRIVE_AUTO_INDEX !== 'false',
  hidriveIndexPath: process.env.HIDRIVE_INDEX_PATH || `${process.env.HOME ?? '.'}/.document-agent-chat/hidrive-index.enc`,
  hidriveIndexIntervalMinutes: Math.max(5, Number(process.env.HIDRIVE_INDEX_INTERVAL_MINUTES ?? 60)),
};
