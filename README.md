# Document Agent Chat

A small, privacy-conscious web app for asking questions across selected Google Drive documents with Mistral. Answers include links back to the source files. Google Drive is the first connector; the document model is kept separate so additional providers (including HighDrive) can be added without changing chat behavior.

## Features

- Google OAuth with read-only Drive access
- Camera/PDF scanning with local OCR, Mistral folder/name recommendations, and HiDrive upload
- HiDrive SFTP access using an OpenSSH private key
- Sync selected Google Docs, Sheets, Slides, PDFs, Markdown, CSV, and text files
- Session-scoped document indexing; no document database required for the MVP
- Standard RAG: cached Mistral embeddings, hybrid semantic/lexical retrieval, and citation-oriented answers
- 10 MB per-file and 20 files per-sync limits
- Responsive browser UI

## Requirements

- Node.js 20 or newer
- A Google Cloud project
- A Mistral API key

## Google Cloud setup

1. In the [Google Cloud Console](https://console.cloud.google.com/), create or choose a project.
2. Enable the **Google Drive API**.
3. Configure the OAuth consent screen. During development, add your Google account as a test user.
4. Create an **OAuth 2.0 Client ID** with application type **Web application**.
5. Add `http://localhost:3000/auth/google/callback` as an authorized redirect URI.
6. Keep Drive access read-only: the app requests only `drive.readonly`, plus OpenID email/profile scopes.

## HiDrive setup

1. In HiDrive's SSH/SFTP settings, register the public key corresponding to your private key. A local private key alone does not grant account access.
2. Set `HIDRIVE_USERNAME` and `HIDRIVE_KEY_PATH` in `.env`.
3. Set `HIDRIVE_HOST` to the host shown by your HiDrive account. The default is `sftp.hidrive.ionos.com`; older accounts may use `sftp.hidrive.strato.com`.
4. Optionally set `HIDRIVE_ROOT` to limit browsing to one folder.

The server reads the private key in place; it is not copied into the project or session. HiDrive browsing loads one directory at a time for quick responses, while a background startup job recursively indexes supported files up to 10 MB. Text PDFs use direct extraction; scanned/image PDFs fall back to local English/German OCR, up to 100 pages per document. Password-protected PDFs still require a password and malformed files may remain unreadable. The encrypted index cache stores chunk embeddings and skips unchanged files. `MISTRAL_API_KEY` is required for semantic embeddings and chat; without it, document extraction still runs and lexical retrieval is retained as a fallback. For safety, the default server bind address is `127.0.0.1`.

## Run locally

```bash
cp .env.example .env
# Fill in a Mistral API key and long random SESSION_SECRET. Google credentials are optional if only HiDrive is used.
npm install
npm run dev
```

Open `http://localhost:3000`, connect Google Drive, choose **Add Drive documents**, and ask a question after syncing files.

To generate a session secret:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

## Commands

```bash
npm run dev     # development server with reload
npm run check   # TypeScript build and tests
npm run build   # compile to dist/
npm start       # run compiled server
```

## Scan a document from your phone

Choose **Scan document**, capture or select up to 10 pages, and let the Mac OCR them locally. The recognized text is sent to Mistral, which recommends an existing HiDrive folder and descriptive PDF name. Review or change both values before **Save to HiDrive**. The generated PDF remains local until you confirm the upload. Pending scans expire after 30 minutes.

## How it works

1. The server performs the OAuth authorization-code flow and stores Google tokens in an `express-session` server-side session.
2. For Google, sync exports supported Google-native files and downloads PDFs/text through Drive's API. For HiDrive, it downloads supported files over SFTP using the server-configured key.
3. Files are split into overlapping sections and kept only in the current server-side session.
4. HiDrive is scanned automatically at startup and on a configurable interval. Mistral embeddings are cached with each changed chunk; unchanged files are skipped.
5. A question is embedded and retrieved with hybrid semantic plus lexical ranking. Relevant excerpts are sent to the configured Mistral chat model with an instruction to cite and avoid invention.
5. The response UI displays links to the Drive files used by the answer.

## Host it privately for your phone

The deployment is designed for a Mac reached through Tailscale, rather than a port-forwarded public website.

1. Generate and keep a strong, unique `APP_ACCESS_PASSWORD` in `.env`. A password gate runs before Google or HiDrive data is exposed.
2. Keep `SESSION_SECRET` stable. Sessions, OAuth tokens, and indexed sections are encrypted with AES-256-GCM under `~/.document-agent-chat/sessions.enc` and survive app restarts.
3. Run `npm run service:install`. This builds the app and installs a macOS LaunchAgent that starts at login, restarts if it stops, and logs under `~/.document-agent-chat/`.
4. Install and sign in to Tailscale on both the Mac and phone. Enable Tailscale HTTPS, then run:

   ```bash
   tailscale serve --bg https / http://127.0.0.1:3000
   ```

5. Set `APP_URL` to the shown `https://<machine>.<tailnet>.ts.net` address. If using Google OAuth, set `GOOGLE_REDIRECT_URI` to that address plus `/auth/google/callback` and register the same URI in Google Cloud.
6. Open the Tailscale HTTPS address on the phone, install it to the home screen if desired, and sign in with `APP_ACCESS_PASSWORD`.

The server only listens on `127.0.0.1`; Tailscale Serve provides the encrypted tailnet-facing endpoint. Do not change `APP_HOST` to `0.0.0.0` or forward port 3000 on your router. Remove the service with `npm run service:uninstall`.

This is a private web application and does not integrate with the consumer Mistral/Le Chat mobile app. It calls the Mistral API and provides its own phone-friendly chat interface.

## Production notes

The app now has an application password, encrypted disk sessions, encrypted HTTPS through the recommended Tailscale setup, request rate limits, and a macOS restart service. Before using it across a larger organization, add centralized identity/MFA, durable backups, audit logging, and monitoring, and keep Tailscale access controls restricted to trusted devices.

Only the 100 most recently modified supported Google files are listed. HiDrive displays one browsed directory at a time. Document files are not uploaded elsewhere; selected text excerpts are sent to Mistral when a question is asked.
