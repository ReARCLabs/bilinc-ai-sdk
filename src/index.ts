export {
  BilincError,
  createBilincClient,
  DEFAULT_BASE_URL,
  MEMORY_TYPES,
  RECALL_PROFILES,
  VERSION,
  type BilincClient,
  type BilincClientOptions,
  type CommitInput,
  type MemoryType,
  type RecallInput,
  type RecallProfile,
  type RecallResult,
} from './client.js';
export { BilincScope, type BilincMemory, type BilincScopeOptions } from './scope.js';
export { bilincTools, type BilincTools, type BilincToolsOptions } from './tools.js';
export {
  bilincMemoryMiddleware,
  defaultFormat,
  lastUserText,
  type BilincMemoryMiddlewareOptions,
} from './middleware.js';
