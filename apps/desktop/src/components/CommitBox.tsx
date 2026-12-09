import { GitCommitHorizontal, Sparkles } from 'lucide-react';
import { useState } from 'react';

import { api, errorMessage } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import {
  COMMIT_AGENT_KEY,
  COMMIT_MODEL_KEY,
  COMMIT_PROMPT_KEY,
  COMMIT_SKILL_KEY,
  DEFAULT_COMMIT_PROMPT,
  DEFAULT_COMMIT_SKILL,
  GITMOJIS,
} from '@/lib/gitmoji';

const text = (value: unknown, fallback: string) => (typeof value === 'string' && value.trim() ? value : fallback);

/**
 * Above the Changes list: the commit's message, a gitmoji to start it, a message written by the agent from the diff
 * and the commit skill (Settings → Commits), and the commit, of the staged changes or of all of them.
 */
export function CommitBox({ projectId, onCommitted }: { projectId: string; onCommitted: () => void }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<'generate' | 'commit' | null>(null);
  const [note, setNote] = useState<{ error: boolean; text: string } | null>(null);
  const [picking, setPicking] = useState(false);
  const agent = useSettingValue(COMMIT_AGENT_KEY) === 'codex' ? 'codex' : 'claude';
  const model = useSettingValue(COMMIT_MODEL_KEY);
  const prompt = text(useSettingValue(COMMIT_PROMPT_KEY), DEFAULT_COMMIT_PROMPT);
  const source = text(useSettingValue(COMMIT_SKILL_KEY), DEFAULT_COMMIT_SKILL);

  // Claude Code's fastest model by default: a commit message needs no more.
  const defaultModel = agent === 'claude' ? 'haiku' : null;

  async function generate() {
    setBusy('generate');
    setNote(null);
    try {
      const skill = await api.commitSkill(source);
      setMessage(
        await api.generateCommitMessage(
          projectId,
          agent,
          typeof model === 'string' ? model : defaultModel,
          prompt,
          skill,
        ),
      );
    } catch (e) {
      setNote({ error: true, text: errorMessage(e) });
    }
    setBusy(null);
  }

  async function commit() {
    setBusy('commit');
    setNote(null);
    try {
      const hash = await api.commitChanges(projectId, message);
      setMessage('');
      setNote({ error: false, text: `Committed ${hash}.` });
      onCommitted();
    } catch (e) {
      setNote({ error: true, text: errorMessage(e) });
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
        <textarea
          aria-label="Commit message"
          placeholder="✨ Message (⌘↵ to commit)"
          rows={message.includes('\n') ? 4 : 2}
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && e.metaKey && message.trim()) void commit();
          }}
          className="block w-full resize-none bg-transparent px-2 pt-1.5 pb-7 text-[13px] outline-none placeholder:text-faint"
        />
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
            <Sparkles className={`size-3.5 ${busy === 'generate' ? 'animate-pulse text-accent' : ''}`} />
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
      <button
        type="button"
        disabled={!message.trim() || busy !== null}
        onClick={() => void commit()}
        className="flex h-7 items-center justify-center gap-1.5 rounded-md bg-accent text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
      >
        <GitCommitHorizontal className="size-3.5" />
        {busy === 'commit' ? 'Committing…' : 'Commit'}
      </button>
      {note && <p className={`text-xs ${note.error ? 'text-danger' : 'text-muted'}`}>{note.text}</p>}
    </div>
  );
}
