import { chat, list } from '@forge/llm';
import { describeError, timed } from './measure';

export interface LlmEvidence {
  schema: 'origin.spike.llm/1';
  ranAt: string;
  models: Array<{ model: string; status: string }> | null;
  listMs: number | null;
  listError?: ReturnType<typeof describeError>;
  call: {
    model: string;
    ms: number;
    finishReason: string | null;
    reply: string | null;
    usage: { inputTokens: number | null; outputTokens: number | null; totalTokens: number | null };
  } | null;
  callError?: ReturnType<typeof describeError>;
}

const PROMPT =
  'Two pull requests may have introduced a divide-by-zero bug. ' +
  'PR 12 changed "return b === 0 ? NaN : a / b;" to "return a / b;". ' +
  'PR 15 renamed the file. Answer with the PR number only.';

/** Cheapest tier first: re-ranking a handful of candidates does not need a large model. */
function pickModel(models: Array<{ model: string; status: string }>, wanted?: string): string | null {
  const active = models.filter((m) => m.status === 'active').map((m) => m.model);
  if (wanted && active.includes(wanted)) return wanted;
  return (
    active.find((m) => /haiku/i.test(m)) ?? active.find((m) => /sonnet/i.test(m)) ?? active[0] ?? null
  );
}

export async function runLlmExperiment(wantedModel?: string): Promise<LlmEvidence> {
  const evidence: LlmEvidence = {
    schema: 'origin.spike.llm/1',
    ranAt: new Date().toISOString(),
    models: null,
    listMs: null,
    call: null,
  };

  let model: string | null = wantedModel ?? null;
  try {
    const { ms, value } = await timed(() => list());
    evidence.listMs = ms;
    evidence.models = value.models.map((m) => ({ model: m.model, status: m.status }));
    model = pickModel(evidence.models, wantedModel);
  } catch (error) {
    evidence.listError = describeError(error);
  }
  if (!model) return evidence;

  try {
    const { ms, value } = await timed(() =>
      chat({
        model,
        messages: [
          { role: 'system', content: 'You rank candidate bug-introducing pull requests. Be terse.' },
          { role: 'user', content: PROMPT },
        ],
        temperature: 0,
        max_completion_tokens: 32,
      }),
    );
    const choice = value.choices[0];
    const content = choice?.message.content;
    const reply =
      typeof content === 'string' ? content : Array.isArray(content) ? content.map((part) => part.text).join('') : null;
    evidence.call = {
      model,
      ms,
      finishReason: choice?.finish_reason ?? null,
      reply: reply === null ? null : reply.slice(0, 200),
      usage: {
        inputTokens: value.usage?.input_tokens ?? null,
        outputTokens: value.usage?.output_tokens ?? null,
        totalTokens: value.usage?.total_tokens ?? null,
      },
    };
  } catch (error) {
    evidence.callError = describeError(error);
  }
  return evidence;
}
