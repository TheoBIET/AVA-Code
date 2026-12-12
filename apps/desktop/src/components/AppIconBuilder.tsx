import { RotateCcw, Shuffle } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import {
  type AppIconChoice,
  type AvaRecipe,
  GALLERY_ICONS,
  generatedGroundIds,
  useGeneratedGrounds,
} from '@/lib/appIcon';
import {
  type AvaKit,
  type AvaPart,
  avaRecipeOf,
  categoryName,
  choiceKey,
  choiceOf,
  familyMembers,
  kitParts,
  randomAva,
  styleOf,
  toggleAccessory,
} from '@/lib/avaIcon';

import { AvaIconImage, IconChoice } from './AppIconImage';
import { type TabOption, Tabs } from './Tabs';
import { Button } from './ui';

type Step = 'background' | 'body' | 'eyes' | 'accessories';

const STEPS: TabOption<Step>[] = [
  { id: 'background', label: 'Background' },
  { id: 'body', label: 'Body' },
  { id: 'eyes', label: 'Eyes' },
  { id: 'accessories', label: 'Accessories' },
];

/**
 * Settings › Appearance › App icon › Customize: AVA put together a part at a time from a kit (flat or 3D), background,
 * body, eyes, then accessories by category (one per slot, colours as swatches). Each part shows on the current AVA;
 * Apply puts the result in the Dock.
 */
export function AppIconBuilder({
  kit,
  current,
  onApply,
  onClose,
}: {
  kit: AvaKit;
  current: AppIconChoice;
  onApply: (choice: AppIconChoice) => void;
  onClose: () => void;
}) {
  // Begins from the current icon when it is of this kit's style, else from the kit's original AVA.
  const [draft, setDraft] = useState<AvaRecipe>(() =>
    styleOf(current) === kit.style ? avaRecipeOf(current) : kit.original,
  );
  const [step, setStep] = useState<Step>('background');
  useGeneratedGrounds(true);
  const applied = choiceKey(choiceOf(draft)) === choiceKey(current);

  const choice = (key: string, name: string, recipe: AvaRecipe, selected: boolean, onSelect: () => void) => (
    <IconChoice key={key} name={name} selected={selected} onSelect={onSelect} checkbox={step === 'accessories'}>
      <AvaIconImage recipe={recipe} className="size-20" />
    </IconChoice>
  );
  const backgrounds = (list: { id: string; name: string }[]) =>
    list.map(({ id, name }) =>
      choice(id, name, { ...draft, background: id }, draft.background === id, () =>
        setDraft({ ...draft, background: id }),
      ),
    );

  let parts: ReactNode;
  if (step === 'background') {
    const generated = generatedGroundIds();
    parts = (
      <>
        <Group label="AVA">{backgrounds(kitParts(kit, 'background').map((p) => ({ id: p.id, name: p.label })))}</Group>
        <Group label="Gallery">{backgrounds(GALLERY_ICONS)}</Group>
        {generated.length > 0 && (
          <Group label="Yours">{backgrounds(generated.map((id) => ({ id, name: 'Generated' })))}</Group>
        )}
      </>
    );
  } else if (step === 'body' || step === 'eyes') {
    const layer = step;
    parts = (
      <Group label={step === 'body' ? 'Colours and finishes' : 'Expressions'}>
        {kitParts(kit, layer).map((p) =>
          choice(p.id, p.label, { ...draft, [layer]: p.id }, draft[layer] === p.id, () =>
            setDraft({ ...draft, [layer]: p.id }),
          ),
        )}
      </Group>
    );
  } else {
    // One choice per accessory, its colours as swatches under it: the colour worn, else the first.
    const accessory = (p: AvaPart) => {
      const family = familyMembers(kit, p);
      const shown = family.find((f) => draft.accessories.includes(f.id)) ?? p;
      const worn = draft.accessories.includes(shown.id);
      // Each one shows on AVA as it would be worn, in place of what is in its slot.
      const tile = choice(shown.id, shown.label, worn ? draft : toggleAccessory(draft, shown.id), worn, () =>
        setDraft(toggleAccessory(draft, shown.id)),
      );
      if (family.length < 2) return tile;
      return (
        <div key={p.id} className="flex flex-col items-center gap-1.5">
          {tile}
          <Swatches
            family={family}
            shown={shown.id}
            onPick={(id) => setDraft(draft.accessories.includes(id) ? draft : toggleAccessory(draft, id))}
          />
        </div>
      );
    };
    parts = kit.categories.map((category) => (
      <Group key={category} label={categoryName(category)} toggles>
        {kitParts(kit, 'accessory')
          .filter((p) => p.category === category && !p.family)
          .map(accessory)}
      </Group>
    ));
  }

  return (
    <div className="flex gap-6 rounded-plate bg-panel p-4 shadow-[inset_0_0_0_1px_var(--color-border)]">
      <div className="sticky top-4 flex w-44 shrink-0 flex-col items-center gap-3 self-start">
        <AvaIconImage recipe={draft} className="-my-3 size-52" />
        <div className="flex w-full gap-1.5">
          <Button className="flex-1 justify-center" onClick={() => setDraft(randomAva(kit))}>
            <Shuffle />
            Randomize
          </Button>
          <Button variant="ghost" title="Back to the original AVA" onClick={() => setDraft(kit.original)}>
            <RotateCcw />
            Reset
          </Button>
        </div>
        <div className="flex w-full gap-1.5">
          <Button
            variant="primary"
            className="flex-1 justify-center"
            disabled={applied}
            onClick={() => onApply(choiceOf(draft))}
          >
            {applied ? 'In the Dock' : 'Apply'}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-4">
        <Tabs label="Part" value={step} options={STEPS} onChange={setStep} className="self-start" />
        {/* A kit may have dozens of parts: they scroll here, the preview stays. */}
        <div className="-mr-2 flex max-h-[440px] flex-col gap-4 overflow-y-auto pr-2">{parts}</div>
      </div>
    </div>
  );
}

/** A titled grid of choices: one to pick (`radiogroup`), or several to toggle (`toggles`). */
function Group({ label, toggles = false, children }: { label: string; toggles?: boolean; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2.5">
      <h4 className="text-xs font-medium text-muted">{label}</h4>
      <div
        role={toggles ? 'group' : 'radiogroup'}
        aria-label={label}
        className="grid grid-cols-[repeat(auto-fill,72px)] gap-x-5 gap-y-3.5"
      >
        {children}
      </div>
    </div>
  );
}

/** An accessory's colours: a dot each (its swatch colour, else its name's first letter), the one shown ringed. */
function Swatches({ family, shown, onPick }: { family: AvaPart[]; shown: string; onPick: (id: string) => void }) {
  return (
    <div className="flex max-w-[72px] flex-wrap justify-center gap-1">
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
