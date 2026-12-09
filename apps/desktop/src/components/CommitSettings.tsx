import { openUrl } from '@tauri-apps/plugin-opener';
import { ExternalLink, Search } from 'lucide-react';
import { useState } from 'react';

import { GITMOJI_SITE, GITMOJIS } from '@/lib/gitmoji';

/** Settings → Commits: gitmoji, AVA Code's convention, with every emoji, its code, when to use it and an example. */
export function CommitSettings() {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q
    ? GITMOJIS.filter((g) => `${g.emoji} ${g.code} ${g.description} ${g.example}`.toLowerCase().includes(q))
    : GITMOJIS;
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-[15px] font-semibold">Gitmoji</h3>
        <p className="max-w-[65ch] text-muted">
          Commits start with an emoji that says what kind of change they are, then a short message in the imperative:{' '}
          <code className="rounded bg-hover px-1 font-mono text-xs">✨ add a gitmoji picker</code>. AVA Code follows the
          convention of{' '}
          <button
            type="button"
            onClick={() => void openUrl(GITMOJI_SITE)}
            className="inline-flex items-center gap-0.5 text-accent hover:underline"
          >
            gitmoji.dev <ExternalLink className="size-3" />
          </button>
          .
        </p>
      </div>
      <label className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
        <input
          type="search"
          aria-label="Search the gitmojis"
          placeholder={`Search ${GITMOJIS.length} gitmojis`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-8 w-full rounded-md border border-border bg-transparent pr-2 pl-8 text-[13px] outline-none focus:border-accent"
        />
      </label>
      <table className="w-full border-separate border-spacing-0 text-[13px]">
        <thead className="text-left text-xs text-muted">
          <tr>
            <th className="w-10 border-b border-border py-2 font-medium">
              <span className="sr-only">Emoji</span>
            </th>
            <th className="border-b border-border py-2 font-medium">Code</th>
            <th className="border-b border-border py-2 font-medium">When</th>
            <th className="border-b border-border py-2 font-medium">Example</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((g) => (
            <tr key={g.code} className="align-top hover:bg-hover/50">
              <td className="border-b border-border py-2 text-lg leading-none">{g.emoji}</td>
              <td className="border-b border-border py-2 pr-3 font-mono text-xs whitespace-nowrap text-muted">
                {g.code}
              </td>
              <td className="border-b border-border py-2 pr-3">
                {g.description}
                {g.semver && <span className="ml-1.5 text-xs text-faint">{g.semver}</span>}
              </td>
              <td className="border-b border-border py-2 font-mono text-xs text-muted">
                {g.emoji} {g.example}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.length === 0 && <p className="text-muted">No gitmoji for “{query}”.</p>}
    </section>
  );
}
