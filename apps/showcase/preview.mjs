/*
 * Serves the website and the README as they will look once published, to review them before they reach main:
 *
 *   pnpm --filter @ava/showcase preview   →   http://localhost:4321
 *
 * /        the website (site/, with docs/media under media/), as GitHub Pages serves it
 * /readme  README.md rendered like GitHub does (github-markdown-css, marked and mermaid from a CDN)
 */
import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = Number(process.env.PORT ?? 4321);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.mp4': 'video/mp4',
  '.woff2': 'font/woff2',
};

const README = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" /><title>README preview</title>
<base href="/repo/" />
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/github-markdown-css@5/github-markdown-dark.css" />
<style>
  body { background: #0d1117; margin: 0; }
  .bar { position: sticky; top: 0; padding: 10px 24px; background: #010409; border-bottom: 1px solid #30363d;
    color: #9198a1; font: 14px -apple-system, sans-serif; }
  .bar a { color: #4493f8; }
  .frame { max-width: 1012px; margin: 24px auto 80px; border: 1px solid #30363d; border-radius: 6px; }
  .frame h2.file { margin: 0; padding: 12px 16px; border-bottom: 1px solid #30363d; color: #f0f6fc;
    font: 600 14px -apple-system, sans-serif; }
  .markdown-body { padding: 32px; }
</style></head>
<body>
<div class="bar">README.md as GitHub shows it · <a href="/">the website</a></div>
<div class="frame"><h2 class="file">README</h2><article class="markdown-body" id="readme">Loading…</article></div>
<script type="module">
  import { marked } from 'https://cdn.jsdelivr.net/npm/marked@15/lib/marked.esm.js';
  import mermaid from 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
  const text = await (await fetch('/repo/README.md', { cache: 'no-store' })).text();
  // GitHub's alerts: > [!NOTE]
  const html = marked.parse(text).replace(
    /<blockquote>\\s*<p>\\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\\]\\s*/g,
    (_, kind) => '<blockquote class="markdown-alert markdown-alert-' + kind.toLowerCase() + '"><p><b>' + kind[0] + kind.slice(1).toLowerCase() + '</b><br />',
  );
  const article = document.getElementById('readme');
  article.innerHTML = html;
  for (const code of article.querySelectorAll('code.language-mermaid')) {
    const div = document.createElement('div');
    div.className = 'mermaid';
    div.textContent = code.textContent;
    code.parentElement.replaceWith(div);
  }
  mermaid.initialize({ startOnLoad: false, theme: 'dark' });
  await mermaid.run();
</script></body></html>`;

function send(res, file) {
  if (!existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end('Not found');
    return;
  }
  const { size } = statSync(file);
  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  const range = /bytes=(\d*)-(\d*)/.exec(res.req.headers.range ?? '');
  if (range) {
    const start = Number(range[1] || 0);
    const end = range[2] ? Number(range[2]) : size - 1;
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': end - start + 1,
      'Cache-Control': 'no-store',
    });
    createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  });
  createReadStream(file).pipe(res);
}

createServer((req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)).replace(/^(\.\.[/\\])+/, '');
  if (path === '/readme' || path === '/readme/') {
    res.writeHead(200, { 'Content-Type': TYPES['.html'], 'Cache-Control': 'no-store' }).end(README);
  } else if (path.startsWith('/repo/')) {
    send(res, join(root, path.slice('/repo/'.length)));
  } else if (path.startsWith('/media/')) {
    send(res, join(root, 'docs/media', path.slice('/media/'.length)));
  } else {
    send(res, join(root, 'site', path === '/' ? 'index.html' : path));
  }
}).listen(PORT, () => {
  console.log(`Website  http://localhost:${PORT}/`);
  console.log(`README   http://localhost:${PORT}/readme`);
});
