import { describe, expect, it } from 'vitest';
import { buildContext, chunkText, retrieve } from './retrieval.js';
import { cosineSimilarity } from './embeddings.js';
import type { IndexedDocument } from './types.js';

const file = {
  id: 'roadmap',
  name: 'Product Roadmap',
  mimeType: 'application/vnd.google-apps.document',
  modifiedTime: '2026-01-01T00:00:00Z',
  webViewLink: 'https://drive.google.com/file/d/roadmap/view',
};

function document(text: string): IndexedDocument {
  return { ...file, chunks: chunkText(file, text) };
}

describe('chunkText', () => {
  it('normalizes empty text and returns paragraph-sized chunks with overlap', () => {
    expect(chunkText(file, '   ')).toEqual([]);
    const chunks = chunkText(file, `alpha beta\n\ngamma delta\n\nepsilon`, 18, 5);
    expect(chunks).toHaveLength(3);
    expect(chunks[0]?.text).toContain('alpha beta');
    expect(chunks[1]?.text).toContain('gamma');
    expect(chunks[1]?.text).toContain('beta');
    expect(chunks[0]?.id).toBe('roadmap:0');
  });
});

describe('semantic scoring', () => {
  it('compares normalized embedding directions', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
  });
});

describe('retrieve', () => {
  it('ranks the most relevant chunk and ignores unrelated documents', () => {
    const relevant = document('Launch date is October 15. The owner is the platform team.');
    const unrelated = { ...document('Quarterly finance includes revenue and operating costs.'), id: 'finance' };
    const results = retrieve('What is the launch date?', [relevant, unrelated]);
    expect(results[0]?.chunk.fileId).toBe('roadmap');
    expect(results).toHaveLength(1);
  });

  it('labels excerpts in context for citations', () => {
    const results = retrieve('launch', [document('The launch is scheduled for October.')]);
    expect(buildContext(results)).toMatch(/^\[Source 1: Product Roadmap\]/);
  });
});
