import { describe, expect, it, vi } from 'vitest';
import { bilincMemoryMiddleware, bilincTools, createBilincClient } from '../src/index.js';

/** Answers with headers and then loses the connection while the body is arriving. */
function droppingFetch(drops = Infinity) {
  const keys: (string | null)[] = [];
  const fetch = (async (_url: unknown, init?: RequestInit) => {
    keys.push(new Headers(init?.headers).get('Idempotency-Key'));
    if (keys.length > drops) return Response.json({ results: [] });
    const body = new ReadableStream({ start: controller => controller.error(new TypeError('terminated')) });
    return new Response(body, { status: 200 });
  }) as typeof globalThis.fetch;
  return { fetch, keys };
}

describe('a connection that drops while the answer is arriving', () => {
  it('is retried for a recall, with the same Idempotency-Key', async () => {
    const { fetch, keys } = droppingFetch(1);
    const client = createBilincClient({ apiKey: 'test', fetch });
    await expect(client.recall({ query: 'q' })).resolves.toMatchObject({ results: [] });
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
  });

  it('comes back from the tools as an error code, and a save is not repeated', async () => {
    const { fetch, keys } = droppingFetch();
    const tools = bilincTools({ namespace: 'u', apiKey: 'test', fetch, readAttempts: 1 });
    const options = { toolCallId: 't', messages: [], context: {} } as never;
    expect(await tools.searchMemories.execute!({ query: 'q' }, options)).toEqual({ memories: [], error: 'connection_failed' });
    keys.length = 0;
    expect(await tools.addMemory!.execute!({ content: 'a fact' }, options)).toEqual({ saved: false, error: 'connection_failed' });
    expect(keys).toHaveLength(1);
  });

  it('does not stop the model call in the middleware', async () => {
    const onError = vi.fn();
    const middleware = bilincMemoryMiddleware({ namespace: 'u', apiKey: 'test', fetch: droppingFetch().fetch, readAttempts: 1, onError });
    const params = { prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] } as never;
    expect(await middleware.transformParams!({ params, type: 'generate', model: {} as never })).toBe(params);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ code: 'connection_failed' }));
  });
});
