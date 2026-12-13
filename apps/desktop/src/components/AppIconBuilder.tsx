import { ArrowCounterClockwiseIcon, CheckIcon, MagnifyingGlassIcon, ShuffleIcon, XIcon } from '@getnothing/icons';
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import {
  type AppIconChoice,
  type AvaRecipe,
  GALLERY_ICONS,
  generatedGroundIds,
  groundImage,
  useGeneratedGrounds,
} from '@/lib/appIcon';
import {
  type AvaKit,
  type AvaPart,
  avaLayers,
  avaRecipeOf,
  categoryName,
  choiceKey,
  choiceOf,
  familyMembers,
  kitParts,
  partUrl,
  randomAva,
  toggleAccessory,
} from '@/lib/avaIcon';

import { AvaIconImage, type Crop, CropImage } from './AppIconImage';
import { AvaPet } from './ava/AvaPet';
import { type TabOption, Tabs } from './Tabs';
import { Button, Input } from './ui';

type Step = 'background' | 'body' | 'eyes' | 'accessories';

const STEPS: TabOption<Step>[] = [
  { id: 'background', label: 'Background' },
  { id: 'body', label: 'Body' },
  { id: 'eyes', label: 'Eyes' },
  { id: 'accessories', label: 'Accessories' },
];

/** Where each part sits on the 1024 canvas, so its tile shows that and not the whole icon. Found by eye on the kit. */
const CROPS: Record<string, Crop> = {
  background: { x: 0.5, y: 0.5, size: 0.8047 },
  body: { x: 0.51, y: 0.52, size: 0.96 },
  eyes: { x: 0.5, y: 0.575, size: 0.7 },
  head: { x: 0.42, y: 0.27, size: 0.58 },
  ears: { x: 0.5, y: 0.42, size: 0.96 },
  face: { x: 0.49, y: 0.58, size: 0.8 },
  neck: { x: 0.49, y: 0.76, size: 0.8 },
  torso: { x: 0.48, y: 0.7, size: 0.82 },
  held: { x: 0.66, y: 0.78, size: 0.62 },
  around: { x: 0.5, y: 0.5, size: 1 },
};
const WHOLE: Crop = { x: 0.5, y: 0.5, size: 1 };
const cropOf = (key?: string): Crop => (key && CROPS[key]) || WHOLE;

/** The order of the category chips: from the top of AVA down. */
const CATEGORY_ORDER = ['head', 'face', 'ears', 'neck', 'torso', 'held', 'hand', 'around'];

/**
 * Settings › Appearance › App icon › Customize: a dialog of its own to put AVA together from the 3D kit. The live
 * preview and its name on the left; the parts on the right, one step at a time (background, body, eyes, accessories).
 * Each tile shows the part on its own, cut to where it sits. "Use this icon" puts the result in the Dock.
 */
export function AppIconBuilder({
  kit,
  current,
  onApply,
  onClose,
  character,
}: {
  kit: AvaKit;
  current: AppIconChoice;
  onApply: (choice: AppIconChoice) => void;
  onClose: () => void;
  /**
   * A character's AVA (a bot's, the companion's) in place of the Dock icon: no background, and the preview is the AVA
   * itself, alive.
   */
  character?: { title: string; detail: string; apply: string };
}) {
  // Begins from the current icon.
  const [draft, setDraft] = useState<AvaRecipe>(() => avaRecipeOf(current));
  const steps = character ? STEPS.filter((s) => s.id !== 'background') : STEPS;
  const [step, setStep] = useState<Step>(character ? 'body' : 'background');
  const [category, setCategory] = useState('all');
  const [query, setQuery] = useState('');
  const panel = useRef<HTMLDivElement>(null);
  useGeneratedGrounds(true);

  // Escape closes this dialog and not the Settings one under it; the capture phase gets there first.
  const escape = useRef<() => void>(() => {});
  escape.current = () => {
    if (query) setQuery('');
    else onClose();
  };
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      e.preventDefault();
      escape.current();
    };
    window.addEventListener('keydown', key, true);
    const before = document.activeElement;
    panel.current?.focus();
    return () => {
      window.removeEventListener('keydown', key, true);
      if (before instanceof HTMLElement) before.focus();
    };
  }, []);

  const unchanged =
    choiceKey(character ? draft : choiceOf(draft)) === choiceKey(character ? avaRecipeOf(current) : current);
  const preset = kit.presets.find((p) => choiceKey(p.recipe) === choiceKey(draft));
  const name = preset?.label ?? 'Custom AVA';

  const accessories = useMemo(() => kitParts(kit, 'accessory').filter((p) => !p.family), [kit]);
  const categories = useMemo(
    () =>
      [...kit.categories]
        .sort((a, b) => rank(a) - rank(b))
        .map((id) => ({
          id,
          name: categoryName(id),
          count: accessories.filter((p) => p.category === id).length,
        })),
    [kit, accessories],
  );

  const pickBackground = (id: string) => setDraft({ ...draft, background: id });
  const backgroundTile = (id: string, label: string, layers: string[] | null, picture?: string) => (
    <Tile
      key={id}
      label={label}
      selected={draft.background === id}
      onSelect={() => pickBackground(id)}
      shape="squircle"
    >
      {layers ? (
        <CropImage layers={layers} crop={cropOf('background')} className="size-full" />
      ) : (
        <img src={picture} alt="" draggable={false} className="size-full rounded-[22%] object-cover" />
      )}
    </Tile>
  );

  let parts: ReactNode;
  if (step === 'background') {
    const generated = generatedGroundIds();
    parts = (
      <>
        <Group label="AVA" count={kitParts(kit, 'background').length}>
          {kitParts(kit, 'background').map((p) => backgroundTile(p.id, p.label, [partUrl(p.id) ?? ''], undefined))}
        </Group>
        <Group label="Gallery" count={GALLERY_ICONS.length}>
          {GALLERY_ICONS.map((g) => backgroundTile(g.id, g.name, null, groundImage(g.id)))}
        </Group>
        {generated.length > 0 && (
          <Group label="Yours" count={generated.length}>
            {generated.map((id) => backgroundTile(id, 'Generated', null, groundImage(id)))}
          </Group>
        )}
      </>
    );
  } else if (step === 'body' || step === 'eyes') {
    const layer = step;
    parts = (
      <Group label={layer === 'body' ? 'Colours and finishes' : 'Expressions'} count={kitParts(kit, layer).length}>
        {kitParts(kit, layer).map((p) => {
          const shown: AvaRecipe = { ...draft, [layer]: p.id, accessories: [] };
          return (
            <Tile
              key={p.id}
              label={p.label}
              selected={draft[layer] === p.id}
              onSelect={() => setDraft({ ...draft, [layer]: p.id })}
            >
              <CropImage layers={avaLayers(shown, false)} crop={cropOf(layer)} className="size-full" />
            </Tile>
          );
        })}
      </Group>
    );
  } else {
    const needle = query.trim().toLowerCase();
    const shownParts = accessories.filter(
      (p) =>
        (category === 'all' || p.category === category) &&
        (!needle ||
          `${p.label} ${familyMembers(kit, p)
            .map((f) => f.label)
            .join(' ')}`
            .toLowerCase()
            .includes(needle)),
    );
    const accessory = (p: AvaPart) => {
      const family = familyMembers(kit, p);
      // The colour worn, else the first.
      const shown = family.find((f) => draft.accessories.includes(f.id)) ?? p;
      const worn = draft.accessories.includes(shown.id);
      const preview = avaLayers({ ...draft, accessories: [shown.id] }, false);
      return (
        <Tile
          key={p.id}
          label={shown.label}
          selected={worn}
          onSelect={() => setDraft(toggleAccessory(draft, shown.id))}
          checkbox
          below={
            family.length > 1 && (
              <Swatches
                family={family}
                shown={shown.id}
                onPick={(id) => setDraft(draft.accessories.includes(id) ? draft : toggleAccessory(draft, id))}
              />
            )
          }
        >
          <CropImage layers={preview} crop={cropOf(p.category)} className="size-full" />
        </Tile>
      );
    };
    const none = shownParts.length === 0;
    parts = (
      <>
        <Worn draft={draft} onRemove={(id) => setDraft(toggleAccessory(draft, id))} kit={kit} />
        {none && <p className="py-8 text-center text-[13px] text-muted">No accessory matches “{query}”.</p>}
        {!none && category === 'all' && !needle
          ? categories.map((c) => (
              <Group key={c.id} label={c.name} count={c.count} toggles>
                {shownParts.filter((p) => p.category === c.id).map(accessory)}
              </Group>
            ))
          : !none && (
              <Group label={needle ? 'Results' : categoryName(category)} count={shownParts.length} toggles>
                {shownParts.map(accessory)}
              </Group>
            )}
      </>
    );
  }

  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex animate-fade items-center justify-center bg-black/35 p-6 backdrop-blur-[6px] dark:bg-black/55"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={character?.title ?? 'Customize AVA'}
        tabIndex={-1}
        className="flex h-[min(720px,92vh)] w-[min(1080px,94vw)] animate-sheet overflow-hidden rounded-sheet bg-panel shadow-[0_24px_64px_-16px_rgb(0_0_0/0.45),inset_0_0_0_1px_var(--color-border-strong)] outline-none"
      >
        <aside className="flex w-[300px] shrink-0 flex-col gap-4 border-r border-border bg-plate-2 p-5">
          <div className="flex flex-col gap-0.5">
            <h2 className="text-title font-semibold">{character?.title ?? 'Customize AVA'}</h2>
            <p className="text-[13px] text-muted">{character?.detail ?? 'The icon in your Dock, a part at a time.'}</p>
          </div>
          <div className="grid flex-1 place-items-center">
            {character ? (
              <AvaPet look={draft} size={220} interactive label="Your AVA" />
            ) : (
              <AvaIconImage recipe={draft} className="-my-3 size-[260px]" />
            )}
          </div>
          <div className="flex items-center gap-3">
            <span className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]">
              <CropImage layers={avaLayers(draft, false)} crop={WHOLE} className="size-14" />
            </span>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate font-medium" title={name}>
                {name}
              </span>
              <span className="text-xs text-muted">
                {draft.accessories.length === 0
                  ? 'No accessories'
                  : `${draft.accessories.length} ${draft.accessories.length === 1 ? 'accessory' : 'accessories'}`}
              </span>
            </div>
          </div>
          <div className="flex gap-1.5">
            <Button className="flex-1 justify-center" onClick={() => setDraft(randomAva(kit))}>
              <ShuffleIcon />
              Randomize
            </Button>
            <Button
              className="flex-1 justify-center"
              title="Back to the original AVA"
              onClick={() => setDraft(kit.original)}
            >
              <ArrowCounterClockwiseIcon />
              Reset
            </Button>
          </div>
        </aside>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 pt-5 pb-3">
            <Tabs label="Part" value={step} options={steps} onChange={setStep} />
            {step === 'accessories' && (
              <label className="relative ml-auto block w-56">
                <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted" />
                <Input
                  aria-label="Search accessories"
                  placeholder="Search accessories"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="h-7 w-full pl-8"
                />
              </label>
            )}
          </header>
          {step === 'accessories' && (
            <div role="group" aria-label="Category" className="flex flex-wrap gap-1.5 px-6 pb-3">
              <Chip on={category === 'all'} onClick={() => setCategory('all')} count={accessories.length}>
                All
              </Chip>
              {categories.map((c) => (
                <Chip key={c.id} on={category === c.id} onClick={() => setCategory(c.id)} count={c.count}>
                  {c.name}
                </Chip>
              ))}
            </div>
          )}
          {/* A kit may have a hundred parts: they scroll here, the preview and the footer stay. */}
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto border-t border-border px-6 py-4">
            {parts}
          </div>
          <footer className="flex items-center justify-end gap-2 border-t border-border px-6 py-3">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={unchanged}
              onClick={() => {
                onApply(character ? draft : choiceOf(draft));
                onClose();
              }}
            >
              {character?.apply ?? 'Use this icon'}
            </Button>
          </footer>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function rank(category: string): number {
  const at = CATEGORY_ORDER.indexOf(category);
  return at < 0 ? CATEGORY_ORDER.length : at;
}

/** A titled grid of tiles: one to pick (`radiogroup`), or several to toggle (`toggles`). Arrow keys move in it. */
function Group({
  label,
  count,
  toggles = false,
  children,
}: {
  label: string;
  count: number;
  toggles?: boolean;
  children: ReactNode;
}) {
  const grid = useRef<HTMLDivElement>(null);

  // One tab stop for the grid: the picked tile, else the first. Arrows move from there.
  useEffect(() => {
    const tiles = [...(grid.current?.querySelectorAll<HTMLElement>('[data-tile]') ?? [])];
    const start = tiles.find((t) => t.getAttribute('aria-checked') === 'true') ?? tiles[0];
    for (const tile of tiles) tile.tabIndex = tile === start ? 0 : -1;
  });

  function onKeyDown(e: KeyboardEvent) {
    const tiles = [...(grid.current?.querySelectorAll<HTMLElement>('[data-tile]') ?? [])];
    const at = tiles.findIndex((t) => t === document.activeElement);
    if (at < 0) return;
    // How many tiles share a row: those as high as the first.
    const columns = tiles.filter((t) => t.offsetTop === tiles[0]?.offsetTop).length || 1;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[e.key];
    if (!step) return;
    e.preventDefault();
    const next = tiles[Math.min(tiles.length - 1, Math.max(0, at + step))];
    for (const tile of tiles) tile.tabIndex = tile === next ? 0 : -1;
    next?.focus();
  }

  return (
    <section className="flex flex-col gap-3">
      <h4 className="flex items-baseline gap-1.5 text-xs font-medium text-muted">
        {label}
        <span className="font-normal text-faint tabular-nums">{count}</span>
      </h4>
      <div
        ref={grid}
        role={toggles ? 'group' : 'radiogroup'}
        aria-label={label}
        onKeyDown={onKeyDown}
        className="grid grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-x-2 gap-y-4"
      >
        {children}
      </div>
    </section>
  );
}

/**
 * One part: its picture on a neutral tile, its name under it. A ring marks the picked one, a tick too, so it reads in
 * light and dark. `below` is room for what goes with it (an accessory's colours).
 */
function Tile({
  label,
  selected,
  onSelect,
  checkbox = false,
  shape = 'plate',
  below,
  children,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  checkbox?: boolean;
  shape?: 'plate' | 'squircle';
  below?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-1.5">
      <button
        type="button"
        data-tile
        role={checkbox ? 'checkbox' : 'radio'}
        aria-checked={selected}
        title={label}
        onClick={onSelect}
        className="group flex w-[80px] flex-col items-center gap-1.5 rounded-plate text-[11.5px] outline-none"
      >
        <span
          className={`relative grid size-[72px] place-items-center p-1 ${
            shape === 'squircle' ? 'rounded-[18px] bg-transparent' : 'rounded-plate bg-plate-2'
          } shadow-[inset_0_0_0_1px_var(--color-border)] transition-[box-shadow,transform] duration-150 group-hover:shadow-[inset_0_0_0_1px_var(--color-faint)] group-focus-visible:shadow-[0_0_0_2px_var(--color-panel),0_0_0_4px_var(--color-accent)] group-active:scale-95 group-aria-checked:shadow-[0_0_0_2px_var(--color-panel),0_0_0_4px_var(--color-accent)]`}
        >
          {children}
          {selected && (
            <span className="absolute -right-1.5 -bottom-1.5 grid size-[18px] place-items-center rounded-full bg-accent text-on-accent ring-2 ring-panel">
              <CheckIcon className="size-3" variant="bold" />
            </span>
          )}
        </span>
        <span
          className={`w-full truncate text-center ${selected ? 'font-medium text-foreground' : 'text-muted group-hover:text-foreground'}`}
        >
          {label}
        </span>
      </button>
      {below}
    </div>
  );
}

/** A category filter: its name and how many accessories it holds. */
function Chip({
  on,
  count,
  onClick,
  children,
}: {
  on: boolean;
  count: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors duration-[120ms] ${
        on
          ? 'bg-selected text-foreground shadow-[inset_0_0_0_1px_var(--color-border-strong)]'
          : 'bg-hover text-muted hover:text-foreground'
      }`}
    >
      {children}
      <span className="font-normal text-faint tabular-nums">{count}</span>
    </button>
  );
}

/** What AVA wears, one chip each: a cross takes it off. */
function Worn({ draft, kit, onRemove }: { draft: AvaRecipe; kit: AvaKit; onRemove: (id: string) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="mr-1 text-xs font-medium text-muted">Wearing</span>
      {draft.accessories.length === 0 && <span className="text-xs text-faint">Nothing yet. Pick one below.</span>}
      {draft.accessories.map((id) => (
        <button
          key={id}
          type="button"
          aria-label={`Take off ${kit.byId.get(id)?.label ?? id}`}
          onClick={() => onRemove(id)}
          className="inline-flex h-6 items-center gap-1 rounded-full bg-selected pr-1.5 pl-2.5 text-xs font-medium shadow-[inset_0_0_0_1px_var(--color-border-strong)] hover:text-danger"
        >
          {kit.byId.get(id)?.label ?? id}
          <XIcon className="size-3" />
        </button>
      ))}
    </div>
  );
}

/** An accessory's colours: a dot each (its swatch colour, else its name's first letter), the one shown ringed. */
function Swatches({ family, shown, onPick }: { family: AvaPart[]; shown: string; onPick: (id: string) => void }) {
  return (
    <div className="flex max-w-[80px] flex-wrap justify-center gap-1">
      {family.map((f) => (
        <button
          key={f.id}
          type="button"
          title={f.label}
          aria-label={f.label}
          aria-pressed={f.id === shown}
          onClick={() => onPick(f.id)}
          style={f.swatch ? { background: f.swatch } : undefined}
          className={`grid size-3.5 place-items-center rounded-full text-[8px] text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)] ${
            f.swatch ? '' : 'bg-plate-2'
          } ${f.id === shown ? 'ring-2 ring-accent ring-offset-1 ring-offset-panel' : ''}`}
        >
          {!f.swatch && f.label.charAt(0)}
        </button>
      ))}
    </div>
  );
}
