export interface DriveFileSummary {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  webViewLink: string;
  provider?: 'google' | 'hidrive';
  sourcePath?: string;
}

export interface DocumentChunk {
  id: string;
  fileId: string;
  fileName: string;
  webViewLink: string;
  text: string;
  index: number;
  tokenEstimate: number;
  embedding?: number[];
}

export interface IndexedDocument extends DriveFileSummary {
  chunks: DocumentChunk[];
}

export interface ChatSource {
  id: string;
  fileId: string;
  fileName: string;
  webViewLink: string;
  excerpt: string;
}

export interface ChatAnswer {
  answer: string;
  sources: ChatSource[];
}

export interface GoogleTokens {
  access_token?: string;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
  expiry_date?: number;
}

declare module 'express-session' {
  interface SessionData {
    appAuthenticated?: boolean;
    oauthState?: string;
    googleTokens?: GoogleTokens;
    googleEmail?: string;
    documents: Record<string, IndexedDocument>;
  }
}
