import { PlusIcon, TerminalWindowIcon, TrashIcon, XIcon } from '@getnothing/icons';
import { type PointerEvent, useState } from 'react';

import { commandShortcut } from '@/lib/commands';

import { type MenuItem, useOverlay } from './Overlay';
import { TerminalPane } from './TerminalPane';

export type PanelTerminal = { id: string; title: string; name: string | null };

export type PanelState = { open: boolean; height: number; terminals: PanelTerminal[]; active: string | null };

const KEY = 'ava.panel';

export function loadPanel(): PanelState {
  let height = 260;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    if (saved && typeof saved === 'object' && 'height' in saved && typeof saved.height === 'number') {
      height = saved.height;
    }
  } catch {
    // A broken value: the default height.
  }
  return { open: false, height, terminals: [], active: null };
}

export function savePanel(height: number) {
  localStorage.setItem(KEY, JSON.stringify({ height }));
}

let next = 0;
export function newPanelTerminal(state: PanelState): PanelState {
  next += 1;
  const id = `panel-terminal-${Date.now()}-${next}`;
  return {
    ...state,
    open: true,
    terminals: [...state.terminals, { id, title: 'Terminal', name: null }],
    active: id,
  };
}

/**
 * The bottom panel: terminals under the editor groups, shown and hidden with ⌃` (VS Code's panel). Its terminals keep
 * running while it is hidden; each has a tab, renamed with a double-click.
 */
export function TerminalPanel({
  projectId,
  dir,
  state,
  visible,
  onState,
  onOpenFile,
  onOpenUrl,
}: {
  projectId: string;
  dir: string | null;
  state: PanelState;
  visible: boolean;
  onState: (update: (state: PanelState) => PanelState) => void;
  onOpenFile: (path: string, line: number) => void;
  onOpenUrl?: (url: string) => void;
}) {
  const { openMenu, menuKey } = useOverlay();
  const [renaming, setRenaming] = useState<string | null>(null);
  const shown = visible && state.open;

  function close(id: string) {
    onState((s) => {
      const terminals = s.terminals.filter((t) => t.id !== id);
      const at = s.terminals.findIndex((t) => t.id === id);
      const active = s.active === id ? (terminals[Math.min(at, terminals.length - 1)]?.id ?? null) : s.active;
      return { ...s, terminals, active, open: terminals.length > 0 && s.open };
    });
  }
  function rename(id: string, name: string) {
    onState((s) => ({
      ...s,
      terminals: s.terminals.map((t) => (t.id === id ? { ...t, name: name.trim() || null } : t)),
    }));
    setRenaming(null);
  }
  function resize(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = event.clientY;
    const from = state.height;
    const move = (e: globalThis.PointerEvent) => {
      const height = Math.min(window.innerHeight - 160, Math.max(100, from + start - e.clientY));
      onState((s) => ({ ...s, height }));
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      document.body.style.cursor = '';
    };
    document.body.style.cursor = 'row-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }

  if (state.terminals.length === 0) return null;
  return (
    <section
      aria-label="Terminal panel"
      className={`relative mt-2 shrink-0 flex-col overflow-hidden rounded-plate bg-panel ${shown ? 'flex' : 'hidden'}`}
      style={{ height: state.height }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the panel"
        onPointerDown={resize}
        className="absolute inset-x-0 top-0 z-10 h-1.5 cursor-row-resize hover:bg-accent/40"
      />
      {/* The plate's hairline, over the terminal's own ground. */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 z-[5] rounded-plate shadow-[inset_0_0_0_1px_var(--color-border)]"
      />
      <div
        className="flex h-[38px] shrink-0 items-center gap-0.5 px-1.5 shadow-[inset_0_-1px_0_var(--color-border)]"
        role="tablist"
        aria-label="Terminals"
      >
        {state.terminals.map((t) => {
          const selected = t.id === state.active;
          const label = t.name ?? t.title;
          const others = state.terminals.filter((o) => o.id !== t.id);
          const items = (): MenuItem[] => [
            { label: 'New terminal', icon: PlusIcon, onSelect: () => onState(newPanelTerminal) },
            'separator',
            { label: 'Rename…', onSelect: () => setRenaming(t.id) },
            { label: 'Copy name', onSelect: () => void navigator.clipboard.writeText(label) },
            { label: 'Hide the panel', onSelect: () => onState((s) => ({ ...s, open: false })) },
            'separator',
            {
              label: 'Kill other terminals',
              disabled: others.length === 0,
              danger: true,
              onSelect: () => {
                for (const o of others) close(o.id);
              },
            },
            { label: 'Kill terminal', icon: TrashIcon, danger: true, onSelect: () => close(t.id) },
          ];
          return (
            <div
              key={t.id}
              role="tab"
              tabIndex={0}
              aria-selected={selected}
              title="Double-click to rename"
              onClick={() => onState((s) => ({ ...s, active: t.id }))}
              onKeyDown={(e) => {
                if (menuKey(e, items)) return;
                if (e.key === 'Enter') onState((s) => ({ ...s, active: t.id }));
              }}
              onDoubleClick={() => setRenaming(t.id)}
              onAuxClick={(e) => e.button === 1 && close(t.id)}
              onContextMenu={(e) => openMenu(e, items())}
              className={`group flex h-7 max-w-52 items-center gap-1.5 rounded-[7px] pr-1 pl-2.5 text-[12.5px] transition-colors duration-[120ms] ${
                selected ? 'bg-active text-foreground' : 'text-muted hover:bg-hover hover:text-foreground'
              }`}
            >
              <TerminalWindowIcon className="size-3.5 shrink-0" />
              {renaming === t.id ? (
                <input
                  // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened to type the new name
                  autoFocus
                  aria-label="Terminal name"
                  defaultValue={label}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => rename(t.id, e.target.value)}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === 'Enter') rename(t.id, e.currentTarget.value);
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                  className="w-28 bg-transparent outline-none"
                />
              ) : (
                <span className="truncate">{label}</span>
              )}
              <button
                type="button"
                aria-label={`Kill ${label}`}
                title="Kill terminal"
                onClick={(e) => {
                  e.stopPropagation();
                  close(t.id);
                }}
                className={`grid size-5 place-items-center rounded-chip text-faint hover:bg-hover hover:text-foreground ${
                  selected ? '' : 'opacity-0 group-hover:opacity-100'
                }`}
              >
                <XIcon className="size-3" />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          aria-label="New terminal in the panel"
          title="New terminal"
          onClick={() => onState(newPanelTerminal)}
          className="grid size-7 place-items-center rounded-control text-muted hover:bg-hover hover:text-foreground"
        >
          <PlusIcon className="size-3.5" />
        </button>
        <div className="flex-1" />
        <button
          type="button"
          aria-label="Hide the panel"
          title={`Hide the panel (${commandShortcut('togglePanel') ?? ''})`}
          onClick={() => onState((s) => ({ ...s, open: false }))}
          className="grid size-7 place-items-center rounded-control text-muted hover:bg-hover hover:text-foreground"
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
      {state.terminals.map((t) => (
        <TerminalPane
          key={t.id}
          projectId={projectId}
          command={null}
          agent={null}
          dir={dir}
          visible={shown && t.id === state.active}
          onTitle={(title) =>
            onState((s) => ({ ...s, terminals: s.terminals.map((x) => (x.id === t.id ? { ...x, title } : x)) }))
          }
          onOpenFile={onOpenFile}
          onOpenUrl={onOpenUrl}
        />
      ))}
    </section>
  );
}
