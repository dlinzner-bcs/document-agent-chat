import { config } from './config.js';
import type { ChatAnswer, DocumentChunk } from './types.js';
import { buildContext, toSources } from './retrieval.js';

interface MistralResponse {
  choices?: Array<{ message?: { content?: string | null } }>;
  message?: string;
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
