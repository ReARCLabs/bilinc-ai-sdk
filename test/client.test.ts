import { describe, expect, it } from 'vitest';
import { BilincError, createBilincClient, validateBaseUrl } from '../src/client.js';
import { FAKE_KEY, fakeBilinc } from './fake-bilinc.js';

describe('createBilincClient', () => {
  it('requires an API key', () => {
    expect(() => createBilincClient({ fetch: async () => new Response('{}') })).toThrow(/No Bilinc API key/);
  });

  it('reads the key from BILINC_API_KEY', async () => {
    process.env.BILINC_API_KEY = FAKE_KEY;
    const bilinc = fakeBilinc({ '/api/cloud/memory/recall': () => ({ json: { results: [] } }) });
    await createBilincClient({ fetch: bilinc.fetch }).recall({ query: 'x' });
    expect(bilinc.calls[0]!.headers.Authorization).toBe(`Bearer ${FAKE_KEY}`);
  });

  it('sends commit with the documented body, headers and no redirects', async () => {
    const bilinc = fakeBilinc({ '/api/cloud/memory/commit': () => ({ json: { entryVersion: 'v1_a' } }) });
    const client = createBilincClient({ apiKey: FAKE_KEY, fetch: bilinc.fetch });

    const result = await client.commit({ key: 'k', value: 'v', source: 's', idempotencyKey: 'idem-1' });

    expect(result).toEqual({ entryVersion: 'v1_a' });
    const call = bilinc.calls[0]!;
    expect(call.url).toBe('https://bilinc.space/api/cloud/memory/commit');
    expect(call.body).toEqual({ key: 'k', value: 'v', memoryType: 'semantic', importance: 1, metadata: {}, source: 's' });
    expect(call.headers['Idempotency-Key']).toBe('idem-1');
    expect(call.headers['User-Agent']).toBe('bilinc-ai-sdk/0.1.1');
    expect(call.headers['User-Agent']).not.toMatch(/@/);
    expect(call.redirect).toBe('error');
  });

  it('clamps the recall limit to 1..100', async () => {
    const bilinc = fakeBilinc({ '/api/cloud/memory/recall': () => ({ json: {} }) });
    const client = createBilincClient({ apiKey: FAKE_KEY, fetch: bilinc.fetch });
    expect((await client.recall({ query: 'q', limit: 500 })).results).toEqual([]);
    await client.recall({ query: 'q', limit: 0 });
    expect(bilinc.bodies('/api/cloud/memory/recall').map(b => b.limit)).toEqual([100, 1]);
  });

  it('uses one idempotency key for a retry and a fresh key for a new recall', async () => {
    let calls = 0;
    const bilinc = fakeBilinc({
      '/api/cloud/memory/recall': () =>
        ++calls === 1 ? { status: 503, json: { error: 'cloud_runtime_unavailable' } } : { json: { results: [] } },
    });
    const client = createBilincClient({ apiKey: FAKE_KEY, fetch: bilinc.fetch, readAttempts: 2 });
    await client.recall({ query: 'q' });
    await client.recall({ query: 'q' });
    const keys = bilinc.calls.map(call => call.headers['Idempotency-Key']);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBeTruthy();
    expect(keys[2]).not.toBe(keys[0]);
  });

  it.each(['', '   '])('treats a blank recall idempotency key as absent (%j)', async idempotencyKey => {
    let calls = 0;
    const bilinc = fakeBilinc({
      '/api/cloud/memory/recall': () =>
        ++calls === 1 ? { status: 503, json: { error: 'cloud_runtime_unavailable' } } : { json: { results: [] } },
    });
    const client = createBilincClient({ apiKey: FAKE_KEY, fetch: bilinc.fetch, readAttempts: 2 });
    await client.recall({ query: 'q', idempotencyKey });
    const [first, second] = bilinc.calls.map(call => call.headers['Idempotency-Key']);
    expect(first?.trim()).toBeTruthy();
    expect(second).toBe(first);
  });

  it('passes an explicit recall idempotency key through unchanged', async () => {
    const bilinc = fakeBilinc({ '/api/cloud/memory/recall': () => ({ json: { results: [] } }) });
    await createBilincClient({ apiKey: FAKE_KEY, fetch: bilinc.fetch }).recall({ query: 'q', idempotencyKey: 'read-1' });
    expect(bilinc.calls[0]!.headers['Idempotency-Key']).toBe('read-1');
  });

  it('maps error responses to BilincError with code and status', async () => {
    const bilinc = fakeBilinc({
      '/api/cloud/memory/commit': () => ({
        status: 422,
        json: { error: 'secret_detected', message: 'looks like a credential', requestId: 'req_1' },
      }),
    });
    const client = createBilincClient({ apiKey: FAKE_KEY, fetch: bilinc.fetch });
    const error = await client.commit({ key: 'k', value: 'v' }).catch(e => e);
    expect(error).toBeInstanceOf(BilincError);
    expect(error).toMatchObject({ code: 'secret_detected', status: 422, requestId: 'req_1', retryable: false });
    expect(String(error.message)).not.toContain(FAKE_KEY);
  });

  it('retries retryable reads but never writes', async () => {
    let recalls = 0;
    let commits = 0;
    const bilinc = fakeBilinc({
      '/api/cloud/memory/recall': () =>
        ++recalls < 2 ? { status: 503, json: { error: 'cloud_runtime_unavailable' } } : { json: { results: [] } },
      '/api/cloud/memory/commit': () => (++commits, { status: 503, json: { error: 'cloud_runtime_unavailable' } }),
    });
    const client = createBilincClient({ apiKey: FAKE_KEY, fetch: bilinc.fetch, readAttempts: 3 });
    await client.recall({ query: 'q' });
    await expect(client.commit({ key: 'k', value: 'v' })).rejects.toBeInstanceOf(BilincError);
    expect(recalls).toBe(2);
    expect(commits).toBe(1);
  });

  it('turns transport failures into a retryable connection error', async () => {
    const client = createBilincClient({
      apiKey: FAKE_KEY,
      readAttempts: 1,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await expect(client.recall({ query: 'q' })).rejects.toMatchObject({ code: 'connection_failed', retryable: true });
  });
});

describe('validateBaseUrl', () => {
  it.each([
    ['https://bilinc.space', 'https://bilinc.space'],
    ['https://bilinc.space/', 'https://bilinc.space'],
    ['http://localhost:8787', 'http://localhost:8787'],
  ])('accepts %s', (input, expected) => {
    expect(validateBaseUrl(input)).toBe(expected);
  });

  it.each(['http://bilinc.space', 'https://user:pw@bilinc.space', 'https://bilinc.space/?x=1', 'not a url'])(
    'rejects %s',
    input => {
      expect(() => validateBaseUrl(input)).toThrow(BilincError);
    },
  );
});
