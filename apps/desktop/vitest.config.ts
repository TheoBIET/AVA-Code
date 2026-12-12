import { fileURLToPath, URL } from 'node:url';

import { defineConfig } from 'vitest/config';

// Unit tests of the UI's pure logic (`src/**/*.test.ts`), in Node: no DOM, no Tauri.
export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
