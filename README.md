# bilinc-ai-sdk

[Bilinc](https://bilinc.space/?utm_source=vercel-ai-sdk&utm_medium=integration&utm_campaign=bilinc-ai-sdk) memory for the [Vercel AI SDK](https://ai-sdk.dev). Bilinc is shared memory for your agents.

The package gives you two pieces, and you can use them together:

- **`bilincTools`**: `searchMemories` and `addMemory` tools, so the model decides what to look up and what to save.
- **`bilincMemoryMiddleware`**: recalls relevant memories before every model call and adds them to the prompt. The model needs no tools for this.

Every saved fact becomes a Bilinc memory entry with a version and a recorded source. You can look up how it changed, roll a bad run back with a snapshot, and share it with your other agents and teammates on the same workspace.

## Install

```bash
npm install bilinc-ai-sdk ai
```

Requires AI SDK 7 and Node 22+ (the same floor as `ai@7`); it also runs on other runtimes with `fetch` and Web Crypto. There are no other dependencies.

## Configure

Create an API key at [bilinc.space](https://bilinc.space/?utm_source=vercel-ai-sdk&utm_medium=integration&utm_campaign=bilinc-ai-sdk). The free plan needs no card. Then set it:

```bash
export BILINC_API_KEY=...
```

Alternatively, pass `apiKey` in the options.

## Tools: the model manages its memory

```ts
import { ToolLoopAgent } from 'ai';
import { bilincTools } from 'bilinc-ai-sdk';

const agent = new ToolLoopAgent({
  model: yourModel,
  tools: bilincTools({ namespace: 'user-123' }),
});

await agent.generate({ prompt: 'Remember that my favorite editor is Neovim' });
```

In a multi-user app, call `bilincTools` inside the request handler so each request uses that user's namespace.

## Middleware: memories in every prompt

```ts
import { generateText, wrapLanguageModel } from 'ai';
import { bilincMemoryMiddleware, bilincTools } from 'bilinc-ai-sdk';

const model = wrapLanguageModel({
  model: yourModel,
  middleware: bilincMemoryMiddleware({ namespace: 'user-123' }),
});

const { text } = await generateText({
  model,
  tools: bilincTools({ namespace: 'user-123' }), // optional: also let the model save facts
  prompt: 'Which editor should I configure?',
});
```

The middleware uses the last user message as the recall query. It adds the memories as a system message after your own system prompt, marks them as data rather than instructions, and escapes their text. It never writes.

## Options

Options shared by both:

| Option | Default | What it does |
| --- | --- | --- |
| `namespace` | required | Scope for these memories, such as a user or project id. Letters, digits, `.`, `_`, `@`, `-` (no `:`). |
| `keyPrefix` | `"ai-sdk"` | First segment of every key: `<keyPrefix>:<namespace>:<hash>`. |
| `profile` | `"balanced"` | Bilinc recall profile: `fast`, `balanced`, `verified` or `deep` (the higher ones depend on your plan). |
| `apiKey`, `baseUrl` | `BILINC_API_KEY`, `https://bilinc.space` | Connection settings. Only `https` hosts receive the key (plain `http` only for localhost), and redirects are never followed. |
| `client` | — | A ready client from `createBilincClient()`, to share one across tools and middleware. |

`bilincTools` only:

| Option | Default | What it does |
| --- | --- | --- |
| `writable` | `true` | Set `false` for search only. |
| `history` | `false` | Adds a read-only `memoryHistory` tool that shows how one memory changed. |
| `memoryType`, `importance`, `source`, `metadata` | `semantic`, `0.5`, `"ai-sdk"`, `{}` | Recorded with every write and shown in Bilinc history. |

`bilincMemoryMiddleware` only:

| Option | Default | What it does |
| --- | --- | --- |
| `maxMemories` | `5` | Memories injected per call. |
| `failOpen` | `true` | If Bilinc is unreachable, the call goes on without memories. `onError` is called with the error. |
| `format` | built-in | Function that renders the memories into the system message. |
| `cacheTtlMs` | `30000` | Reuse a recall for the same query for this long. A tool loop calls the model once per step with the same user message, so this keeps one loop at one recall credit. `0` turns it off. |

Tool calls never throw on Bilinc errors. The model gets `{ error: "<code>" }` back instead. For example, `secret_detected` means Bilinc refused a value that looks like a credential.

## How keys and scoping work

- A fact's key is derived from its text, so saving the same fact twice updates one entry instead of creating a duplicate. Writes are never retried automatically.
- When a recall needs a retry, the client sends the same `Idempotency-Key` on each attempt. A new recall starts a separate billable operation. When calling the client directly, reuse `idempotencyKey` only for the same request in the same workspace within the server's retry window. Empty or whitespace-only keys generate a new ID.
- Bilinc recall searches the whole workspace your API key belongs to. This package asks for more results than it needs, then keeps only keys under `<keyPrefix>:<namespace>:`. So a search can return fewer memories than requested when other namespaces rank higher.
- For strict separation between tenants, use one Bilinc workspace or API key per tenant. The namespace is for organization, not for access control.

## What leaves your app

Saved facts and search queries go to Bilinc Cloud over HTTPS, together with your API key. See the [Bilinc privacy policy](https://bilinc.space/privacy).

## Inspect and undo

The memories are ordinary Bilinc entries:

```bash
pip install bilinc && bilinc login
bilinc list --prefix ai-sdk:user-123:
bilinc history ai-sdk:user-123:<hash>
```

## Develop

```bash
npm install
npm run typecheck && npm test   # tests use a fake fetch; they never reach the network
npm run build
```

## License

MIT © ReARC Labs Inc.
