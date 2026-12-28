import {
  createBilincClient,
  MAX_RECALL_LIMIT,
  MEMORY_TYPES,
  RECALL_PROFILES,
  type BilincClient,
  type BilincClientOptions,
  type MemoryType,
  type RecallProfile,
  type RecallResult,
} from './client.js';

const LABEL = /^[A-Za-z0-9._@-]{1,128}$/;

export interface BilincScopeOptions extends BilincClientOptions {
  /** Scope for this memory, for example a user or project id. Letters, digits, `.`, `_`, `@`, `-`; no `:`. */
  namespace: string;
  /** First segment of every key written. Defaults to `ai-sdk`. */
  keyPrefix?: string;
  /** Recall profile: fast, balanced, verified or deep. Higher profiles depend on the plan. */
  profile?: RecallProfile;
  /** A ready client. When omitted, one is created from `apiKey` / `baseUrl` / environment. */
  client?: BilincClient;
}

/** A memory as this package hands it to the model or the caller. */
export interface BilincMemory {
  key: string;
  content: string;
  score?: number;
  entryVersion?: string;
  updatedAt?: number;
}

function checkLabel(value: string, field: string): string {
  if (typeof value !== 'string' || !LABEL.test(value)) {
    throw new TypeError(
      `${field} must be 1-128 characters of letters, digits, '.', '_', '@' or '-' (no ':'); got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * The namespace a set of tools or a middleware works in.
 *
 * Bilinc recall searches the whole workspace of the API key. Entries written here carry the key
 * prefix `<keyPrefix>:<namespace>:` and recall results without that prefix are dropped, so a search
 * can return fewer memories than asked for. Use one Bilinc workspace or key per tenant for hard
 * isolation.
 */
export class BilincScope {
  readonly namespace: string;
  readonly keyPrefix: string;
  readonly profile: RecallProfile;
  private readonly clientOptions: BilincClientOptions;
  private resolvedClient: BilincClient | undefined;

  constructor(options: BilincScopeOptions) {
    this.namespace = checkLabel(options.namespace, 'namespace');
    this.keyPrefix = checkLabel(options.keyPrefix ?? 'ai-sdk', 'keyPrefix');
    this.profile = options.profile ?? 'balanced';
    if (!RECALL_PROFILES.includes(this.profile)) {
      throw new TypeError(`profile must be one of ${RECALL_PROFILES.join(', ')}`);
    }
    this.resolvedClient = options.client;
    this.clientOptions = {
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      fetch: options.fetch,
      timeoutMs: options.timeoutMs,
      readAttempts: options.readAttempts,
    };
  }

  /** The Bilinc client, created on first use so a missing key only fails when memory is used. */
  get client(): BilincClient {
    this.resolvedClient ??= createBilincClient(this.clientOptions);
    return this.resolvedClient;
  }

  get prefix(): string {
    return `${this.keyPrefix}:${this.namespace}:`;
  }

  owns(key: unknown): key is string {
    return typeof key === 'string' && key.startsWith(this.prefix);
  }

  /** The key for a fact: the same text always maps to the same key, so duplicates update one entry. */
  async keyFor(content: string): Promise<string> {
    return this.prefix + (await sha256Hex(content)).slice(0, 32);
  }

  /** Recall memories for `query` from this namespace only, best first. */
  async search(query: string, wanted: number): Promise<BilincMemory[]> {
    const count = Math.max(1, Math.min(MAX_RECALL_LIMIT, Math.floor(wanted)));
    if (!query.trim()) return [];
    const limit = Math.min(MAX_RECALL_LIMIT, Math.max(20, count * 4));
    const { results } = await this.client.recall({ query, profile: this.profile, limit });
    const memories: BilincMemory[] = [];
    for (const row of results) {
      if (!row || !this.owns(row.key)) continue;
      memories.push(toMemory(row));
      if (memories.length >= count) break;
    }
    return memories;
  }
}

export function toMemory(row: RecallResult): BilincMemory {
  const content = typeof row.value === 'string' ? row.value : JSON.stringify(row.value);
  const memory: BilincMemory = { key: row.key, content };
  if (typeof row.score === 'number') memory.score = row.score;
  if (typeof row.entry_version === 'string') memory.entryVersion = row.entry_version;
  if (typeof row.updated_at === 'number') memory.updatedAt = row.updated_at;
  return memory;
}

export function checkMemoryType(value: MemoryType | undefined): MemoryType {
  const type = value ?? 'semantic';
  if (!MEMORY_TYPES.includes(type)) throw new TypeError(`memoryType must be one of ${MEMORY_TYPES.join(', ')}`);
  return type;
}
