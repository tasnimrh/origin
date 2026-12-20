import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@origin/core': new URL('./packages/core/src/index.ts', import.meta.url).pathname,
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/forge/test/**/*.test.ts', 'eval/test/**/*.test.ts', 'test/**/*.test.ts'],
    testTimeout: 30000,
  },
});
