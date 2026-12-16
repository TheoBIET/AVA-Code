import { CaretDownIcon, CheckIcon, MicrophoneIcon, PlusIcon, ShieldCheckIcon } from '@getnothing/icons';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { type AgentKind, api, type ChatModel, logFailure } from '@/lib/api';
import { matching } from '@/lib/chatModels';
import { toggleDictation, useDictation } from '@/lib/dictation';
import type { IconComponent } from '@/lib/icons';
import { keyLabel } from '@/lib/platform';
import { CLAUDE_MODES, CODEX_MODES } from '@/lib/sessionAgent';

import { useKeepInside } from '../Floating';
import { IconButton } from '../ui';

/** A choice of the composer's pickers: its label, a line under it, and a mark when it is the current one. */
export type Choice = { id: string; label: string; detail?: string };

/**
 * A menu that opens above the composer from one of its buttons: inside the composer, so it moves with it. Escape or
 * a click elsewhere closes it.
 */
export function ComposerMenu({
  button,
  align = 'left',
  width = 280,
  children,
}: {
  /** The button, given what opens the menu and whether it is open. */
  button: (toggle: () => void, open: boolean) => ReactNode;
  align?: 'left' | 'right';
  width?: number;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const host = useRef<HTMLDivElement>(null);
  const menu = useKeepInside<HTMLDivElement>(open);
  useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!(event.target instanceof Node && host.current?.contains(event.target))) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  return (
    <div ref={host} className="relative flex">
      {button(() => setOpen(!open), open)}
      {open && (
        <div
          ref={menu}
          role="menu"
          style={{ width }}
          className={`absolute bottom-full z-30 mb-2.5 max-h-[60vh] animate-lift overflow-y-auto rounded-plate bg-panel p-[5px] shadow-[inset_0_0_0_1px_var(--color-border-strong),0_18px_40px_-14px_var(--ava-glass-depth)] ${
            align === 'right' ? 'right-0' : 'left-0'
          }`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

/** A row of a composer menu. */
export function MenuRow({
  icon: Icon,
  label,
  detail,
  checked,
  shortcut,
  onSelect,
}: {
  icon?: IconComponent;
  label: string;
  detail?: string;
  /** Shows a check when true; a blank of its width when false. */
  checked?: boolean;
  shortcut?: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role={checked === undefined ? 'menuitem' : 'menuitemradio'}
      aria-checked={checked}
      onClick={onSelect}
      className="flex w-full cursor-default items-start gap-2 rounded-control px-2 py-1.5 text-left hover:bg-hover"
    >
      {Icon && <Icon className="mt-px size-4 shrink-0 text-muted" />}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate">{label}</span>
        {detail && <span className="text-xs leading-4 text-muted">{detail}</span>}
      </span>
      {shortcut && <kbd className="font-sans text-[11px] text-faint">{shortcut}</kbd>}
      {checked !== undefined && (
        <CheckIcon className={`mt-px size-4 shrink-0 text-accent-text ${checked ? '' : 'invisible'}`} />
      )}
    </button>
  );
}

export function MenuLabel({ children }: { children: ReactNode }) {
  return <p className="px-2 pt-1.5 pb-1 text-[11px] font-medium text-faint">{children}</p>;
}

/** The "+" of the composer: what can go with the message. */
export function AddButton({ toggle, open }: { toggle: () => void; open: boolean }) {
  return (
    <IconButton
      label="Add photos, files and more"
      aria-expanded={open}
      onClick={toggle}
      className={`size-[30px]! rounded-full shadow-[inset_0_0_0_1px_var(--color-border-strong)] ${open ? 'bg-active text-foreground' : ''}`}
    >
      <PlusIcon />
    </IconButton>
  );
}

/** The agent's permission modes, as the chat offers them: Claude Code's Auto, too, which its CLI now has. */
export function permissionModes(agent: AgentKind): Choice[] {
  if (agent === 'codex') return CODEX_MODES.map((m) => ({ id: m.id, label: m.label, detail: m.detail }));
  const modes: Choice[] = CLAUDE_MODES.map((m) => ({ id: m.id, label: m.label, detail: m.detail }));
  modes.splice(3, 0, {
    id: 'auto',
    label: 'Auto',
    detail: 'Claude Code decides what is safe to run and asks about the rest.',
  });
  return modes;
}

/**
 * The shield: the session's permission mode, changed for this chat; or the agent's own modes when it has some (an ACP
 * agent's `build` and `plan`), `own`.
 */
export function ModePicker({
  modes,
  value,
  onChange,
  own = false,
}: {
  modes: Choice[];
  value: string | null;
  onChange: (mode: string) => void;
  own?: boolean;
}) {
  const current = modes.find((m) => m.id === value) ?? null;
  const what = own ? 'Mode' : 'Permission mode';
  return (
    <ComposerMenu
      width={300}
      button={(toggle, open) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-label={`${what}: ${current?.label ?? 'the agent’s own'}`}
          title={`${what}: ${current?.label ?? 'the agent’s own'}`}
          className={`flex h-[30px] cursor-default items-center gap-1.5 rounded-control px-2 text-muted transition-colors duration-100 hover:bg-hover hover:text-foreground ${
            open ? 'bg-active text-foreground' : ''
          }`}
        >
          <ShieldCheckIcon
            className={`size-4 ${value === 'bypassPermissions' || value === 'never' ? 'text-warning' : ''}`}
          />
          {current && <span className="hidden text-xs @[520px]/composer:inline">{current.label}</span>}
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuLabel>{own ? 'The agent’s mode in this chat' : 'Permissions in this chat'}</MenuLabel>
          {modes.map((mode) => (
            <MenuRow
              key={mode.id}
              label={mode.label}
              detail={mode.detail}
              checked={mode.id === value}
              onSelect={() => {
                onChange(mode.id);
                close();
              }}
            />
          ))}
        </>
      )}
    </ComposerMenu>
  );
}

const EFFORT_LABELS: Record<string, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

export const effortLabel = (effort: string) => EFFORT_LABELS[effort] ?? effort;

/** The model the chat runs: the one picked, else the one the agent says it runs (an alias's full name matches). */
export function currentModel(models: ChatModel[], picked: string | null, running: string | null): ChatModel | null {
  if (picked) return models.find((m) => m.value === picked) ?? null;
  if (!running) return models.find((m) => m.value === 'default') ?? null;
  return (
    models.find((m) => m.value === running) ??
    models.find((m) => m.value !== 'default' && m.resolved === running) ??
    models.find((m) => m.resolved === running) ??
    null
  );
}

/**
 * The model and its reasoning effort, "Opus 5.5 · High": the agent's models, then the efforts the chosen one takes.
 * Without a list (the agent has not said), the model's name alone.
 */
export function ModelPicker({
  models,
  model,
  fallback,
  effort,
  onModel,
  onEffort,
}: {
  models: ChatModel[] | null;
  model: ChatModel | null;
  /** What to show when the model is not in the list: the id the agent says it runs. */
  fallback: string | null;
  effort: string | null;
  onModel: (value: string) => void;
  onEffort: (effort: string) => void;
}) {
  const [filter, setFilter] = useState('');
  const name = model?.name.replace(/ \(recommended\)$/, '') ?? fallback ?? 'Model';
  const shown = effort && model?.efforts.includes(effort) ? effortLabel(effort) : null;
  const label = (
    <>
      <span className="truncate font-medium text-foreground">{name}</span>
      {shown && <span className="hidden shrink-0 text-muted @[440px]/composer:inline">{shown}</span>}
    </>
  );
  if (!models?.length) {
    return (
      <span title={fallback ?? undefined} className="flex h-[30px] min-w-0 items-center gap-1.5 px-2 text-[12.5px]">
        {label}
      </span>
    );
  }
  return (
    <ComposerMenu
      align="right"
      width={300}
      button={(toggle, open) => (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={open}
          title="Model and reasoning effort"
          className={`flex h-[30px] min-w-0 cursor-default items-center gap-1.5 rounded-control px-2 text-[12.5px] transition-colors duration-100 hover:bg-hover ${
            open ? 'bg-active' : ''
          }`}
        >
          {label}
          <CaretDownIcon className="size-3.5 shrink-0 text-faint" />
        </button>
      )}
    >
      {(close) => (
        <>
          <MenuLabel>Model</MenuLabel>
          {/* OpenCode lists hundreds, every provider of its config: a filter finds one. */}
          {models.length > SEARCHED && (
            <input
              type="search"
              // oxlint-disable-next-line jsx-a11y/no-autofocus -- the menu opens to find a model
              autoFocus
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Find a model (provider/model)"
              aria-label="Find a model"
              className="mx-1 mb-1 h-7 w-[calc(100%-8px)] rounded-control bg-hover px-2 text-[12.5px] outline-none placeholder:text-faint"
            />
          )}
          {matching(models, filter).map((m) => (
            <MenuRow
              key={m.value}
              label={m.name}
              detail={m.description || (m.name === m.value ? undefined : m.value)}
              checked={m.value === model?.value}
              onSelect={() => {
                onModel(m.value);
                setFilter('');
                if (!m.efforts.length) close();
              }}
            />
          ))}
          {model && model.efforts.length > 0 && (
            <>
              <div className="mx-2 my-1 h-px bg-border" />
              <MenuLabel>Reasoning effort</MenuLabel>
              <div role="radiogroup" aria-label="Reasoning effort" className="flex flex-wrap gap-1 px-1.5 pb-1.5">
                {model.efforts.map((e) => (
                  <button
                    key={e}
                    type="button"
                    role="radio"
                    aria-checked={e === effort}
                    onClick={() => {
                      onEffort(e);
                      close();
                    }}
                    className={`h-6 cursor-default rounded-chip px-2 text-xs transition-colors duration-100 ${
                      e === effort
                        ? 'bg-selected text-foreground shadow-[0_1px_2px_var(--ava-sel-drop),inset_0_0_0_1px_var(--color-border-strong)]'
                        : 'text-muted hover:bg-hover hover:text-foreground'
                    }`}
                  >
                    {effortLabel(e)}
                  </button>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </ComposerMenu>
  );
}

/** Past this many models, the picker has a filter. */
const SEARCHED = 12;

const compact = (n: number) => (n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** How full the context is, as a small ring; its numbers in the tooltip. */
export function ContextRing({ used, window: size }: { used: number; window: number }) {
  const share = Math.min(1, used / size);
  const percent = Math.round(share * 100);
  const radius = 6.5;
  const length = 2 * Math.PI * radius;
  let tone = 'text-accent';
  if (share >= 0.9) tone = 'text-danger';
  else if (share >= 0.75) tone = 'text-warning';
  const label = `Context: ${compact(used)} of ${compact(size)} tokens (${percent}%)`;
  return (
    <span role="img" aria-label={label} title={label} className="grid size-[30px] shrink-0 place-items-center">
      <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden="true">
        <circle cx="8" cy="8" r={radius} fill="none" stroke="var(--color-border-strong)" strokeWidth="2" />
        <circle
          cx="8"
          cy="8"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray={`${share * length} ${length}`}
          className={`${tone} transition-[stroke-dasharray] duration-300`}
        />
      </svg>
    </span>
  );
}

/** Dictation, through AVA's whisper: the words land in the composer. */
export function MicButton({ onFocusEditor }: { onFocusEditor: () => void }) {
  const dictation = useDictation();
  const listening = dictation.phase === 'listening';
  const busy = dictation.phase === 'transcribing';
  return (
    <IconButton
      label={keyLabel(listening ? 'Stop dictating (⌘⇧D)' : 'Dictate (⌘⇧D)')}
      aria-pressed={listening}
      disabled={busy}
      // The words go where the focus is: the editor keeps it.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        if (!listening) onFocusEditor();
        toggleDictation();
      }}
      className={`size-[30px]! rounded-full ${listening ? 'bg-danger/12 text-danger hover:bg-danger/18' : ''} ${busy ? 'animate-pulse' : ''}`}
    >
      <MicrophoneIcon />
    </IconButton>
  );
}

/** One item of the quiet line under the composer: an icon and a word, a button when it leads somewhere. */
export function FooterItem({
  icon: Icon,
  children,
  title,
  onClick,
  mono = false,
  className = '',
}: {
  icon: IconComponent;
  children: ReactNode;
  title?: string;
  onClick?: () => void;
  mono?: boolean;
  className?: string;
}) {
  const body = (
    <>
      <Icon className="size-3.5 shrink-0" />
      <span className={`truncate ${mono ? 'font-mono text-[11.5px]' : ''}`}>{children}</span>
    </>
  );
  const shape = `flex h-6 min-w-0 items-center gap-1.5 rounded-[6px] px-1.5 ${className}`;
  if (!onClick) {
    return (
      <span title={title} className={shape}>
        {body}
      </span>
    );
  }
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className={`${shape} cursor-default transition-colors duration-100 hover:bg-hover hover:text-foreground`}
    >
      {body}
    </button>
  );
}

let machine: Promise<string> | null = null;

/** This Mac's name, read once: null until it is known, or when it cannot be. */
export function useMachineName(): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    machine ??= api.machineName().catch(logFailure('Couldn’t read the machine’s name', ''));
    void machine.then((n) => live && setName(n || null));
    return () => {
      live = false;
    };
  }, []);
  return name;
}
