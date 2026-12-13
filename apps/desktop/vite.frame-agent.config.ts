// The frame agent's bundle: one minified IIFE the design proxy serves to every framed page and Rust embeds
// (`src-tauri/resources/frame-agent.js`, committed). `FRAME_AGENT_OUT` builds it elsewhere, for the staleness check.
import { fileURLToPath, URL } from 'node:url';

import { defineConfig } from 'vite';

export default defineConfig({
  publicDir: false,
  logLevel: 'warn',
  clearScreen: false,
  build: {
    outDir: process.env.FRAME_AGENT_OUT ?? 'src-tauri/resources',
    emptyOutDir: false,
    copyPublicDir: false,
    minify: true,
    sourcemap: false,
    reportCompressedSize: false,
    // The app's frames are WKWebView, like the app itself.
    target: 'safari16',
    lib: {
      entry: fileURLToPath(new URL('./src/frameAgent/main.ts', import.meta.url)),
      formats: ['iife'],
      name: 'AvaFrameAgent',
      fileName: () => 'frame-agent.js',
    },
  },
});
