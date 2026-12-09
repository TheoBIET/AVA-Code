import { openUrl } from '@tauri-apps/plugin-opener';
import { ExternalLink, Search } from 'lucide-react';
import { useState } from 'react';

import { api } from '@/lib/api';
import { loadSettings, useSettingValue } from '@/lib/appearance';
import {
  COMMIT_AGENT_KEY,
  quickAgent,
  COMMIT_MODEL_KEY,
  COMMIT_PROMPT_KEY,
  COMMIT_SKILL_KEY,
  DEFAULT_COMMIT_PROMPT,
  DEFAULT_COMMIT_SKILL,
  GITMOJI_SITE,
  GITMOJIS,
} from '@/lib/gitmoji';

import { MarkdownEditor } from './MarkdownEditor';

const set = (key: string, value: unknown) => void api.setSetting(key, value).then(loadSettings);

/** A one-line setting saved as it loses focus; empty goes back to the default. */
export function Field({
  label,
  detail,
  settingKey,
  placeholder,
}: {
  label: string;
  detail: string;
  settingKey: string;
  placeholder: string;
}) {
  const value = useSettingValue(settingKey);
  return (
    <label className="flex flex-col gap-1">
      <span className="font-medium">{label}</span>
      <span className="text-[13px] leading-snug text-muted">{detail}</span>
      <input
        key={String(value)}
        defaultValue={typeof value === 'string' ? value : ''}
        placeholder={placeholder}
        onBlur={(e) => set(settingKey, e.target.value.trim() || null)}
        className="mt-1 h-9 rounded-md border border-border bg-window px-3 font-mono text-[13px] outline-none placeholder:text-faint focus:border-accent"
      />
    </label>
  );
}

/** How the commit box writes messages: the agent, its model, the skill its rules come from, and the prompt. */
export function CommitWriting() {
  const agent = quickAgent(useSettingValue(COMMIT_AGENT_KEY));
  const saved = useSettingValue(COMMIT_PROMPT_KEY);
  const prompt = typeof saved === 'string' && saved.trim() ? saved : DEFAULT_COMMIT_PROMPT;
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-[15px] font-semibold">Commit messages</h3>
        <p className="max-w-[65ch] text-muted">
          In Changes, ✦ writes the message from the diff, following the rules of the commit skill.
        </p>
      </div>
      <div role="radiogroup" aria-label="Written by" className="flex gap-1.5">
        {(['claude', 'codex', 'cursor'] as const).map((kind) => (
          <button
            key={kind}
            type="button"
            role="radio"
            aria-checked={agent === kind}
            onClick={() => set(COMMIT_AGENT_KEY, kind)}
            className="rounded-md border border-border px-3 py-1.5 text-[13px] hover:border-border-strong aria-checked:border-accent aria-checked:bg-accent/6"
          >
            {{ claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor' }[kind]}
          </button>
        ))}
      </div>
      <Field
        label="Model"
        detail={
          {
            claude: 'Haiku when empty: quick and enough for a message.',
            codex: 'Codex’s own when empty.',
            cursor: 'Cursor’s own when empty (cursor-agent --model, e.g. sonnet-4).',
          }[agent]
        }
        settingKey={COMMIT_MODEL_KEY}
        placeholder={agent === 'claude' ? 'haiku' : 'default'}
      />
      <Field
        label="Rules from the skill"
        detail="owner/repo/skill on GitHub, read through gh. Without GitHub, AVA uses its own copy of gitmoji."
        settingKey={COMMIT_SKILL_KEY}
        placeholder={DEFAULT_COMMIT_SKILL}
      />
      <div className="flex flex-col gap-1">
        <span className="font-medium">Prompt</span>
        <span className="text-xs text-muted">Sent first; the skill’s rules and the diff follow it.</span>
        <div className="mt-1 rounded-md border border-border px-3 py-2">
          <MarkdownEditor
            label="Commit prompt"
            value={prompt}
            onSave={(t) => set(COMMIT_PROMPT_KEY, t.trim() === DEFAULT_COMMIT_PROMPT.trim() ? null : t)}
          />
        </div>
      </div>
    </section>
  );
}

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
