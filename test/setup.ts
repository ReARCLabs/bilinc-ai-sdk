import { beforeEach, vi } from 'vitest';

// No test may reach the network or pick up a real key from the environment.
beforeEach(() => {
  delete process.env.BILINC_API_KEY;
  delete process.env.BILINC_BASE_URL;
  vi.stubGlobal('fetch', () => {
    throw new Error('network access is not allowed in tests');
  });
});
