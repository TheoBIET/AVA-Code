import { openUrl } from '@tauri-apps/plugin-opener';
import DOMPurify from 'dompurify';
import { Marked } from 'marked';
import { type ReactNode, useMemo } from 'react';

/** Opens a link, unless the page is being arranged. */
export function useOpen(editing: boolean) {
  return (url: string) => {
    if (!editing) void openUrl(url);
  };
}

/** The small title at the top of a block. */
export function Title({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <h3 className="flex shrink-0 items-baseline gap-2 text-xs font-medium text-muted">
      <span className="truncate">{children}</span>
      {aside && <span className="ml-auto shrink-0 font-normal text-faint tabular-nums">{aside}</span>}
    </h3>
  );
}

const marked = new Marked({ gfm: true, breaks: true });

/** Markdown as the README shows it: sanitised, links opened in the browser. */
export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const html = useMemo(() => DOMPurify.sanitize(marked.parse(text, { async: false })), [text]);
  return (
    <div
      className={`readme ${className}`}
      onClick={(e) => {
        const link = e.target instanceof Element ? e.target.closest('a') : null;
        if (!link) return;
        e.preventDefault();
        const href = link.getAttribute('href');
        if (href && /^(https?:|mailto:)/.test(href)) void openUrl(href);
      }}
      // Sanitised by DOMPurify.
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

/** A size drawn as its shape on the grid: a square for 1 × 1, a bar for 2 × 1, a large square for 2 × 2. */
export function SizeGlyph({ w, h }: { w: number; h: number }) {
  return (
    <span
      className="rounded-[2px] border-[1.5px] border-current"
      style={{ width: w * 4 + (w - 1) * 1.5 + 3, height: h * 4 + (h - 1) * 1.5 + 3 }}
    />
  );
}
