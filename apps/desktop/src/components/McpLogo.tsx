import { useEffect, useState } from 'react';

import { api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';

/** Words in a server's name, package or command, and the site whose icon stands for it. */
const KNOWN: [RegExp, string][] = [
  [/github/, 'github.com'],
  [/gitlab/, 'gitlab.com'],
  [/playwright/, 'playwright.dev'],
  [/puppeteer/, 'pptr.dev'],
  [/figma/, 'figma.com'],
  [/linear/, 'linear.app'],
  [/notion/, 'notion.so'],
  [/slack/, 'slack.com'],
  [/sentry/, 'sentry.io'],
  [/stripe/, 'stripe.com'],
  [/supabase/, 'supabase.com'],
  [/postgres/, 'postgresql.org'],
  [/sqlite/, 'sqlite.org'],
  [/context7/, 'context7.com'],
  [/firecrawl/, 'firecrawl.dev'],
  [/vercel/, 'vercel.com'],
  [/cloudflare/, 'cloudflare.com'],
  [/atlassian|jira|confluence/, 'atlassian.com'],
  [/brave/, 'brave.com'],
  [/\bexa\b/, 'exa.ai'],
  [/docker/, 'docker.com'],
  [/mongo/, 'mongodb.com'],
  [/redis/, 'redis.io'],
  [/shadcn/, 'ui.shadcn.com'],
  [/chrome/, 'developer.chrome.com'],
  [/hubspot/, 'hubspot.com'],
  [/asana/, 'asana.com'],
  [/airtable/, 'airtable.com'],
  [/zapier/, 'zapier.com'],
  [/neon/, 'neon.tech'],
  [/prisma/, 'prisma.io'],
  [/aws/, 'aws.amazon.com'],
  [/google|gdrive|gmail/, 'google.com'],
  [/openai/, 'openai.com'],
  [/@modelcontextprotocol|server-(memory|filesystem|fetch|sequential|everything|time|git)/, 'modelcontextprotocol.io'],
];

/** The site whose icon stands for a server: its remote host, else a known word in what describes it. */
export function logoDomain(words: (string | null | undefined)[], url?: string | null): string | null {
  if (url) {
    try {
      const host = new URL(url).hostname;
      if (host !== 'localhost' && !host.startsWith('127.')) return host.replace(/^(mcp|api)\./, '');
    } catch {
      // Not a URL: the words decide.
    }
  }
  const text = words.filter(Boolean).join(' ').toLowerCase();
  return KNOWN.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

const pending = new Map<string, Promise<string | null>>();

function iconOf(domain: string): Promise<string | null> {
  let promise = pending.get(domain);
  if (!promise) {
    promise = api.linkIcon(domain).then(
      (icon) => keep(`mcp-logo:${domain}`, icon ?? ''),
      () => '',
    );
    pending.set(domain, promise);
  }
  return promise.then((icon) => icon || null);
}

/** A server's logo, in a squircle: its site's icon, or its initial. */
export function McpLogo({
  name,
  domain,
  className = 'size-9 rounded-[10px] text-[13px]',
}: {
  name: string;
  domain: string | null;
  className?: string;
}) {
  const [icon, setIcon] = useState<string | null>(() => (domain ? peek<string>(`mcp-logo:${domain}`) || null : null));

  useEffect(() => {
    if (!domain) {
      setIcon(null);
      return undefined;
    }
    let live = true;
    void iconOf(domain).then((found) => live && setIcon(found));
    return () => {
      live = false;
    };
  }, [domain]);

  if (icon) {
    return (
      <span className={`grid shrink-0 place-items-center overflow-hidden border border-border bg-white ${className}`}>
        <img src={icon} alt="" className="size-[62%] object-contain" />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className={`grid shrink-0 place-items-center border border-border bg-active font-semibold text-muted uppercase ${className}`}
    >
      {name.replace(/^@?[^a-z0-9]*/i, '').charAt(0) || '?'}
    </span>
  );
}
