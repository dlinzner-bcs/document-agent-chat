import { config } from './config.js';
import type { DocumentChunk, IndexedDocument } from './types.js';

interface EmbeddingResponse {
  data?: Array<{ index: number; embedding: number[] }>;
  message?: string;
}

export async function embedTexts(texts: string[]): Promise<number[][]> {
  if (!texts.length) return [];
  if (!config.mistralEnabled) throw new Error('Mistral embeddings are unavailable until MISTRAL_API_KEY is configured.');
  const response = await fetch('https://api.mistral.ai/v1/embeddings', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.mistralApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ model: 'mistral-embed', input: texts }),
  });
  const body = await response.json() as EmbeddingResponse;
  if (!response.ok) throw new Error(body.message ?? `Embedding request failed with status ${response.status}`);
  const sorted = [...(body.data ?? [])].sort((a, b) => a.index - b.index);
  if (sorted.length !== texts.length) throw new Error('Mistral returned an incomplete embedding response.');
  return sorted.map(({ embedding }) => embedding);
}

export function cosineSimilarity(left: number[], right: number[]): number {
  if (left.length !== right.length || !left.length) return 0;
  let dot = 0;
  let leftMagnitude = 0;
  let rightMagnitude = 0;
  for (let index = 0; index < left.length; index += 1) {
    dot += left[index]! * right[index]!;
    leftMagnitude += left[index]! ** 2;
    rightMagnitude += right[index]! ** 2;
  }
  const denominator = Math.sqrt(leftMagnitude) * Math.sqrt(rightMagnitude);
  return denominator ? dot / denominator : 0;
}

export async function embedMissingChunks(
  documents: IndexedDocument[],
  onProgress?: (completed: number, total: number) => void,
): Promise<number> {
  const missing = documents.flatMap((document) => document.chunks.filter((chunk) => !chunk.embedding));
  if (!missing.length) return 0;
  let completed = 0;
  for (let offset = 0; offset < missing.length; offset += 32) {
    const batch = missing.slice(offset, offset + 32);
    const vectors = await embedTexts(batch.map((chunk) => chunk.text));
    batch.forEach((chunk, index) => { chunk.embedding = vectors[index]; });
    completed += batch.length;
    onProgress?.(completed, missing.length);
  }
  return completed;
}

export async function embedQuery(question: string): Promise<number[]> {
  const [vector] = await embedTexts([question]);
  if (!vector) throw new Error('Mistral returned no query embedding.');
  return vector;
}
