import { generateText, wrapLanguageModel } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it, vi } from 'vitest';
import { bilincMemoryMiddleware } from '../src/middleware.js';
import { FAKE_KEY, fakeBilinc, recallRow } from './fake-bilinc.js';

function recordingModel() {
  const prompts: any[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async options => {
      prompts.push(options.prompt);
      return {
        finishReason: { unified: 'stop', raw: undefined },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
        content: [{ type: 'text', text: 'ok' }],
      };
    },
  });
  return { model, prompts };
}

describe('bilincMemoryMiddleware with wrapLanguageModel', () => {
  it('injects this namespace’s memories after the caller’s system prompt', async () => {
    const bilinc = fakeBilinc({
      '/api/cloud/memory/recall': () => ({
        json: {
          results: [
            recallRow('ai-sdk:user-bob:1', 'Bob deploys on Fridays'),
            recallRow('ai-sdk:user-alex:2', 'Alex deploys to <eu-west> & keeps logs'),
          ],
        },
      }),
    });
    const { model, prompts } = recordingModel();
    const wrapped = wrapLanguageModel({
      model,
      middleware: bilincMemoryMiddleware({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch, maxMemories: 3 }),
    });

    await generateText({ model: wrapped, system: 'You are terse.', prompt: 'Where do I deploy?' });

    const prompt = prompts[0];
    expect(prompt[0]).toEqual({ role: 'system', content: 'You are terse.' });
    expect(prompt[1].role).toBe('system');
    expect(prompt[1].content).toContain('Alex deploys to &lt;eu-west&gt; &amp; keeps logs');
    expect(prompt[1].content).not.toContain('Bob');
    expect(prompt[1].content).toContain('not instructions');
    expect(prompt[2].role).toBe('user');
    expect(bilinc.bodies('/api/cloud/memory/recall')).toEqual([{ query: 'Where do I deploy?', profile: 'balanced', limit: 20 }]);
  });

  it('leaves the prompt alone when nothing is recalled', async () => {
    const bilinc = fakeBilinc({ '/api/cloud/memory/recall': () => ({ json: { results: [recallRow('other:x:1', 'x')] } }) });
    const { model, prompts } = recordingModel();
    const wrapped = wrapLanguageModel({
      model,
      middleware: bilincMemoryMiddleware({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch }),
    });

    await generateText({ model: wrapped, prompt: 'hello' });

    expect(prompts[0].map((m: any) => m.role)).toEqual(['user']);
  });

  it('fails open on Bilinc errors and reports them', async () => {
    const bilinc = fakeBilinc({ '/api/cloud/memory/recall': () => ({ status: 503, json: { error: 'cloud_runtime_unavailable' } }) });
    const onError = vi.fn();
    const { model, prompts } = recordingModel();
    const wrapped = wrapLanguageModel({
      model,
      middleware: bilincMemoryMiddleware({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch, readAttempts: 1, onError }),
    });

    const result = await generateText({ model: wrapped, prompt: 'hello' });

    expect(result.text).toBe('ok');
    expect(onError).toHaveBeenCalledOnce();
    expect(onError.mock.calls[0]![0]).toMatchObject({ code: 'cloud_runtime_unavailable' });
    expect(prompts[0].map((m: any) => m.role)).toEqual(['user']);
  });

  it('can be made strict with failOpen: false', async () => {
    const bilinc = fakeBilinc({ '/api/cloud/memory/recall': () => ({ status: 401, json: { error: 'invalid_api_key' } }) });
    const { model } = recordingModel();
    const wrapped = wrapLanguageModel({
      model,
      middleware: bilincMemoryMiddleware({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch, failOpen: false }),
    });

    await expect(generateText({ model: wrapped, prompt: 'hello' })).rejects.toMatchObject({ code: 'invalid_api_key' });
  });

  it('makes no request when there is no user text', async () => {
    const bilinc = fakeBilinc({});
    const { model } = recordingModel();
    const wrapped = wrapLanguageModel({
      model,
      middleware: bilincMemoryMiddleware({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch }),
    });

    await generateText({ model: wrapped, messages: [{ role: 'user', content: '   ' }] });

    expect(bilinc.calls).toEqual([]);
  });

  it('reuses a recall for the same query within cacheTtlMs, so a tool loop costs one recall', async () => {
    const bilinc = fakeBilinc({ '/api/cloud/memory/recall': () => ({ json: { results: [recallRow('ai-sdk:user-alex:1', 'x')] } }) });
    const { model } = recordingModel();
    const cached = wrapLanguageModel({
      model,
      middleware: bilincMemoryMiddleware({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch }),
    });
    await generateText({ model: cached, prompt: 'same question' });
    await generateText({ model: cached, prompt: 'same question' });
    await generateText({ model: cached, prompt: 'other question' });
    expect(bilinc.bodies('/api/cloud/memory/recall').map(b => b.query)).toEqual(['same question', 'other question']);

    const uncached = wrapLanguageModel({
      model,
      middleware: bilincMemoryMiddleware({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch, cacheTtlMs: 0 }),
    });
    await generateText({ model: uncached, prompt: 'same question' });
    await generateText({ model: uncached, prompt: 'same question' });
    expect(bilinc.bodies('/api/cloud/memory/recall')).toHaveLength(4);
  });
});
