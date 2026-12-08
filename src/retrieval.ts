import type { DocumentChunk, IndexedDocument, ChatSource } from './types.js';
import { cosineSimilarity, embedQuery } from './embeddings.js';

const WORD_PATTERN = /[\p{L}\p{N}]+/gu;

function words(value: string): string[] {
  return value.toLocaleLowerCase().match(WORD_PATTERN) ?? [];
}

export function chunkText(
  file: Omit<IndexedDocument, 'chunks'>,
  text: string,
  targetSize = 1_800,
  overlap = 200,
): DocumentChunk[] {
  const clean = text.replace(/\r/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) return [];

  const chunks: DocumentChunk[] = [];
  let start = 0;
  let index = 0;
  while (start < clean.length) {
    let end = Math.min(start + targetSize, clean.length);
    if (end < clean.length) {
      const boundary = clean.lastIndexOf('\n\n', end);
      if (boundary > start + targetSize / 2) end = boundary;
    }
    const content = clean.slice(start, end).trim();
    if (content) {
      chunks.push({
        id: `${file.id}:${index}`,
        fileId: file.id,
        fileName: file.name,
        webViewLink: file.webViewLink,
        text: content,
        index,
        tokenEstimate: Math.ceil(content.length / 4),
      });
      index += 1;
    }
    if (end === clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

function score(queryWords: string[], content: string): number {
  const documentWords = words(content);
  if (!documentWords.length) return 0;
  const frequencies = new Map<string, number>();
  for (const word of documentWords) frequencies.set(word, (frequencies.get(word) ?? 0) + 1);
  let result = 0;
  for (const word of new Set(queryWords)) {
    const frequency = frequencies.get(word) ?? 0;
    if (frequency) result += 1 + Math.log(frequency) + Math.min(word.length / 10, 1);
  }
  return result / Math.sqrt(documentWords.length / 100);
}

export function retrieve(
  question: string,
  documents: IndexedDocument[],
  limit = 6,
): Array<{ chunk: DocumentChunk; score: number }> {
  const queryWords = words(question).filter((word) => word.length > 1);
  return documents
    .flatMap((document) => document.chunks)
    .map((chunk) => ({ chunk, score: score(queryWords, chunk.text) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export async function retrieveSemantic(
  question: string,
  documents: IndexedDocument[],
  limit = 8,
): Promise<Array<{ chunk: DocumentChunk; score: number }>> {
  const lexical = retrieve(question, documents, Math.max(limit * 3, 20));
  const embeddedChunks = documents
    .flatMap((document) => document.chunks)
    .filter((chunk) => chunk.embedding?.length);
  if (!embeddedChunks.length) return lexical.slice(0, limit);

  const queryEmbedding = await embedQuery(question);
  const semantic = embeddedChunks
    .map((chunk) => ({ chunk, score: cosineSimilarity(queryEmbedding, chunk.embedding!) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.max(limit * 3, 20));

  const rankings = new Map<string, { chunk: DocumentChunk; score: number }>();
  semantic.forEach(({ chunk }, index) => {
    rankings.set(chunk.id, { chunk, score: 1 / (60 + index + 1) });
  });
  lexical.forEach(({ chunk }, index) => {
    const current = rankings.get(chunk.id);
    rankings.set(chunk.id, { chunk, score: (current?.score ?? 0) + 1 / (60 + index + 1) });
  });
  return [...rankings.values()].sort((a, b) => b.score - a.score).slice(0, limit);
}

export function toSources(entries: Array<{ chunk: DocumentChunk }>): ChatSource[] {
  return entries.map(({ chunk }) => ({
    id: chunk.id,
    fileId: chunk.fileId,
    fileName: chunk.fileName,
    webViewLink: chunk.webViewLink,
    excerpt: chunk.text.slice(0, 260),
  }));
}

export function buildContext(entries: Array<{ chunk: DocumentChunk }>): string {
  return entries
    .map(({ chunk }, index) => `[Source ${index + 1}: ${chunk.fileName}]\n${chunk.text}`)
    .join('\n\n');
}
