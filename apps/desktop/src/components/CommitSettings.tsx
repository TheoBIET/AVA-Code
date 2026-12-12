import { ArrowSquareOutIcon, MagnifyingGlassIcon } from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { useState } from 'react';

import { useSettingValue } from '@/lib/appearance';
import {
  COMMIT_AGENT_KEY,
  type QuickAgent,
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
import { ProviderIcon } from './ProviderIcon';
import { Card, type Choice, Choices, Row, Section, TextSetting, save } from './SettingsParts';

const WRITERS: Choice<QuickAgent>[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    detail: 'Uses Haiku unless you pick a model.',
    icon: <ProviderIcon kind="claude" className="size-[18px]" />,
  },
  {
    id: 'codex',
    label: 'Codex',
    detail: "Uses Codex's default model.",
    icon: <ProviderIcon kind="codex" className="size-[18px] text-series-codex" />,
  },
  {
    id: 'cursor',
    label: 'Cursor',
    detail: "Uses Cursor's default model.",
    icon: <ProviderIcon kind="cursor" className="size-[18px]" />,
  },
];

/** How the commit box writes messages: the agent, its model, the skill its rules come from, and the prompt. */
export function CommitWriting() {
  const agent = quickAgent(useSettingValue(COMMIT_AGENT_KEY));
  const model = useSettingValue(COMMIT_MODEL_KEY);
  const skill = useSettingValue(COMMIT_SKILL_KEY);
  const saved = useSettingValue(COMMIT_PROMPT_KEY);
  const prompt = typeof saved === 'string' && saved.trim() ? saved : DEFAULT_COMMIT_PROMPT;
  return (
    <Section
      title="Commit messages"
      detail="In Changes, the ✦ button asks an agent to write the message from your diff, following the rules of a commit skill."
    >
      <Choices
        label="Written by"
        value={agent}
        options={WRITERS}
        onChange={(v) => save(COMMIT_AGENT_KEY, v)}
        columns={3}
      />
      <Card>
        <Row label="Model" detail="Leave empty for the agent's default.">
          <TextSetting
            settingKey={COMMIT_MODEL_KEY}
            value={model}
            label="Commit model"
            placeholder={agent === 'claude' ? 'haiku' : 'default'}
          />
        </Row>
        <Row
          label="Commit rules"
          detail="A skill on GitHub, as owner/repo/skill. Without GitHub, AVA uses its own copy of gitmoji."
        >
          <TextSetting
            settingKey={COMMIT_SKILL_KEY}
            value={skill}
            label="Commit rules skill"
            placeholder={DEFAULT_COMMIT_SKILL}
            className="w-64"
          />
        </Row>
      </Card>
      <div className="flex flex-col gap-1" data-setting="Prompt">
        <span className="font-medium">Prompt</span>
        <span className="text-[13px] text-muted">Sent first, followed by the skill's rules and the diff.</span>
        <div className="mt-1 rounded-md border border-border px-3 py-2">
          <MarkdownEditor
            label="Commit prompt"
            value={prompt}
            onSave={(t) => save(COMMIT_PROMPT_KEY, t.trim() === DEFAULT_COMMIT_PROMPT.trim() ? null : t)}
          />
        </div>
      </div>
    </Section>
  );
}

/** Settings › Gitmoji: AVA Code's commit convention, with every emoji, its code, when to use it and an example. */
export function CommitSettings() {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = q
    ? GITMOJIS.filter((g) => `${g.emoji} ${g.code} ${g.description} ${g.example}`.toLowerCase().includes(q))
    : GITMOJIS;
  return (
    <Section
      title="Gitmoji"
      detail={
        <>
          Each commit starts with an emoji for the kind of change, then a short message:{' '}
          <code className="rounded bg-hover px-1 font-mono text-xs">✨ add a gitmoji picker</code>. The list comes from{' '}
          <button
            type="button"
            onClick={() => void openUrl(GITMOJI_SITE)}
            className="inline-flex items-center gap-0.5 text-accent hover:underline"
          >
            gitmoji.dev <ArrowSquareOutIcon className="size-3" />
          </button>
          .
        </>
      }
    >
      <label className="relative">
        <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
        <input
          type="search"
          aria-label="Search the gitmojis"
          placeholder={`Search ${GITMOJIS.length} gitmojis`}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="h-8 w-full rounded-md border border-border bg-transparent pr-2 pl-8 text-[13px] outline-none focus:border-accent"
        />
      </label>
      {/* Cards, not a table: three to a row on the wide dialog, one in a narrow one. */}
      <ul className="grid gap-2.5 @2xl:grid-cols-2 @4xl:grid-cols-3">
        {shown.map((g) => (
          <li
            key={g.code}
            className="flex min-w-0 items-start gap-3 rounded-plate bg-panel px-3.5 py-3 shadow-[inset_0_0_0_1px_var(--color-border)]"
          >
            <span className="text-xl leading-none">{g.emoji}</span>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-[13px] leading-snug font-medium">
                {g.description}
                {g.semver && <span className="ml-1.5 text-xs font-normal text-faint">{g.semver}</span>}
              </span>
              <span className="truncate font-mono text-xs text-muted" title={g.code}>
                {g.code}
              </span>
              <span className="truncate font-mono text-xs text-faint" title={g.example}>
                {g.emoji} {g.example}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {shown.length === 0 && <p className="text-muted">No gitmoji matches "{query}".</p>}
    </Section>
  );
}
