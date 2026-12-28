import { jsonSchema, tool, type Tool, type ToolSet } from 'ai';
import { BilincError, type MemoryType } from './client.js';
import { BilincScope, checkMemoryType, type BilincMemory, type BilincScopeOptions } from './scope.js';

export interface BilincToolsOptions extends BilincScopeOptions {
  /** Add the `addMemory` tool. Defaults to `true`. */
  writable?: boolean;
  /** Add a read-only `memoryHistory` tool that shows how one memory changed. Defaults to `false`. */
  history?: boolean;
  /** Memory type recorded with each write. Defaults to `semantic`. */
  memoryType?: MemoryType;
  /** Importance (0-1) recorded with each write. Defaults to 0.5. */
  importance?: number;
  /** Provenance recorded with each write, shown in Bilinc history. Defaults to `ai-sdk`. */
  source?: string;
  /** Metadata merged into every write. */
  metadata?: Record<string, unknown>;
}

type SearchInput = { query: string; limit?: number };
type SearchOutput = { memories: BilincMemory[] } | { memories: []; error: string };
type AddInput = { content: string };
type AddOutput = { saved: true; key: string; entryVersion?: string } | { saved: false; error: string };
type HistoryInput = { key: string; limit?: number };

/**
 * The tools returned by {@link bilincTools}: always `searchMemories`, plus `addMemory` unless
 * `writable: false` and `memoryHistory` when `history: true`. Assignable to the AI SDK's `ToolSet`.
 */
export type BilincTools = ToolSet & { searchMemories: Tool<SearchInput, SearchOutput> };

function errorCode(error: unknown): string {
  if (error instanceof BilincError) return error.code ?? 'bilinc_error';
  throw error;
}

/**
 * AI SDK tools that let the model search and save memories in Bilinc.
 *
 * ```ts
 * const agent = new ToolLoopAgent({ model, tools: bilincTools({ namespace: 'user-123' }) });
 * ```
 *
 * Bilinc errors (for example `secret_detected` when a value looks like a credential, or a
 * temporary outage) come back to the model as `{ error: code }` instead of failing the call.
 */
export function bilincTools(options: BilincToolsOptions): BilincTools {
  const scope = new BilincScope(options);
  const memoryType = checkMemoryType(options.memoryType);
  const importance = options.importance ?? 0.5;
  if (!(importance >= 0 && importance <= 1)) throw new TypeError('importance must be between 0 and 1');
  const source = options.source ?? 'ai-sdk';

  const tools: ToolSet = {
    searchMemories: tool({
      description:
        'Search long-term memory for facts, preferences and decisions saved earlier. ' +
        'Call this before answering questions that may depend on what was said or decided before.',
      inputSchema: jsonSchema<SearchInput>({
        type: 'object',
        properties: {
          query: { type: 'string', description: 'What to look for, in natural language.' },
          limit: { type: 'integer', minimum: 1, maximum: 20, description: 'How many memories to return (default 5).' },
        },
        required: ['query'],
        additionalProperties: false,
      }),
      execute: async ({ query, limit }: SearchInput): Promise<SearchOutput> => {
        try {
          return { memories: await scope.search(query, Math.min(limit ?? 5, 20)) };
        } catch (error) {
          return { memories: [], error: errorCode(error) };
        }
      },
    }),
  };

  if (options.writable ?? true) {
    tools.addMemory = tool({
      description:
        'Save one durable fact, preference or decision to long-term memory, as a short self-contained sentence. ' +
        'Never save passwords, API keys or other secrets.',
      inputSchema: jsonSchema<AddInput>({
        type: 'object',
        properties: { content: { type: 'string', minLength: 1, description: 'The fact to remember.' } },
        required: ['content'],
        additionalProperties: false,
      }),
      execute: async ({ content }: AddInput): Promise<AddOutput> => {
        const text = content.trim();
        if (!text) return { saved: false, error: 'empty_content' };
        const key = await scope.keyFor(text);
        const metadata = { ...options.metadata, namespace: scope.namespace, integration: 'bilinc-ai-sdk' };
        try {
          const result = await scope.client.commit({
            key,
            value: text,
            memoryType,
            importance,
            metadata,
            source,
          });
          const entryVersion = typeof result.entryVersion === 'string' ? result.entryVersion : undefined;
          return entryVersion ? { saved: true, key, entryVersion } : { saved: true, key };
        } catch (error) {
          return { saved: false, error: errorCode(error) };
        }
      },
    });
  }

  if (options.history) {
    tools.memoryHistory = tool({
      description: 'Show how one saved memory changed over time, newest change first. Use the key from searchMemories.',
      inputSchema: jsonSchema<HistoryInput>({
        type: 'object',
        properties: {
          key: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 50 },
        },
        required: ['key'],
        additionalProperties: false,
      }),
      execute: async ({ key, limit }: HistoryInput): Promise<Record<string, unknown>> => {
        if (!scope.owns(key)) return { error: 'key_outside_namespace' };
        try {
          return await scope.client.history({ key, limit: Math.min(limit ?? 10, 50), values: 'preview' });
        } catch (error) {
          return { error: errorCode(error) };
        }
      },
    });
  }

  return tools as BilincTools;
}
