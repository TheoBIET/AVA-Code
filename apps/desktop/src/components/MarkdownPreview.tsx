import { LanguageDescription } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { classHighlighter, highlightCode } from '@lezer/highlight';
import { openUrl } from '@tauri-apps/plugin-opener';
import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { useEffect, useMemo, useRef, useState } from 'react';

import { api } from '@/lib/api';

/** GitHub-flavoured Markdown: tables, task lists, strikethrough, autolinks. */
const marked = new Marked({ gfm: true, breaks: false });

/** Headings get GitHub's anchors, so `#section` links work. */
marked.use({
  renderer: {
    heading({ tokens, depth }) {
      const text = this.parser.parseInline(tokens);
      const id = slug(text.replace(/<[^>]+>/g, ''));
      return `<h${depth} id="${id}">${text}</h${depth}>\n`;
    },
  },
});

function slug(text: string) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-');
}

let mermaidLoad: Promise<typeof import('mermaid').default> | null = null;

/** Mermaid is large: it loads the first time a diagram shows. */
function loadMermaid() {
  mermaidLoad ??= import('mermaid').then((m) => m.default);
  return mermaidLoad;
}

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function isDark() {
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  if (scheme === 'dark') return true;
  if (scheme === 'light') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

let diagrams = 0;

/**
 * A Markdown file as it reads, beside or instead of its text: GitHub's flavour, code coloured by the theme, and
 * ```mermaid blocks drawn as diagrams in the theme's colours. Links to other files open them in the Code tab; web
 * links open in the browser.
 */
/** A link or image path of a Markdown file, as a path of the project: `../a.png` from `docs/b.md` is `a.png`. */
function resolve(from: string, target: string): string {
  const parts = from.split('/').slice(0, -1);
  for (const part of decodeURIComponent(target.split(/[?#]/)[0] ?? '').split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

export function MarkdownPreview({
  projectId,
  text,
  path,
  onOpenFile,
  inline = false,
}: {
  projectId: string;
  text: string;
  path: string;
  onOpenFile: (path: string) => void;
  /** Part of a page (a chat reply): no scroller and no page padding. */
  inline?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  // Typing re-renders a beat later, not at each key.
  const [source, setSource] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSource(text), 150);
    return () => clearTimeout(timer);
  }, [text]);

  const html = useMemo(() => {
    const raw = marked.parse(source, { async: false });
    return DOMPurify.sanitize(raw, { ADD_ATTR: ['id'] });
  }, [source]);

  useEffect(() => {
    const root = host.current;
    if (!root) return;
    root.innerHTML = html;
    // An object, so checks after an await read its value then.
    const run = { cancelled: false };
    const live = () => !run.cancelled;

    // Images of the project: the page cannot reach its files, so they come as data URLs.
    for (const img of root.querySelectorAll<HTMLImageElement>('img')) {
      const src = img.getAttribute('src') ?? '';
      if (!src || /^([a-z]+:|\/\/)/i.test(src)) continue;
      const file = src.startsWith('/') ? resolve('', src.slice(1)) : resolve(path, src);
      img.removeAttribute('src');
      void api.readImage(projectId, file).then(
        (url) => {
          if (live()) img.src = url;
        },
        () => {
          if (live()) img.alt = img.alt || file;
        },
      );
    }

    // In a chat, a code block gets a header: its language and a copy button (see `onClick`).
    if (inline) {
      for (const pre of root.querySelectorAll<HTMLElement>('pre')) {
        const code = pre.querySelector('code');
        const name = /language-([\w+#-]+)/.exec(code?.className ?? '')?.[1] ?? '';
        if (name === 'mermaid') continue;
        const block = document.createElement('div');
        block.className = 'code-block';
        const head = document.createElement('div');
        head.className = 'code-head';
        const label = document.createElement('span');
        label.textContent = name || 'text';
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'code-copy';
        copy.textContent = 'Copy';
        head.append(label, copy);
        pre.replaceWith(block);
        block.append(head, pre);
      }
      // Task boxes read as ticked or not, in the accent, rather than greyed out: they still take no click.
      for (const box of root.querySelectorAll<HTMLInputElement>('li > input[type="checkbox"]')) {
        box.disabled = false;
        box.tabIndex = -1;
        box.setAttribute('aria-readonly', 'true');
      }
    }

    // Code blocks, coloured with the editor's parsers.
    for (const code of root.querySelectorAll<HTMLElement>('pre > code[class*="language-"]')) {
      const name = /language-([\w+#-]+)/.exec(code.className)?.[1] ?? '';
      if (name === 'mermaid') continue;
      const description = LanguageDescription.matchLanguageName(languages, name, true);
      if (!description) continue;
      void description.load().then((support) => {
        if (!live()) return;
        const source = code.textContent;
        const tree = support.language.parser.parse(source);
        const out = document.createDocumentFragment();
        highlightCode(
          source,
          tree,
          classHighlighter,
          (piece, classes) => {
            if (!classes) {
              out.append(piece);
              return;
            }
            const span = document.createElement('span');
            span.className = classes;
            span.textContent = piece;
            out.append(span);
          },
          () => out.append('\n'),
        );
        code.replaceChildren(out);
      });
    }

    // Diagrams.
    const blocks = [...root.querySelectorAll<HTMLElement>('pre > code.language-mermaid')];
    if (blocks.length > 0) {
      void loadMermaid().then(async (mermaid) => {
        if (!live()) return;
        const font = cssVar('--ava-font-sans') || 'sans-serif';
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          // Labels as SVG text: HTML labels need <foreignObject>, which sanitizing removes.
          htmlLabels: false,
          flowchart: { htmlLabels: false },
          theme: 'base',
          fontFamily: font,
          themeVariables: {
            darkMode: isDark(),
            fontFamily: font,
            fontSize: '13px',
            background: cssVar('--ava-panel'),
            primaryColor: cssVar('--ava-active'),
            primaryTextColor: cssVar('--ava-fg'),
            primaryBorderColor: cssVar('--ava-border-strong'),
            secondaryColor: cssVar('--ava-hover'),
            tertiaryColor: cssVar('--ava-window'),
            lineColor: cssVar('--ava-muted'),
            textColor: cssVar('--ava-fg'),
            mainBkg: cssVar('--ava-active'),
            nodeBorder: cssVar('--ava-border-strong'),
            clusterBkg: cssVar('--ava-window'),
            clusterBorder: cssVar('--ava-border'),
            edgeLabelBackground: cssVar('--ava-panel'),
            noteBkgColor: cssVar('--ava-hover'),
            noteTextColor: cssVar('--ava-fg'),
            noteBorderColor: cssVar('--ava-border-strong'),
            actorBkg: cssVar('--ava-active'),
            actorBorder: cssVar('--ava-border-strong'),
            actorTextColor: cssVar('--ava-fg'),
            signalColor: cssVar('--ava-muted'),
            signalTextColor: cssVar('--ava-fg'),
            git0: cssVar('--ava-accent'),
            pie1: cssVar('--ava-accent'),
          },
        });
        for (const code of blocks) {
          const pre = code.parentElement;
          if (!pre || !live()) continue;
          const figure = document.createElement('figure');
          figure.className = 'mermaid-diagram';
          try {
            diagrams += 1;
            const { svg } = await mermaid.render(`ava-mermaid-${diagrams}`, code.textContent);
            if (!live()) return;
            figure.innerHTML = DOMPurify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true, html: true } });
          } catch (e) {
            figure.classList.add('mermaid-error');
            figure.textContent = `Mermaid: ${e instanceof Error ? e.message : String(e)}`;
          }
          pre.replaceWith(figure);
        }
      });
    }

    return () => {
      run.cancelled = true;
    };
  }, [html, path, projectId, inline]);

  function onClick(event: React.MouseEvent) {
    const copy = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.code-copy') : null;
    if (copy) {
      const code = copy.closest('.code-block')?.querySelector('code')?.textContent ?? '';
      void navigator.clipboard.writeText(code.replace(/\n$/, ''));
      copy.textContent = 'Copied';
      window.setTimeout(() => {
        copy.textContent = 'Copy';
      }, 1500);
      return;
    }
    const link = event.target instanceof Element ? event.target.closest('a') : null;
    const href = link?.getAttribute('href');
    if (!href) return;
    event.preventDefault();
    if (href.startsWith('#')) {
      host.current?.querySelector(`#${CSS.escape(decodeURIComponent(href.slice(1)))}`)?.scrollIntoView();
    } else if (/^[a-z]+:/i.test(href)) {
      void openUrl(href);
    } else {
      // Relative to the Markdown file.
      const file = resolve(path, href);
      if (file) onOpenFile(file);
    }
  }

  if (inline) {
    return (
      <div onClick={onClick}>
        <div ref={host} className="readme" />
      </div>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" onClick={onClick}>
      <div ref={host} className="readme mx-auto max-w-3xl px-8 py-6" />
    </div>
  );
}
