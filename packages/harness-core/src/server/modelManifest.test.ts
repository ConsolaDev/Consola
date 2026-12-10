import { describe, expect, it, vi } from 'vite-plus/test';

describe('modelManifest lazy decoding', () => {
  it('defers Schema.decodeUnknownSync of BUNDLED_PROVIDER_CATALOGS until first access', async () => {
    vi.resetModules();
    const decodeCalls: unknown[] = [];
    vi.doMock('effect/Schema', async () => {
      const actual = await vi.importActual<typeof import('effect/Schema')>('effect/Schema');
      return {
        ...actual,
        decodeUnknownSync: ((...args: Parameters<typeof actual.decodeUnknownSync>) => {
          decodeCalls.push(args);
          return actual.decodeUnknownSync(...args);
        }) as typeof actual.decodeUnknownSync,
      };
    });
    try {
      const mod = await import('./modelManifest.ts');
      expect(decodeCalls).toHaveLength(0);

      const providers = mod.BUNDLED_PROVIDER_CATALOGS.providers;
      expect(providers).toBeDefined();
      expect(decodeCalls).toHaveLength(1);

      // Subsequent accesses reuse the memoized decoded manifest.
      expect(mod.BUNDLED_PROVIDER_CATALOGS.providers).toBe(providers);
      expect(decodeCalls).toHaveLength(1);
    } finally {
      vi.doUnmock('effect/Schema');
    }
  });
});
