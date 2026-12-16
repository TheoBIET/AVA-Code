import { CaretUpDownIcon, CheckIcon, MagnifyingGlassIcon } from '@getnothing/icons';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

import { api, logFailure } from '@/lib/api';
import { BUNDLED_FONTS, fontStack, previewFont } from '@/lib/appearance';
import { MACHINE } from '@/lib/platform';

import { SkeletonList } from './Skeleton';

type Option = { name: string; note?: string; section: string };

let installed: Promise<{ name: string; mono: boolean }[]> | null = null;

/** The Mac's fonts, asked once per launch: listing them takes a moment. */
function installedFonts() {
  installed ??= api.listFonts().catch(logFailure('Couldn’t list the fonts', []));
  return installed;
}

/**
 * A font menu in Orca's manner: a search field, AVA's own fonts first, then this Mac's, each name written in its own
 * font. Hovering one, or moving to it with the arrows, shows it in the whole app until the menu closes.
 */
export function FontPicker({
  kind,
  value,
  onChange,
  emptyLabel,
}: {
  kind: 'ui' | 'code';
  value: string;
  onChange: (name: string) => void;
  /** When set, an empty choice sits first (e.g. “Same as the editor”). */
  emptyLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [fonts, setFonts] = useState<{ name: string; mono: boolean }[] | null>(null);
  const [highlight, setHighlight] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    void installedFonts().then(setFonts);
    const onPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Node) || !root.current?.contains(event.target)) close();
    };
    document.addEventListener('pointerdown', onPointer);
    return () => document.removeEventListener('pointerdown', onPointer);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- close is stable enough for a listener
  }, [open]);

  const options = useMemo(() => {
    const bundled: Option[] = BUNDLED_FONTS[kind].map((f) => ({ name: f.name, note: f.note, section: 'With AVA' }));
    const taken = new Set(bundled.map((o) => o.name.toLowerCase()));
    const mac = (fonts ?? []).filter((f) => !taken.has(f.name.toLowerCase()));
    // Code wants a monospaced font: those first.
    const ordered: Option[] =
      kind === 'code'
        ? [
            ...mac.filter((f) => f.mono).map((f) => ({ name: f.name, section: `Monospaced on this ${MACHINE}` })),
            ...mac.filter((f) => !f.mono).map((f) => ({ name: f.name, section: `Other fonts on this ${MACHINE}` })),
          ]
        : mac.map((f) => ({ name: f.name, section: `On this ${MACHINE}`, note: f.mono ? 'Mono' : undefined }));
    const all = [
      ...(emptyLabel ? [{ name: '', note: emptyLabel, section: 'Default' } satisfies Option] : []),
      ...bundled,
      ...ordered,
    ];
    const q = query.trim().toLowerCase();
    const shown = q
      ? all.filter((o) => o.name.toLowerCase().includes(q) || (o.note?.toLowerCase().includes(q) ?? false))
      : all;
    // A name that is not in the list can still be typed: the Mac may know it.
    if (q && !all.some((o) => o.name.toLowerCase() === q)) {
      shown.push({ name: query.trim(), section: 'Use this name', note: 'If installed' });
    }
    return shown;
  }, [fonts, kind, query, emptyLabel]);

  useEffect(() => {
    if (!open) return;
    const option = options[highlight];
    previewFont(kind, option ? option.name : null);
    list.current?.querySelector(`[data-index="${highlight}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, highlight, options, kind]);

  function show() {
    setQuery('');
    setOpen(true);
    if (emptyLabel && !value) {
      setHighlight(0);
      return;
    }
    const at = BUNDLED_FONTS[kind].findIndex((f) => f.name === value);
    setHighlight(Math.max(0, at + (emptyLabel ? 1 : 0)));
  }

  function close() {
    setOpen(false);
    previewFont(kind, null);
  }

  function choose(option: Option | undefined) {
    if (!option) return;
    onChange(option.name);
    setOpen(false);
  }

  const shown = value || emptyLabel || 'Font';
  const shownStack = value ? fontStack(value, kind) : undefined;

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setHighlight((h) => Math.min(options.length - 1, Math.max(0, h + step)));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(options[highlight]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      // The settings window closes on Escape too: only the menu should.
      event.nativeEvent.stopPropagation();
      close();
    }
  }

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : show())}
        className="flex h-8 w-56 items-center justify-between gap-2 rounded-md border border-border-strong bg-panel px-2.5 text-[13px] hover:border-faint"
      >
        <span className={`truncate ${value ? '' : 'text-muted'}`} style={{ fontFamily: shownStack }}>
          {shown}
        </span>
        <CaretUpDownIcon className="size-3.5 shrink-0 text-muted" />
      </button>

      {open && (
        <div className="absolute top-full right-0 z-50 mt-1.5 flex w-72 animate-enter flex-col overflow-hidden rounded-lg border border-border-strong bg-panel shadow-[0_12px_32px_rgb(0_0_0/0.3)]">
          <div className="flex h-9 items-center gap-2 border-b border-border px-2.5">
            <MagnifyingGlassIcon className="size-3.5 shrink-0 text-muted" />
            <input
              autoFocus
              role="combobox"
              aria-controls={listId}
              aria-expanded
              aria-activedescendant={`${listId}-${highlight}`}
              aria-label="Search fonts"
              placeholder="Search fonts"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setHighlight(0);
              }}
              onKeyDown={onKeyDown}
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
            />
          </div>
          <div ref={list} id={listId} role="listbox" aria-label="Fonts" className="max-h-80 overflow-y-auto p-1">
            {options.map((option, i) => {
              const header = i === 0 || options[i - 1]?.section !== option.section;
              return (
                <div key={`${option.section}-${option.name}`}>
                  {header && <div className="px-2 pt-2 pb-1 text-[11px] font-medium text-faint">{option.section}</div>}
                  <div
                    id={`${listId}-${i}`}
                    data-index={i}
                    role="option"
                    aria-selected={i === highlight}
                    onPointerMove={() => i !== highlight && setHighlight(i)}
                    onClick={() => choose(option)}
                    className={`flex h-8 items-center gap-2 rounded-md px-2 [contain-intrinsic-size:auto_32px] [content-visibility:auto] ${
                      i === highlight ? 'bg-active' : ''
                    }`}
                  >
                    <span
                      className={`min-w-0 flex-1 truncate text-sm ${option.name ? '' : 'text-muted'}`}
                      style={{ fontFamily: option.name ? fontStack(option.name, kind) : undefined }}
                    >
                      {option.name || option.note || 'Default'}
                    </span>
                    {option.name && option.note && (
                      <span className="shrink-0 text-[11px] text-faint">{option.note}</span>
                    )}
                    <CheckIcon
                      className={`size-3.5 shrink-0 text-accent ${option.name === value ? '' : 'invisible'}`}
                    />
                  </div>
                </div>
              );
            })}
            {fonts === null && <SkeletonList rows={6} dense icon={false} label={`Listing this ${MACHINE}’s fonts`} />}
          </div>
        </div>
      )}
    </div>
  );
}
