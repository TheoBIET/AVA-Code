import { Check } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';

import { AGENT_NAMES, type AgentKind, type Bot, type BotInput, errorMessage } from '@/lib/api';

import { MarkdownEditor } from '../MarkdownEditor';
import { COLORS } from '../ProjectBanner';
import { ProviderIcon } from '../ProviderIcon';
import { Button, Input } from '../ui';
import { BotAvatar } from './BotAvatar';

const RUNTIMES: AgentKind[] = ['claude', 'codex', 'cursor', 'antigravity'];

const field = 'flex flex-col gap-1.5';
const label = 'text-xs text-muted';

/**
 * Creates or edits a bot: its identity (name, role, face), what it is good at, the agents that may run it (the first
 * by default) and the instructions they get. A global bot changes for every project whose team it is in.
 */
export function BotEditor({
  bot,
  scope,
  onSave,
  onDelete,
  onClose,
}: {
  /** A bot to edit, or a template to start from (no id). */
  bot: BotInput | Bot;
  /** Where it lives: shown in the title. */
  scope: string;
  onSave: (bot: BotInput) => Promise<void>;
  /** Asks first; resolves to whether it was deleted. */
  onDelete?: () => Promise<boolean>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<BotInput>(() => ({
    id: bot.id ?? null,
    name: bot.name,
    role: bot.role,
    emoji: bot.emoji,
    color: bot.color || 'blue',
    description: bot.description,
    instructions: bot.instructions,
    skills: bot.skills,
    runtimes: bot.runtimes.length ? bot.runtimes : ['claude'],
    model: bot.model,
  }));
  const [skills, setSkills] = useState(bot.skills.join(', '));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (fields: Partial<BotInput>) => setDraft((d) => ({ ...d, ...fields }));

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const list = skills
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      await onSave({ ...draft, skills: list, model: draft.model?.trim() || null });
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  function toggleRuntime(kind: AgentKind) {
    const has = draft.runtimes.includes(kind);
    if (has && draft.runtimes.length === 1) return;
    set({ runtimes: has ? draft.runtimes.filter((r) => r !== kind) : [...draft.runtimes, kind] });
  }

  return (
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/50 p-6"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="bot-editor-title"
        onSubmit={(e) => void submit(e)}
        className="flex max-h-full w-full max-w-2xl animate-pop flex-col rounded-xl border border-border-strong bg-panel shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <header className="flex items-center gap-3 border-b border-border px-5 py-4">
          <BotAvatar bot={{ ...draft, id: draft.id ?? 'new', name: draft.name || '?' }} size={36} />
          <div className="min-w-0 flex-1">
            <h2 id="bot-editor-title" className="truncate text-[15px] font-semibold">
              {draft.id ? draft.name || 'Bot' : 'New bot'}
            </h2>
            <p className="text-xs text-muted">{scope}</p>
          </div>
        </header>

        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 py-4">
          <div className="grid grid-cols-[4.5rem_1fr] gap-3">
            <label className={field}>
              <span className={label}>Emoji</span>
              <Input
                value={draft.emoji}
                maxLength={4}
                onChange={(e) => set({ emoji: e.target.value })}
                className="text-center"
                aria-label="Emoji"
              />
            </label>
            <label className={field}>
              <span className={label}>Name</span>
              <Input
                value={draft.name}
                autoFocus
                required
                placeholder="Developer"
                onChange={(e) => set({ name: e.target.value })}
              />
            </label>
          </div>
          <label className={field}>
            <span className={label}>Role</span>
            <Input
              value={draft.role}
              placeholder="Fullstack developer"
              onChange={(e) => set({ role: e.target.value })}
            />
          </label>
          <fieldset className={field}>
            <legend className={`${label} mb-1.5`}>Colour</legend>
            <div className="flex flex-wrap gap-1.5">
              {COLORS.filter((c) => c.id !== 'auto').map((c) => (
                <button
                  key={c.id}
                  type="button"
                  title={c.label}
                  aria-label={c.label}
                  aria-pressed={draft.color === c.id}
                  onClick={() => set({ color: c.id })}
                  className="relative grid size-6 place-items-center"
                >
                  <BotAvatar bot={{ id: c.id, name: '', emoji: ' ', color: c.id }} size={24} />
                  {draft.color === c.id && <Check className="absolute size-3.5 text-foreground" strokeWidth={2.5} />}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset className={field}>
            <legend className={`${label} mb-1.5`}>Runs on (the first is the default)</legend>
            <div className="flex flex-wrap gap-1.5">
              {RUNTIMES.map((kind) => {
                const at = draft.runtimes.indexOf(kind);
                return (
                  <button
                    key={kind}
                    type="button"
                    aria-pressed={at >= 0}
                    onClick={() => toggleRuntime(kind)}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[13px] transition-colors duration-100 ${
                      at >= 0
                        ? 'border-accent/60 bg-accent/10 text-foreground'
                        : 'border-border-strong text-muted hover:bg-hover'
                    }`}
                  >
                    <ProviderIcon kind={kind} />
                    {AGENT_NAMES[kind]}
                    {at === 0 && draft.runtimes.length > 1 && <span className="text-xs text-muted">default</span>}
                  </button>
                );
              })}
            </div>
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            <label className={field}>
              <span className={label}>Skills, separated by commas</span>
              <Input value={skills} placeholder="TypeScript, React" onChange={(e) => setSkills(e.target.value)} />
            </label>
            <label className={field}>
              <span className={label}>Model (optional)</span>
              <Input
                value={draft.model ?? ''}
                placeholder="The runtime’s own"
                onChange={(e) => set({ model: e.target.value })}
              />
            </label>
          </div>
          <div className={field}>
            <span className={label}>Who it is</span>
            <div className="rounded-md border border-border-strong px-3 py-2">
              <MarkdownEditor
                value={draft.description}
                onChange={(description) => set({ description })}
                label="Who it is"
                placeholder="Its personality, what it cares about."
              />
            </div>
          </div>
          <div className={field}>
            <span className={label}>Instructions, given to the agent that runs it</span>
            <div className="rounded-md border border-border-strong px-3 py-2">
              <MarkdownEditor
                value={draft.instructions}
                onChange={(instructions) => set({ instructions })}
                label="Instructions"
                placeholder="How it works, in every project."
              />
            </div>
          </div>
          {error && <p className="text-danger">{error}</p>}
        </div>

        <footer className="flex items-center gap-2 border-t border-border px-5 py-3">
          {onDelete && (
            <Button
              variant="danger"
              onClick={() =>
                void onDelete().then(
                  (deleted) => deleted && onClose(),
                  (e: unknown) => setError(errorMessage(e)),
                )
              }
            >
              Delete…
            </Button>
          )}
          <span className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={busy || !draft.name.trim()}>
            {draft.id ? 'Save' : 'Create bot'}
          </Button>
        </footer>
      </form>
    </div>
  );
}
