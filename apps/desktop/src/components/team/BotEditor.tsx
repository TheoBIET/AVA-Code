import { Check, ChevronRight, ImageUp, Loader2, Shuffle, X } from 'lucide-react';
import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { AGENT_NAMES, type AgentKind, api, type Bot, type BotInput, errorMessage } from '@/lib/api';
import { notify } from '@/lib/notify';
import { optimistic } from '@/lib/optimistic';

import { MarkdownEditor } from '../MarkdownEditor';
import { COLORS } from '../ProjectBanner';
import { ProviderIcon } from '../ProviderIcon';
import { Tabs } from '../Tabs';
import { Button, IconButton, Input } from '../ui';
import { BotAvatar } from './BotAvatar';
import { defaultFace, EMOJI_AVATAR, FACE_LABEL, FACE_STYLES, faceColor, newSeed, parseFace } from './botFaces';

const RUNTIMES: AgentKind[] = ['claude', 'codex', 'cursor', 'antigravity'];
const EMOJIS = ['🤖', '🛠️', '🎨', '🔍', '🧪', '📐', '🚀', '✍️', '🛡️', '🧭', '🦉', '🐙', '🦊', '🐝', '⚡️', '🌱'];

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

/** How the bot's face is made: a drawn face unless it shows its emoji or a picture. */
function kindOf(bot: BotInput | Bot): AvatarKind {
  if (bot.avatar === EMOJI_AVATAR) return 'emoji';
  return bot.avatar.startsWith('data:') ? 'image' : 'face';
}

/** Eight faces to choose from: the chosen one first, then others of every style. */
function faceChoices(current: string): string[] {
  const fresh = FACE_STYLES.flatMap((style) => [`${style}:${newSeed()}`, `${style}:${newSeed()}`]);
  return [current, ...fresh.filter((f) => f !== current)].slice(0, 8);
}

/**
 * Creates or edits a bot, as a glass sheet like a task's: who it is on the plate (its face, name and role, then its
 * description and instructions), how it looks and runs on the glass beside it (the avatar picker, then "Advanced",
 * open). A global bot changes for every project.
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
  // Each tab keeps its own choice, so looking at another tab and coming back loses nothing; the avatar saved is the
  // open tab's. An Image tab with no picture yet keeps the face.
  const [kind, setKind] = useState<AvatarKind>(() => kindOf(bot));
  const [face, setFace] = useState(() => (parseFace(bot.avatar) ? bot.avatar : defaultFace(bot.id ?? newSeed())));
  const [image, setImage] = useState<string | null>(() => (bot.avatar.startsWith('data:') ? bot.avatar : null));
  const [faces, setFaces] = useState(() => faceChoices(face));
  const [skills, setSkills] = useState(bot.skills.join(', '));
  const [advanced, setAdvanced] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Codex draws an avatar when it is installed; `drawing` is when it started.
  const [codex, setCodex] = useState(false);
  const [drawing, setDrawing] = useState<number | null>(null);
  const upload = useRef<HTMLInputElement>(null);
  const set = (fields: Partial<BotInput>) => setDraft((d) => ({ ...d, ...fields }));
  let avatar = face;
  if (kind === 'emoji') avatar = EMOJI_AVATAR;
  else if (kind === 'image' && image) avatar = image;
  const preview = { ...draft, avatar, id: draft.id ?? 'new', name: draft.name || '?' };

  useEffect(() => {
    let live = true;
    api.canDrawBotAvatar().then(
      (can) => live && setCodex(can),
      () => {},
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    // A menu or a field that handles Escape itself keeps it.
    const key = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && onClose();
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
    const input = {
      ...draft,
      avatar,
      emoji: draft.emoji.trim() || '🤖',
      skills: list,
      model: draft.model?.trim() || null,
    };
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

  async function onFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      setImage(await squarePicture(file));
      setKind('image');
      setError(null);
    } catch {
      setError('This file is not an image AVA can read.');
    }
  }

  // Codex's picture is cropped like an uploaded one; the bot keeps its face until it comes.
  async function draw() {
    setDrawing(Date.now());
    setError(null);
    try {
      setImage(await squarePicture(await api.drawBotAvatar(draft.name, draft.role)));
      setKind('image');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setDrawing(null);
    }
  }

  // In the body: a glass parent would hold the fixed overlay inside it.
  return createPortal(
    <div
      className="fixed inset-0 z-50 grid animate-fade place-items-center bg-black/25 p-[max(24px,4vh)_max(24px,5vw)] backdrop-blur-[6px] dark:bg-black/45"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="bot-editor-title"
        onSubmit={(e) => void submit(e)}
        className="glass relative flex size-full max-h-[760px] max-w-[1040px] animate-sheet flex-col overflow-hidden rounded-sheet p-2"
      >
        <header className="flex h-10 shrink-0 items-center gap-2 pr-0.5 pl-3">
          <p className="flex min-w-0 flex-1 items-center gap-1 text-[13px] text-muted">
            <span className="shrink-0">Bots</span>
            <ChevronRight className="size-3.5 shrink-0 text-faint" />
            <span id="bot-editor-title" className="truncate font-medium text-foreground">
              {draft.id ? draft.name || 'Bot' : 'New bot'}
            </span>
            <span className="truncate text-faint">· {scope}</span>
          </p>
          <IconButton label="Close" onClick={onClose}>
            <X className="size-4" />
          </IconButton>
        </header>

        <div className="flex min-h-0 flex-1 gap-2">
          <main className="flex min-w-0 flex-1 flex-col gap-7 overflow-y-auto rounded-plate bg-panel px-10 py-8 shadow-[inset_0_0_0_1px_var(--color-border)]">
            <div className="flex items-center gap-5">
              <BotAvatar bot={preview} size={84} />
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <input
                  value={draft.name}
                  autoFocus
                  required
                  aria-label="Name"
                  placeholder="Name: Ada"
                  onChange={(e) => set({ name: e.target.value })}
                  className="-ml-1.5 w-full rounded-control bg-transparent px-1.5 py-0.5 text-2xl font-semibold tracking-[-0.015em] outline-none placeholder:text-faint hover:bg-hover focus:bg-hover"
                />
                <input
                  value={draft.role}
                  aria-label="Role"
                  placeholder="Role: Fullstack developer"
                  onChange={(e) => set({ role: e.target.value })}
                  className="-ml-1.5 w-full rounded-control bg-transparent px-1.5 py-0.5 text-read text-muted outline-none placeholder:text-faint hover:bg-hover focus:bg-hover focus:text-foreground"
                />
              </div>
            </div>

            <Field label="Who it is">
              <MarkdownEditor
                value={draft.description}
                onChange={(description) => set({ description })}
                label="Who it is"
                placeholder="Its personality, what it cares about."
              />
            </Field>
            <Field label="Instructions, given to the agent that runs it">
              <MarkdownEditor
                value={draft.instructions}
                onChange={(instructions) => set({ instructions })}
                label="Instructions"
                placeholder="How it works, in every project."
              />
            </Field>
          </main>

          <aside
            aria-label="Avatar and settings"
            className="flex w-[19rem] shrink-0 flex-col gap-6 overflow-y-auto px-2 py-2"
          >
            <section className="flex flex-col gap-3" aria-label="Avatar">
              <h3 className="text-xs font-medium text-muted">Avatar</h3>
              <Tabs<AvatarKind>
                label="Avatar"
                value={kind}
                onChange={setKind}
                options={[
                  { id: 'face', label: 'Face' },
                  { id: 'emoji', label: 'Emoji' },
                  { id: 'image', label: 'Image' },
                ]}
                className="self-start"
              />
              {/* One height for every tab, so the sheet does not jump when switching. */}
              <div className="flex min-h-[112px] flex-col gap-2">
                {kind === 'face' && (
                  <>
                    <div className="grid grid-cols-4 gap-1.5">
                      {faces.map((choice) => {
                        const style = parseFace(choice)?.style;
                        return (
                          <button
                            key={choice}
                            type="button"
                            title={style ? FACE_LABEL[style] : undefined}
                            aria-label={style ? FACE_LABEL[style] : 'Face'}
                            aria-pressed={choice === face}
                            onClick={() => setFace(choice)}
                            className={`grid place-items-center rounded-control p-1 ring-accent transition-colors duration-100 ${
                              choice === face ? 'bg-active ring-2' : 'hover:bg-hover'
                            }`}
                          >
                            <BotAvatar bot={{ ...preview, avatar: choice }} size={44} />
                          </button>
                        );
                      })}
                    </div>
                    <Button variant="ghost" className="self-start" onClick={() => setFaces(faceChoices(face))}>
                      <Shuffle /> Other faces
                    </Button>
                  </>
                )}
                {kind === 'emoji' && (
                  <div className="grid grid-cols-8 gap-1">
                    {EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => set({ emoji })}
                        aria-pressed={draft.emoji === emoji}
                        className={`grid aspect-square place-items-center rounded-control text-base ring-accent transition-colors duration-100 ${
                          draft.emoji === emoji ? 'bg-active ring-2' : 'hover:bg-hover'
                        }`}
                      >
                        {emoji}
                      </button>
                    ))}
                    <label className="col-span-8 mt-1 flex items-center gap-2 text-xs text-muted">
                      Or type one
                      <Input
                        value={draft.emoji}
                        maxLength={8}
                        onChange={(e) => set({ emoji: e.target.value })}
                        className="w-14 text-center"
                      />
                    </label>
                  </div>
                )}
                {kind === 'image' && (
                  <div className="flex flex-col items-start gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      <Button onClick={() => upload.current?.click()} disabled={drawing !== null}>
                        <ImageUp /> {image ? 'Another image…' : 'Choose an image…'}
                      </Button>
                      {codex && (
                        <Button
                          onClick={() => void draw()}
                          disabled={drawing !== null || !draft.name.trim()}
                          title={
                            draft.name.trim()
                              ? `Codex draws ${draft.name.trim()} from its name and role`
                              : 'Give the bot a name first'
                          }
                        >
                          {drawing === null ? <ProviderIcon kind="codex" /> : <Loader2 className="animate-spin" />}
                          Generate with Codex
                        </Button>
                      )}
                    </div>
                    {drawing !== null ? (
                      <Drawing since={drawing} name={draft.name.trim()} />
                    ) : (
                      <p className="text-xs text-muted">
                        {image ? 'Cropped to a square.' : 'Until you choose one, it keeps its face.'}
                      </p>
                    )}
                  </div>
                )}
                <input ref={upload} type="file" accept="image/*" className="hidden" onChange={(e) => void onFile(e)} />
              </div>
              {kind !== 'image' && (
                <div className="flex flex-wrap gap-0.5" role="radiogroup" aria-label="Colour">
                  {COLORS.filter((c) => c.id !== 'auto').map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      title={c.label}
                      aria-label={c.label}
                      aria-checked={draft.color === c.id}
                      onClick={() => set({ color: c.id })}
                      className={`relative grid size-7 place-items-center rounded-control transition-colors duration-100 ${
                        draft.color === c.id ? 'bg-active' : 'hover:bg-hover'
                      }`}
                    >
                      {/* The colour the face takes, so the swatch and the face match. */}
                      <span className="size-5 squircle" style={{ background: faceColor(c.id) }} />
                      {draft.color === c.id && <Check className="absolute size-3 text-on-accent" strokeWidth={3} />}
                    </button>
                  ))}
                </div>
              )}
              {error && <p className="text-xs text-danger">{error}</p>}
            </section>

            <section className="flex flex-col gap-3">
              <button
                type="button"
                aria-expanded={advanced}
                onClick={() => setAdvanced((a) => !a)}
                className="flex items-center gap-1 self-start text-xs font-medium text-muted transition-colors duration-100 hover:text-foreground"
              >
                <ChevronRight className={`size-3.5 transition-transform duration-100 ${advanced ? 'rotate-90' : ''}`} />
                Advanced
              </button>
              {advanced && (
                <>
                  <fieldset className="flex flex-col gap-1.5">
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
                            className={`inline-flex h-7 items-center gap-1.5 rounded-control border px-2 text-[13px] transition-colors duration-100 ${
                              at >= 0
                                ? 'border-accent/60 bg-accent/10 text-foreground'
                                : 'border-border-strong text-muted hover:bg-hover'
                            }`}
                          >
                            <ProviderIcon kind={agent} />
                            {AGENT_NAMES[agent]}
                            {at === 0 && draft.runtimes.length > 1 && (
                              <span className="text-xs text-muted">default</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </fieldset>
                  <label className="flex flex-col gap-1.5">
                    <span className={label}>Skills, separated by commas</span>
                    <Input value={skills} placeholder="TypeScript, React" onChange={(e) => setSkills(e.target.value)} />
                  </label>
                  <label className="flex flex-col gap-1.5">
                    <span className={label}>Model (optional)</span>
                    <Input
                      value={draft.model ?? ''}
                      placeholder="The agent’s own"
                      onChange={(e) => set({ model: e.target.value })}
                    />
                  </label>
                </>
              )}
            </section>
          </aside>
        </div>

        <footer className="flex shrink-0 items-center gap-2 px-1 pt-2">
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
    </div>,
    document.body,
  );
}

/** Codex at work: what it does and for how long, as image generation takes about a minute. */
function Drawing({ since, name }: { since: number; name: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  return (
    <p className="text-xs text-muted" role="status">
      Codex is drawing {name}… <span className="num">{seconds}</span> s, usually about a minute.
    </p>
  );
}

/** A labelled part of the plate: its label, then the Markdown edited in place, no box around it. */
function Field({ label: text, children }: { label: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted">{text}</h3>
      {children}
    </section>
  );
}

/**
 * A picture cropped to its middle square and made 128 px, as a PNG data URL: small enough to keep in `ava.json`. An
 * image element reads every format the webview shows, SVG included.
 */
async function squarePicture(source: Blob | string): Promise<string> {
  const url = typeof source === 'string' ? source : URL.createObjectURL(source);
  try {
    const picture = new Image();
    picture.src = url;
    await picture.decode();
    const side = Math.min(picture.naturalWidth, picture.naturalHeight);
    if (!side) throw new Error('No picture');
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('No canvas');
    context.imageSmoothingQuality = 'high';
    const x = (picture.naturalWidth - side) / 2;
    const y = (picture.naturalHeight - side) / 2;
    context.drawImage(picture, x, y, side, side, 0, 0, 128, 128);
    return canvas.toDataURL('image/png');
  } finally {
    if (typeof source !== 'string') URL.revokeObjectURL(url);
  }
}
