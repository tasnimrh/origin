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
    /** Whether the successful request pinned temperature to 0. */
    temperatureZero: boolean;
  } | null;
  /** Requests that were refused before one succeeded. */
  refused: Array<{ temperatureZero: boolean; error: ReturnType<typeof describeError> }>;
}

const PROMPT =
  'Two pull requests may have introduced a divide-by-zero bug. ' +
  'PR 12 changed "return b === 0 ? NaN : a / b;" to "return a / b;". ' +
  'PR 15 renamed the file. Answer with the PR number only.';

/**
 * The model is configuration, not code: an explicit request wins, then the
 * ORIGIN_LLM_MODEL variable, then whatever the platform lists first as active.
 */
function pickModel(models: Array<{ model: string; status: string }>, wanted?: string): string | null {
  const active = models.filter((m) => m.status === 'active').map((m) => m.model);
  for (const candidate of [wanted, process.env.ORIGIN_LLM_MODEL]) {
    if (candidate && active.includes(candidate)) return candidate;
  }
  return active[0] ?? null;
}

export async function runLlmExperiment(wantedModel?: string, listOnly = false): Promise<LlmEvidence> {
  const evidence: LlmEvidence = {
    schema: 'origin.spike.llm/1',
    ranAt: new Date().toISOString(),
    models: null,
    listMs: null,
    call: null,
    refused: [],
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
  if (!model || listOnly) return evidence;

  // A deterministic re-rank wants temperature 0, but some models reject the
  // parameter outright, so fall back to the model default and record which worked.
  for (const temperatureZero of [true, false]) {
    try {
      const { ms, value } = await timed(() =>
        chat({
          model,
          messages: [
            { role: 'system', content: 'You rank candidate bug-introducing pull requests. Be terse.' },
            { role: 'user', content: PROMPT },
          ],
          ...(temperatureZero ? { temperature: 0 } : {}),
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
        temperatureZero,
      };
      break;
    } catch (error) {
      evidence.refused.push({ temperatureZero, error: describeError(error) });
    }
  }
  return evidence;
}
