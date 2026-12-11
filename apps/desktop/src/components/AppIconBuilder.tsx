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
  AVA_SLOTS,
  type AvaSlot,
  ORIGINAL_AVA,
  avaParts,
  avaRecipeOf,
  choiceKey,
  choiceOf,
  randomAva,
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

const SLOT_NAMES: Record<AvaSlot, string> = {
  head: 'Head',
  face: 'Face',
  neck: 'Neck',
  torso: 'Torso',
  hand: 'In hand',
};

/**
 * Settings › Appearance › App icon › Customize: AVA put together a part at a time, background, body, eyes, then
 * accessories (one per slot). Each part shows on the current AVA; Apply puts the result in the Dock.
 */
export function AppIconBuilder({
  current,
  onApply,
  onClose,
}: {
  current: AppIconChoice;
  onApply: (choice: AppIconChoice) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<AvaRecipe>(() => avaRecipeOf(current) ?? ORIGINAL_AVA);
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
        <Group label="AVA">{backgrounds(avaParts('background').map((p) => ({ id: p.id, name: p.label })))}</Group>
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
        {avaParts(layer).map((p) =>
          choice(p.id, p.label, { ...draft, [layer]: p.id }, draft[layer] === p.id, () =>
            setDraft({ ...draft, [layer]: p.id }),
          ),
        )}
      </Group>
    );
  } else {
    parts = AVA_SLOTS.map((slot) => (
      <Group key={slot} label={SLOT_NAMES[slot]} toggles>
        {avaParts('accessory')
          .filter((p) => p.slot === slot)
          .map((p) => {
            const worn = draft.accessories.includes(p.id);
            // Each one shows on AVA as it would be worn, in place of what is in its slot.
            return choice(p.id, p.label, worn ? draft : toggleAccessory(draft, p.id), worn, () =>
              setDraft(toggleAccessory(draft, p.id)),
            );
          })}
      </Group>
    ));
  }

  return (
    <div className="flex gap-6 rounded-plate bg-panel p-4 shadow-[inset_0_0_0_1px_var(--color-border)]">
      <div className="sticky top-4 flex w-44 shrink-0 flex-col items-center gap-3 self-start">
        <AvaIconImage recipe={draft} className="-my-3 size-52" />
        <div className="flex w-full gap-1.5">
          <Button className="flex-1 justify-center" onClick={() => setDraft(randomAva())}>
            <Shuffle />
            Randomize
          </Button>
          <Button variant="ghost" title="Back to the original AVA" onClick={() => setDraft(ORIGINAL_AVA)}>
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
        {parts}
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
