import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type ProxyOptions } from 'vite';

/**
 * The sync server's console. `ava-sync` serves the build (`dist/index.html` at `/` and under `/console/`, its files
 * under `/assets/`); in development, Vite serves it and passes `/api` to a local server (`AVA_SYNC_URL`,
 * `http://127.0.0.1:9140` by default). `vite preview` serves the build under the server's own CSP, to check it.
 */

const api: ProxyOptions = {
  target: process.env.AVA_SYNC_URL ?? 'http://127.0.0.1:9140',
  // The live stream sends nothing until something changes: its headers go out at once, or the console would think it
  // offline until the first keep-alive.
  configure: (proxy) => {
    proxy.on('proxyRes', (proxyRes, _req, res) => {
      if (!proxyRes.headers['content-type']?.startsWith('text/event-stream') || res.headersSent) return;
      res.writeHead(proxyRes.statusCode ?? 200, proxyRes.headers);
      res.flushHeaders();
    });
  },
};

/** The same as `apps/sync-server/src/web.rs`. */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' " +
  "https://avatars.githubusercontent.com data:; connect-src 'self'; frame-ancestors 'none'; form-action 'self'; " +
  "base-uri 'none'";

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1450, strictPort: true, proxy: { '/api': api } },
  preview: {
    port: 1453,
    strictPort: true,
    proxy: { '/api': api },
    headers: { 'Content-Security-Policy': CSP },
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    target: 'es2022',
    // The page's CSP allows scripts from the server only: no inline module preload polyfill.
    modulePreload: { polyfill: false },
    // Nor fonts inlined as data: URLs (font-src falls back to 'self'): every asset is a file of its own.
    assetsInlineLimit: 0,
    // One bundle (React, recharts, the console), served from the server's binary and cached for good by its hash.
    chunkSizeWarningLimit: 1024,
  },
});
