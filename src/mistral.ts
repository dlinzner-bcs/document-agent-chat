import { config } from './config.js';
import type { ChatAnswer, DocumentChunk } from './types.js';
import { buildContext, toSources } from './retrieval.js';

interface MistralResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
  message?: string;
}

export async function suggestDocumentPlacement(
  text: string,
  folders: string[],
): Promise<{ folder: string; fileName: string; reason: string }> {
  if (!config.mistralEnabled) throw new Error('Mistral is required to classify scanned documents.');
  const response = await fetch('https://api.mistral.ai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.mistralApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.mistralModel,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'Choose the best existing folder from the provided list for a newly scanned document. Propose a concise descriptive .pdf filename, excluding path characters. Return JSON only: {"folder":"...","fileName":"...pdf","reason":"..."}. Never invent a folder outside the list. If uncertain, select the closest broad folder.',
        },
        {
          role: 'user',
          content: `Existing folders:\n${folders.join('\n')}\n\nOCR text:\n${text.slice(0, 12_000)}`,
        },
      ],
    }),
  });
  const body = await response.json() as MistralResponse;
  if (!response.ok) throw new Error(body.message ?? `Mistral classification failed with status ${response.status}`);
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new Error('Mistral returned no folder suggestion.');
  const parsed = JSON.parse(content) as { folder?: unknown; fileName?: unknown; reason?: unknown };
  if (typeof parsed.folder !== 'string' || typeof parsed.fileName !== 'string' || !folders.includes(parsed.folder)) {
    throw new Error('Mistral returned an invalid folder suggestion.');
  }
  return {
    folder: parsed.folder,
    fileName: parsed.fileName.replace(/[\\/:*?"<>|]/g, '-').replace(/\.pdf$/i, '').slice(0, 120) + '.pdf',
    reason: typeof parsed.reason === 'string' ? parsed.reason : '',
  };
}

export async function answerQuestion(
  question: string,
  retrieved: Array<{ chunk: DocumentChunk; score: number }>,
): Promise<ChatAnswer> {
  if (!config.mistralEnabled) throw new Error('Mistral is not configured. Add MISTRAL_API_KEY to .env and restart the service.');
  const context = buildContext(retrieved);
  const response = await fetch('https://api.mistral.ai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.mistralApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: config.mistralModel,
      temperature: 0.2,
      messages: [
        {
          role: 'system',
          content: 'You answer questions using only the supplied connected-document excerpts. Cite claims with [Source N]. If the excerpts do not contain the answer, say that clearly. Never invent details.',
        },
        {
          role: 'user',
          content: `Question:\n${question}\n\nDocument excerpts:\n${context}`,
        },
      ],
    }),
  });

  const body = await response.json() as MistralResponse;
  if (!response.ok) {
    throw new Error(body.message ?? `Mistral request failed with status ${response.status}`);
  }
  const answer = body.choices?.[0]?.message?.content;
  if (!answer) throw new Error('Mistral returned an empty response');
  return { answer, sources: toSources(retrieved) };
}
