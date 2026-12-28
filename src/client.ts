/**
 * A minimal client for the Bilinc Cloud REST API (https://bilinc.space/docs/api-reference).
 * It covers only the calls this package needs: commit, recall and history.
 */

export const VERSION = '0.1.1';
export const DEFAULT_BASE_URL = 'https://bilinc.space';
export const RECALL_PROFILES = ['fast', 'balanced', 'verified', 'deep'] as const;
export const MEMORY_TYPES = ['episodic', 'procedural', 'semantic', 'working', 'spatial'] as const;
export const MAX_RECALL_LIMIT = 100;

export type RecallProfile = (typeof RECALL_PROFILES)[number];
export type MemoryType = (typeof MEMORY_TYPES)[number];
type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface BilincClientOptions {
  /** Bilinc API key. Defaults to the `BILINC_API_KEY` environment variable. */
  apiKey?: string;
  /** Bilinc base URL. Defaults to `BILINC_BASE_URL` or https://bilinc.space. */
  baseUrl?: string;
  /** A `fetch` implementation. Defaults to the global `fetch`. */
  fetch?: FetchLike;
  /** Request timeout in milliseconds. Defaults to 30 000. */
  timeoutMs?: number;
  /** Attempts for read calls (recall, history) on retryable failures. Defaults to 3. Writes are never retried. */
  readAttempts?: number;
}

export interface CommitInput {
  key: string;
  value: unknown;
  memoryType?: MemoryType;
  importance?: number;
  metadata?: Record<string, unknown>;
  source?: string;
  idempotencyKey?: string;
}

export interface RecallInput {
  query: string;
  profile?: RecallProfile;
  limit?: number;
  /** Reuse this key when retrying the same logical read; a new call gets a fresh key. */
  idempotencyKey?: string;
}

/** One recall result as Bilinc Cloud returns it. */
export interface RecallResult {
  key: string;
  value: unknown;
  memory_type?: string;
  importance?: number;
  score?: number;
  entry_version?: string;
  source?: string;
  created_at?: number;
  updated_at?: number;
  [field: string]: unknown;
}

export interface BilincClient {
  commit(input: CommitInput): Promise<Record<string, unknown>>;
  recall(input: RecallInput): Promise<{ results: RecallResult[] } & Record<string, unknown>>;
  history(input: { key: string; limit?: number; values?: 'full' | 'preview' | 'none' }): Promise<Record<string, unknown>>;
}

/** An error returned by Bilinc Cloud or raised while reaching it. */
export class BilincError extends Error {
  readonly code: string | undefined;
  readonly status: number | undefined;
  readonly requestId: string | undefined;
  readonly retryable: boolean;

  constructor(
    message: string,
    options: { code?: string; status?: number; requestId?: string; retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'BilincError';
    this.code = options.code;
    this.status = options.status;
    this.requestId = options.requestId;
    this.retryable = options.retryable ?? false;
  }
}

function env(name: string): string | undefined {
  const value = typeof process !== 'undefined' ? process.env?.[name] : undefined;
  return value && value.trim() ? value.trim() : undefined;
}

/** Only https, or plain http to this computer, may receive the API key. */
export function validateBaseUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new BilincError(`Invalid Bilinc base URL: ${value}`, { code: 'invalid_base_url' });
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new BilincError('The Bilinc base URL must use https (plain http only for localhost).', {
      code: 'invalid_base_url',
    });
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new BilincError('The Bilinc base URL must not contain credentials, a query or a fragment.', {
      code: 'invalid_base_url',
    });
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export function createBilincClient(options: BilincClientOptions = {}): BilincClient {
  const apiKey = options.apiKey ?? env('BILINC_API_KEY');
  if (!apiKey) {
    throw new BilincError(
      'No Bilinc API key. Pass apiKey or set BILINC_API_KEY (sign up free at https://bilinc.space/signup).',
      { code: 'api_key_required' },
    );
  }
  const baseUrl = validateBaseUrl(options.baseUrl ?? env('BILINC_BASE_URL') ?? DEFAULT_BASE_URL);
  const doFetch: FetchLike | undefined = options.fetch ?? (globalThis.fetch as FetchLike | undefined);
  if (!doFetch) {
    throw new BilincError('No fetch implementation available; pass options.fetch.', { code: 'fetch_unavailable' });
  }
  const timeoutMs = options.timeoutMs ?? 30_000;
  const readAttempts = Math.max(1, options.readAttempts ?? 3);

  async function post(path: string, body: unknown, idempotencyKey?: string): Promise<Record<string, unknown>> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'User-Agent': `bilinc-ai-sdk/${VERSION}`,
      'X-Bilinc-Client': 'ai-sdk',
      'X-Bilinc-Client-Version': VERSION,
    };
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    let response: Response;
    let text: string;
    try {
      response = await doFetch!(`${baseUrl}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        // Never follow a redirect: the API key must only go to the configured host.
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      // The connection can also drop, or the timeout fire, while the body is still arriving.
      text = await response.text();
    } catch (error) {
      throw new BilincError(`Bilinc Cloud request failed: ${error instanceof Error ? error.name : 'error'}`, {
        code: 'connection_failed',
        retryable: true,
      });
    }
    let payload: unknown = {};
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        if (response.ok) throw new BilincError('Bilinc Cloud returned invalid JSON', { code: 'invalid_response' });
      }
    }
    if (!response.ok) {
      const data = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
      const code = typeof data.error === 'string' ? data.error : undefined;
      const message = typeof data.message === 'string' ? data.message : code ?? `HTTP ${response.status}`;
      const retryable =
        typeof data.retryable === 'boolean'
          ? data.retryable
          : response.status === 429 || response.status >= 500;
      throw new BilincError(`Bilinc Cloud request failed: ${message}`, {
        code,
        status: response.status,
        requestId: typeof data.requestId === 'string' ? data.requestId : undefined,
        retryable,
      });
    }
    return (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
  }

  async function read(path: string, body: unknown, idempotencyKey?: string): Promise<Record<string, unknown>> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await post(path, body, idempotencyKey);
      } catch (error) {
        if (!(error instanceof BilincError) || !error.retryable || attempt >= readAttempts) throw error;
        await sleep(250 * 2 ** (attempt - 1));
      }
    }
  }

  return {
    async commit(input) {
      const body: Record<string, unknown> = {
        key: input.key,
        value: input.value,
        memoryType: input.memoryType ?? 'semantic',
        importance: input.importance ?? 1,
        metadata: input.metadata ?? {},
      };
      if (input.source) body.source = input.source;
      return post('/api/cloud/memory/commit', body, input.idempotencyKey);
    },
    async recall(input) {
      const limit = Math.max(1, Math.min(MAX_RECALL_LIMIT, Math.floor(input.limit ?? 10)));
      const result = await read('/api/cloud/memory/recall', {
        query: input.query,
        profile: input.profile ?? 'balanced',
        limit,
      }, input.idempotencyKey?.trim() || globalThis.crypto.randomUUID());
      const results = Array.isArray(result.results) ? (result.results as RecallResult[]) : [];
      return { ...result, results };
    },
    async history(input) {
      return read('/api/cloud/memory/history', {
        key: input.key,
        limit: Math.max(1, Math.min(100, Math.floor(input.limit ?? 20))),
        values: input.values ?? 'preview',
      });
    },
  };
}
