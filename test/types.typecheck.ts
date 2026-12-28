// Compile-only: bilincTools must be accepted by the AI SDK without casts.
import { generateText, ToolLoopAgent, wrapLanguageModel, type LanguageModel } from 'ai';
import { bilincMemoryMiddleware, bilincTools } from '../src/index.js';

declare const model: Exclude<LanguageModel, string>;

export async function typed() {
  const tools = bilincTools({ namespace: 'user-1' });
  await generateText({ model, tools, prompt: 'hi' });
  new ToolLoopAgent({ model, tools: bilincTools({ namespace: 'user-1', history: true }) });
  await generateText({
    model: wrapLanguageModel({ model, middleware: bilincMemoryMiddleware({ namespace: 'user-1' }) }),
    prompt: 'hi',
  });
}
