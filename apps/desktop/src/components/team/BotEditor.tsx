import { Check, ChevronRight, ImageUp, Shuffle } from 'lucide-react';
import { type ChangeEvent, type FormEvent, useEffect, useRef, useState } from 'react';

import { AGENT_NAMES, type AgentKind, type Bot, type BotInput } from '@/lib/api';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';

import { MarkdownEditor } from '../MarkdownEditor';
import { COLORS, inkFor } from '../ProjectBanner';
import { ProviderIcon } from '../ProviderIcon';
import { Tabs } from '../Tabs';
import { Button, IconButton, Input } from '../ui';
import { BotAvatar } from './BotAvatar';
import { FACE_LABEL, FACE_STYLES, newSeed, parseFace } from './botFaces';

const RUNTIMES: AgentKind[] = ['claude', 'codex', 'cursor', 'antigravity'];
const EMOJIS = ['🤖', '🛠️', '🎨', '🔍', '🧪', '📐', '🚀', '✍️', '🛡️', '🧭', '🦉', '🐙', '🦊', '🐝', '⚡️', '🌱'];

const field = 'flex flex-col gap-1.5';
const label = 'text-xs text-muted';

type AvatarKind = 'face' | 'emoji' | 'image';

/** A new bot: a robot face and a colour of its own, the rest to fill in. */
export function blankBot(runtimes: AgentKind[] = ['claude', 'codex']): BotInput {
  const colors = COLORS.filter((c) => c.hue !== null && c.hue >= 0);
  return {
    id: null,
    name: '',
    role: '',
    emoji: '🤖',
    avatar: `bot:${newSeed()}`,
    color: colors[Math.floor(Math.random() * colors.length)]?.id ?? 'blue',
    description: '',
    instructions: '',
    skills: [],
    runtimes,
    model: null,
  };
}

/** How the bot's face is made: a new bot starts on a drawn face, an older one without an avatar has its emoji. */
function kindOf(bot: BotInput | Bot): AvatarKind {
  if (parseFace(bot.avatar)) return 'face';
  if (bot.avatar.startsWith('data:')) return 'image';
  return bot.id ? 'emoji' : 'face';
}

/** Eight faces to choose from: two of each style, the bot's own first when it has one. */
function faceChoices(current: string): string[] {
  const own = parseFace(current) ? [current] : [];
  const fresh = FACE_STYLES.flatMap((style) => [`${style}:${newSeed()}`, `${style}:${newSeed()}`]);
  return [...own, ...fresh].slice(0, 8);
}

/**
 * Creates or edits a bot: its face first (a drawn one, an emoji or a picture), its name and role; the agents that may
 * run it, its skills and its instructions wait under "Advanced". A global bot changes for every project.
 */
export function BotEditor({
  bot,
  scope,
  onSave,
  onDelete,
  onClose,
}: {
  /** A bot to edit, or a new one (no id). */
  bot: BotInput | Bot;
  /** Where it lives: shown under the title. */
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
    avatar: bot.avatar,
    color: bot.color || 'blue',
    description: bot.description,
    instructions: bot.instructions,
    skills: bot.skills,
    runtimes: bot.runtimes.length ? bot.runtimes : ['claude'],
    model: bot.model,
  }));
  const [kind, setKind] = useState<AvatarKind>(() => kindOf(bot));
  const [faces, setFaces] = useState(() => faceChoices(bot.avatar));
  const [skills, setSkills] = useState(bot.skills.join(', '));
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const set = (fields: Partial<BotInput>) => setDraft((d) => ({ ...d, ...fields }));
  const preview = { ...draft, id: draft.id ?? 'new', name: draft.name || '?' };

  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  // Closes at once; a failure says why in a toast whose Retry saves the same bot again.
  function submit(event: FormEvent) {
    event.preventDefault();
    const list = skills
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const input = { ...draft, skills: list, model: draft.model?.trim() || null };
    onClose();
    void optimistic({
      call: () => onSave(input),
      error: draft.id ? `Couldn’t save ${input.name.trim() || 'the bot'}` : 'Couldn’t create the bot',
    });
  }

  function toggleRuntime(agent: AgentKind) {
    const has = draft.runtimes.includes(agent);
    if (has && draft.runtimes.length === 1) return;
    set({ runtimes: has ? draft.runtimes.filter((r) => r !== agent) : [...draft.runtimes, agent] });
  }

  function chooseKind(next: AvatarKind) {
    setKind(next);
    if (next === 'face' && !parseFace(draft.avatar)) set({ avatar: faces[0] ?? `bot:${newSeed()}` });
    if (next === 'emoji') set({ avatar: '', emoji: draft.emoji || '🤖' });
    if (next === 'image' && !draft.avatar.startsWith('data:')) upload.current?.click();
  }

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      set({ avatar: await squarePicture(file) });
      setKind('image');
    } catch {
      setError('This file is not an image AVA can read.');
    }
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
        className="flex max-h-full w-full max-w-lg animate-pop flex-col rounded-xl border border-border-strong bg-panel shadow-[0_16px_48px_rgb(0_0_0/0.3)]"
      >
        <header className="flex flex-col gap-0.5 px-5 pt-4 pb-3">
          <h2 id="bot-editor-title" className="truncate text-[15px] font-semibold">
            {draft.id ? draft.name || 'Bot' : 'New bot'}
          </h2>
          <p className="text-xs text-muted">{scope}</p>
        </header>

        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pb-4">
          <section className="flex gap-4" aria-label="Avatar">
            <BotAvatar bot={preview} size={72} />
            <div className="flex min-w-0 flex-1 flex-col gap-2.5">
              <Tabs<AvatarKind>
                label="Avatar"
                value={kind}
                onChange={chooseKind}
                options={[
                  { id: 'face', label: 'Face' },
                  { id: 'emoji', label: 'Emoji' },
                  { id: 'image', label: 'Image' },
                ]}
                className="self-start"
              />
              {kind === 'face' && (
                <div className="flex items-center gap-1.5">
                  <div className="grid grid-cols-8 gap-1.5">
                    {faces.map((face) => {
                      const style = parseFace(face)?.style;
                      return (
                        <button
                          key={face}
                          type="button"
                          title={style ? FACE_LABEL[style] : undefined}
                          aria-label={style ? FACE_LABEL[style] : 'Face'}
                          aria-pressed={draft.avatar === face}
                          onClick={() => set({ avatar: face })}
                          className={`rounded-[10px] p-0.5 ring-accent transition-colors duration-100 ${
                            draft.avatar === face ? 'ring-2' : 'hover:bg-hover'
                          }`}
                        >
                          <BotAvatar bot={{ ...preview, avatar: face }} size={30} />
                        </button>
                      );
                    })}
                  </div>
                  <IconButton
                    label="Other faces"
                    onClick={() => {
                      const next = faceChoices('');
                      setFaces(next);
                      const style = parseFace(draft.avatar)?.style;
                      set({ avatar: next.find((f) => f.startsWith(`${style}:`)) ?? next[0] ?? draft.avatar });
                    }}
                  >
                    <Shuffle />
                  </IconButton>
                </div>
              )}
              {kind === 'emoji' && (
                <div className="flex flex-wrap items-center gap-1">
                  <Input
                    value={draft.emoji}
                    maxLength={4}
                    onChange={(e) => set({ emoji: e.target.value, avatar: '' })}
                    className="w-12 text-center"
                    aria-label="Emoji"
                  />
                  {EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => set({ emoji, avatar: '' })}
                      aria-pressed={draft.emoji === emoji}
                      className={`grid size-7 place-items-center rounded-md text-base transition-colors duration-100 ${
                        draft.emoji === emoji ? 'bg-active' : 'hover:bg-hover'
                      }`}
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              )}
              {kind === 'image' && (
                <div className="flex items-center gap-2">
                  <Button onClick={() => upload.current?.click()}>
                    <ImageUp /> {draft.avatar.startsWith('data:') ? 'Another image…' : 'Choose an image…'}
                  </Button>
                  <span className="text-xs text-muted">Cropped to a square.</span>
                </div>
              )}
              <input ref={upload} type="file" accept="image/*" className="hidden" onChange={(e) => void onFile(e)} />
              {kind !== 'image' && (
                <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Colour">
                  {COLORS.filter((c) => c.id !== 'auto').map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      title={c.label}
                      aria-label={c.label}
                      aria-checked={draft.color === c.id}
                      onClick={() => set({ color: c.id })}
                      className="relative grid size-5 place-items-center"
                    >
                      <span className="size-5 squircle" style={{ background: inkFor(c.id, c.id)(75) }} />
                      {draft.color === c.id && <Check className="absolute size-3 text-foreground" strokeWidth={2.5} />}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>

          <label className={field}>
            <span className={label}>Name</span>
            <Input
              value={draft.name}
              autoFocus
              required
              placeholder="Ada"
              onChange={(e) => set({ name: e.target.value })}
            />
          </label>
          <label className={field}>
            <span className={label}>Role</span>
            <Input
              value={draft.role}
              placeholder="Fullstack developer"
              onChange={(e) => set({ role: e.target.value })}
            />
          </label>

          <button
            type="button"
            aria-expanded={advanced}
            onClick={() => setAdvanced((a) => !a)}
            className="flex items-center gap-1 self-start text-[13px] text-muted transition-colors duration-100 hover:text-foreground"
          >
            <ChevronRight className={`size-3.5 transition-transform duration-100 ${advanced ? 'rotate-90' : ''}`} />
            Advanced: agents, skills, instructions
          </button>
          {advanced && (
            <div className="flex flex-col gap-4">
              <fieldset className={field}>
                <legend className={`${label} mb-1.5`}>Runs on (the first is the default)</legend>
                <div className="flex flex-wrap gap-1.5">
                  {RUNTIMES.map((agent) => {
                    const at = draft.runtimes.indexOf(agent);
                    return (
                      <button
                        key={agent}
                        type="button"
                        aria-pressed={at >= 0}
                        onClick={() => toggleRuntime(agent)}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[13px] transition-colors duration-100 ${
                          at >= 0
                            ? 'border-accent/60 bg-accent/10 text-foreground'
                            : 'border-border-strong text-muted hover:bg-hover'
                        }`}
                      >
                        <ProviderIcon kind={agent} />
                        {AGENT_NAMES[agent]}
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
                    placeholder="The agent’s own"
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
            </div>
          )}
          {error && <p className="text-danger">{error}</p>}
        </div>

        <footer className="flex items-center gap-2 border-t border-border px-5 py-3">
          {onDelete && (
            <Button
              variant="danger"
              onClick={() =>
                void onDelete().then(
                  (deleted) => deleted && onClose(),
                  (e: unknown) => notify.error('Couldn’t delete the bot', e),
                )
              }
            >
              Delete…
            </Button>
          )}
          <span className="flex-1" />
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={!draft.name.trim()}>
            {draft.id ? 'Save' : 'Create bot'}
          </Button>
        </footer>
      </form>
    </div>
  );
}

/** A picture cropped to its middle square and made 128 px, as a PNG data URL: small enough to keep in `ava.json`. */
async function squarePicture(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const side = Math.min(bitmap.width, bitmap.height);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, 128, 128);
  bitmap.close();
  return canvas.toDataURL('image/png');
}
