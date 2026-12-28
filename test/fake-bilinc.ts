export const FAKE_KEY = 'test-key-not-real';

export interface RecordedCall {
  url: string;
  path: string;
  headers: Record<string, string>;
  body: any;
  redirect: RequestRedirect | undefined;
}

type Handler = (body: any) => { status?: number; json: unknown };

/** A fetch stand-in for Bilinc Cloud: routes by path and records every request. */
export function fakeBilinc(routes: Record<string, Handler>) {
  const calls: RecordedCall[] = [];
  const fetch = async (input: string, init: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({
      url: input,
      path: url.pathname,
      headers: { ...(init.headers as Record<string, string>) },
      body,
      redirect: init.redirect,
    });
    const handler = routes[url.pathname];
    if (!handler) throw new Error(`unexpected request ${url.pathname}`);
    const { status = 200, json } = handler(body);
    return new Response(JSON.stringify(json), { status, headers: { 'content-type': 'application/json' } });
  };
  return { fetch, calls, bodies: (path: string) => calls.filter(c => c.path === path).map(c => c.body) };
}

/** A synthetic recall result in the shape Bilinc Cloud returns (snake_case, epoch seconds). */
export function recallRow(key: string, value: unknown, score = 0.5) {
  return {
    key,
    value,
    memory_type: 'semantic',
    importance: 0.5,
    score,
    entry_version: 'v1_' + '0'.repeat(32),
    source: 'ai-sdk',
    created_at: 1790000000,
    updated_at: 1790000000,
  };
}
