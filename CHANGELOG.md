# Changelog

## 0.1.0 (2026-12-28)

- Reuse one `Idempotency-Key` for all automatic attempts of a recall. Each new call gets a fresh key unless the caller supplies a nonblank `idempotencyKey`.

- First version: `bilincTools` (searchMemories, addMemory, optional memoryHistory), `bilincMemoryMiddleware` (recall before each call, fail-open), and a small dependency-free Bilinc REST client.
