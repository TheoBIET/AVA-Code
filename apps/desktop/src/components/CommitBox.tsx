import { CaretDownIcon, GitCommitIcon, SparkleIcon } from '@getnothing/icons';
import { useState } from 'react';

import { api } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import {
  COMMIT_AGENT_KEY,
  quickAgent,
  COMMIT_MODEL_KEY,
  COMMIT_PROMPT_KEY,
  COMMIT_SKILL_KEY,
  DEFAULT_COMMIT_PROMPT,
  DEFAULT_COMMIT_SKILL,
  GITMOJIS,
  quickModel,
} from '@/lib/gitmoji';
import { notify } from '@/lib/notify';
import { keyLabel } from '@/lib/platform';

import { MarkdownEditor, plainText } from './MarkdownEditor';
import { useOverlay } from './Overlay';

const text = (value: unknown, fallback: string) => (typeof value === 'string' && value.trim() ? value : fallback);

/**
 * Above the Changes list: the commit's message, a gitmoji to start it, a message written by the agent from the diff
 * and the commit skill (Settings → Commits), and the commit of the staged changes: with none staged, it asks before
 * taking all of them. Its menu amends the last commit, or pushes right after.
 */
export function CommitBox({
  projectId,
  staged,
  changes,
  canAmend,
  onCommitted,
}: {
  projectId: string;
  /** How many files are staged, and how many changed but not staged. */
  staged: number;
  changes: number;
  /** There is a last commit to amend. */
  canAmend: boolean;
  /** `push`: the commit should go to the upstream now. */
  onCommitted: (push: boolean) => void;
}) {
  const { openMenu, choose } = useOverlay();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<'generate' | 'commit' | null>(null);
  // What the last commit was: its hash. Failures go to a toast.
  const [note, setNote] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const agent = quickAgent(useSettingValue(COMMIT_AGENT_KEY));
  const model = useSettingValue(COMMIT_MODEL_KEY);
  const prompt = text(useSettingValue(COMMIT_PROMPT_KEY), DEFAULT_COMMIT_PROMPT);
  const source = text(useSettingValue(COMMIT_SKILL_KEY), DEFAULT_COMMIT_SKILL);

  async function generate() {
    setBusy('generate');
    setNote(null);
    try {
      const skill = await api.commitSkill(source);
      setMessage(await api.generateCommitMessage(projectId, agent, quickModel(agent, model), prompt, skill));
    } catch (e) {
      notify.error('Couldn’t write the message', e, { retry: generate });
    }
    setBusy(null);
  }

  const commitLabel = staged === 0 ? 'Commit all' : 'Commit';

  async function commit(how: { amend?: boolean; push?: boolean } = {}) {
    let all = false;
    if (staged === 0 && !how.amend) {
      if (changes === 0) return;
      const choice = await choose({
        title: 'Nothing is staged',
        body: `Stage all ${changes} changes and commit them?`,
        choices: [{ id: 'all', label: 'Stage all and commit' }],
      });
      if (choice !== 'all') return;
      all = true;
    }
    // Optimistic: the box empties at once, and gets the message back if git refuses it.
    const typed = message;
    setBusy('commit');
    setNote(null);
    setMessage('');
    try {
      const hash = await api.scmCommit(projectId, plainText(typed), how.amend ?? false, all);
      setNote(`${how.amend ? 'Amended' : 'Committed'} ${hash}.`);
      onCommitted(how.push ?? false);
    } catch (e) {
      setMessage(typed);
      notify.error(how.amend ? 'Couldn’t amend the commit' : 'Couldn’t commit', e);
    }
    setBusy(null);
  }

  function pick(emoji: string) {
    const rest = message.replace(/^\p{Extended_Pictographic}️?\s*/u, '');
    setMessage(`${emoji} ${rest}`);
    setPicking(false);
  }

  return (
    <div className="flex flex-col gap-1.5 px-2 pb-2">
      <div className="relative rounded-md border border-border focus-within:border-accent">
        <div className="commit-message max-h-48 min-h-14 overflow-y-auto px-2 pt-1.5 pb-7 text-[13px]">
          <MarkdownEditor
            label="Commit message"
            placeholder={keyLabel('✨ Message (⌘↵ to commit)')}
            value={message}
            onChange={setMessage}
            onSubmit={() => {
              if (message.trim() && busy === null) void commit();
            }}
          />
        </div>
        <div className="absolute right-1 bottom-1 flex gap-0.5">
          <button
            type="button"
            title="Start with a gitmoji"
            aria-label="Start with a gitmoji"
            onClick={() => setPicking((p) => !p)}
            className="grid size-6 place-items-center rounded text-sm hover:bg-hover"
          >
            {message.match(/^\p{Extended_Pictographic}️?/u)?.[0] ?? '✨'}
          </button>
          <button
            type="button"
            title={`Write the message with ${agent === 'claude' ? 'Claude Code' : 'Codex'}`}
            aria-label="Write the message"
            disabled={busy !== null}
            onClick={() => void generate()}
            className="grid size-6 place-items-center rounded text-muted hover:bg-hover hover:text-foreground disabled:opacity-50"
          >
            <SparkleIcon className={`size-3.5 ${busy === 'generate' ? 'animate-pulse text-accent' : ''}`} />
          </button>
        </div>
        {picking && (
          <ul
            aria-label="Gitmojis"
            className="absolute top-full right-0 left-0 z-20 mt-1 max-h-64 animate-pop overflow-y-auto rounded-md border border-border-strong bg-panel py-1 shadow-[0_8px_24px_rgb(0_0_0/0.25)]"
          >
            {GITMOJIS.map((g) => (
              <li key={g.code}>
                <button
                  type="button"
                  onClick={() => pick(g.emoji)}
                  className="flex w-full items-center gap-2 px-2 py-1 text-left text-xs hover:bg-hover"
                >
                  <span className="text-sm">{g.emoji}</span>
                  <span className="truncate">{g.description}</span>
                  <span className="ml-auto shrink-0 font-mono text-faint">{g.code}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex h-7 overflow-hidden rounded-md bg-accent text-xs font-medium text-on-accent">
        <button
          type="button"
          disabled={!message.trim() || busy !== null}
          onClick={() => void commit()}
          title={staged === 0 ? 'Commit all the changes' : `Commit the ${staged} staged files`}
          className="flex flex-1 items-center justify-center gap-1.5 hover:bg-accent-hover disabled:opacity-50"
        >
          <GitCommitIcon className="size-3.5" />
          {busy === 'commit' ? 'Committing…' : commitLabel}
        </button>
        <button
          type="button"
          aria-label="More ways to commit"
          title="More ways to commit"
          disabled={busy !== null}
          onClick={(e) =>
            openMenu(e, [
              { label: 'Commit and push', disabled: !message.trim(), onSelect: () => void commit({ push: true }) },
              {
                label: 'Amend the last commit',
                hint: message.trim() ? 'With this message' : 'Keeping its message',
                disabled: !canAmend,
                onSelect: () => void commit({ amend: true }),
              },
            ])
          }
          className="grid w-7 place-items-center border-l border-on-accent/25 hover:bg-accent-hover disabled:opacity-50"
        >
          <CaretDownIcon className="size-3.5" />
        </button>
      </div>
      {note && <p className="text-xs text-muted">{note}</p>}
    </div>
  );
}
