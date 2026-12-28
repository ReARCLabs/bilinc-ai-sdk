import { generateText, stepCountIs, type ToolSet } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { bilincTools } from '../src/tools.js';
import { FAKE_KEY, fakeBilinc, recallRow } from './fake-bilinc.js';

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 1, text: 1, reasoning: undefined },
};

const call = (name: string, input: unknown) => ({
  finishReason: { unified: 'tool-calls' as const, raw: undefined },
  usage,
  warnings: [],
  content: [{ type: 'tool-call' as const, toolCallId: `call-${name}`, toolName: name, input: JSON.stringify(input) }],
});
const text = (value: string) => ({
  finishReason: { unified: 'stop' as const, raw: undefined },
  usage,
  warnings: [],
  content: [{ type: 'text' as const, text: value }],
});

/** Runs the real AI SDK tool loop with a scripted model; returns the tool results it produced. */
async function runToolLoop(tools: ToolSet, script: any[]) {
  let step = 0;
  const model = new MockLanguageModelV4({ doGenerate: async () => script[step++] });
  const result = await generateText({ model, tools, prompt: 'go', stopWhen: stepCountIs(script.length) });
  return result.steps.flatMap(s => s.toolResults);
}

describe('bilincTools in the AI SDK tool loop', () => {
  it('searchMemories returns only this namespace', async () => {
    const bilinc = fakeBilinc({
      '/api/cloud/memory/recall': () => ({
        json: {
          results: [
            recallRow('ai-sdk:user-bob:1', 'Bob uses Emacs', 0.9),
            recallRow('ai-sdk:user-alex:2', 'Alex uses Neovim', 0.8),
            recallRow('ai-sdk:user-alex-x:3', 'prefix lookalike', 0.7),
            recallRow('ai-sdk:user-alex:4', { theme: 'dark' }, 0.6),
          ],
        },
      }),
    });
    const tools = bilincTools({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch });

    const [result] = await runToolLoop(tools, [call('searchMemories', { query: 'editor?', limit: 3 }), text('done')]);

    expect(result!.output).toEqual({
      memories: [
        { key: 'ai-sdk:user-alex:2', content: 'Alex uses Neovim', score: 0.8, entryVersion: 'v1_' + '0'.repeat(32), updatedAt: 1790000000 },
        { key: 'ai-sdk:user-alex:4', content: '{"theme":"dark"}', score: 0.6, entryVersion: 'v1_' + '0'.repeat(32), updatedAt: 1790000000 },
      ],
    });
    expect(bilinc.bodies('/api/cloud/memory/recall')).toEqual([{ query: 'editor?', profile: 'balanced', limit: 20 }]);
  });

  it('addMemory writes one content-keyed, idempotent entry', async () => {
    const bilinc = fakeBilinc({ '/api/cloud/memory/commit': () => ({ json: { entryVersion: 'v1_new' } }) });
    const tools = bilincTools({
      namespace: 'user-alex',
      apiKey: FAKE_KEY,
      fetch: bilinc.fetch,
      metadata: { app: 'demo' },
      importance: 0.8,
    });

    const results = await runToolLoop(tools, [
      call('addMemory', { content: '  Alex prefers dark mode ' }),
      call('addMemory', { content: 'Alex prefers dark mode' }),
      text('saved'),
    ]);

    const [first, second] = bilinc.calls;
    expect(first!.body).toMatchObject({
      value: 'Alex prefers dark mode',
      memoryType: 'semantic',
      importance: 0.8,
      metadata: { app: 'demo', namespace: 'user-alex', integration: 'bilinc-ai-sdk' },
      source: 'ai-sdk',
    });
    expect(first!.body.key).toMatch(/^ai-sdk:user-alex:[0-9a-f]{32}$/);
    expect(second!.body.key).toBe(first!.body.key);
    // No content-derived idempotency key: a re-save after a forget or rollback must really write.
    expect(first!.headers['Idempotency-Key']).toBeUndefined();
    expect(results[0]!.output).toEqual({ saved: true, key: first!.body.key, entryVersion: 'v1_new' });
  });

  it('reports Bilinc refusals to the model instead of failing the call', async () => {
    const bilinc = fakeBilinc({
      '/api/cloud/memory/commit': () => ({ status: 422, json: { error: 'secret_detected' } }),
      '/api/cloud/memory/recall': () => ({ status: 401, json: { error: 'invalid_api_key' } }),
    });
    const tools = bilincTools({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch });

    const results = await runToolLoop(tools, [
      call('addMemory', { content: 'my token is not-a-real-token' }),
      call('searchMemories', { query: 'anything' }),
      text('ok'),
    ]);

    expect(results.map(r => r.output)).toEqual([
      { saved: false, error: 'secret_detected' },
      { memories: [], error: 'invalid_api_key' },
    ]);
  });

  it('memoryHistory is opt-in and refuses keys outside the namespace', async () => {
    const bilinc = fakeBilinc({
      '/api/cloud/memory/history': body => ({ json: { key: body.key, entries: [{ op: 'create' }] } }),
    });
    expect(bilincTools({ namespace: 'user-alex', apiKey: FAKE_KEY }).memoryHistory).toBeUndefined();
    const tools = bilincTools({ namespace: 'user-alex', apiKey: FAKE_KEY, fetch: bilinc.fetch, history: true });

    const results = await runToolLoop(tools, [
      call('memoryHistory', { key: 'ai-sdk:user-alex:abc' }),
      call('memoryHistory', { key: 'ai-sdk:user-bob:abc' }),
      text('ok'),
    ]);

    expect(results.map(r => r.output)).toEqual([
      { key: 'ai-sdk:user-alex:abc', entries: [{ op: 'create' }] },
      { error: 'key_outside_namespace' },
    ]);
    expect(bilinc.bodies('/api/cloud/memory/history')).toEqual([{ key: 'ai-sdk:user-alex:abc', limit: 10, values: 'preview' }]);
  });

  it('read-only tools have no addMemory, and the key is only needed on first use', () => {
    const tools = bilincTools({ namespace: 'user-alex', writable: false });
    expect(Object.keys(tools)).toEqual(['searchMemories']);
  });

  it.each([{ namespace: 'a:b' }, { namespace: '' }, { namespace: 'ok', profile: 'turbo' }, { namespace: 'ok', importance: 2 }])(
    'validates options %j',
    options => {
      expect(() => bilincTools(options as any)).toThrow(TypeError);
    },
  );
});
