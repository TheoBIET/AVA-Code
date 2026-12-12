import { Check, X } from 'lucide-react';
import type { ReactNode } from 'react';

import { useAppearance } from '@/lib/appearance';
import { type AppIconChoice, type AvaRecipe, BACKGROUND_PREFIX, groundImage, useGeneratedGrounds } from '@/lib/appIcon';
import {
  DEFAULT_ICON,
  DEFAULT_ICON_URL,
  avaRecipeOf,
  avaUrl,
  isKitBackground,
  outlineMask,
  useAvaParts,
} from '@/lib/avaIcon';

/** AVA put together from the kit's parts; a picture ground (gallery, generated) is an image under it, cut the same. */
export function AvaIconImage({ recipe, className = '' }: { recipe: AvaRecipe; className?: string }) {
  const parts = useAvaParts();
  const { background } = recipe;
  useGeneratedGrounds(background.startsWith(BACKGROUND_PREFIX));
  const image = isKitBackground(background) ? undefined : groundImage(background);
  return (
    <span aria-hidden="true" className={`relative inline-block shrink-0 ${className}`}>
      {parts && image && (
        <img
          src={image}
          alt=""
          draggable={false}
          style={{ maskImage: outlineMask(parts), maskSize: '100% 100%' }}
          className="absolute inset-[9.765625%] size-[80.46875%] object-cover"
        />
      )}
      {parts && (
        <img src={avaUrl(recipe, parts, !!image)} alt="" draggable={false} className="relative size-full max-w-none" />
      )}
    </span>
  );
}

/** The designer's AVA, the default icon: its drawing fills its canvas, so it gets the macOS margin here. */
export function DefaultIconImage({ className = '' }: { className?: string }) {
  return (
    <span aria-hidden="true" className={`relative inline-block shrink-0 ${className}`}>
      <img
        src={DEFAULT_ICON_URL}
        alt=""
        draggable={false}
        className="absolute inset-[9.765625%] size-[80.46875%] max-w-none"
      />
    </span>
  );
}

/** The icon a choice names: the designer's AVA for the default, else AVA put together from the kit. */
export function ChoiceImage({ choice, className = '' }: { choice: AppIconChoice; className?: string }) {
  return choice === DEFAULT_ICON ? (
    <DefaultIconImage className={className} />
  ) : (
    <AvaIconImage recipe={avaRecipeOf(choice)} className={className} />
  );
}

/** The selected Dock artwork in About and update notices, including custom backgrounds and AVA. */
export function SelectedAppIcon({ className = '' }: { className?: string }) {
  const [appearance] = useAppearance();
  return <ChoiceImage choice={appearance.appIcon} className={className} />;
}

/**
 * One icon to pick: its picture (`children`, drawn at `size-20` with the macOS margin), its name, a tick when chosen;
 * `onRemove` adds a cross on hover. `checkbox` for a choice that toggles, as an accessory does.
 */
export function IconChoice({
  name,
  selected,
  onSelect,
  onRemove,
  checkbox = false,
  children,
}: {
  name: string;
  selected: boolean;
  onSelect: () => void;
  onRemove?: () => void;
  checkbox?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="group relative w-[72px]">
      <button
        type="button"
        role={checkbox ? 'checkbox' : 'radio'}
        aria-checked={selected}
        title={name}
        onClick={onSelect}
        className="flex w-full flex-col items-center gap-1.5 rounded-lg text-xs"
      >
        <span
          className={`relative flex size-16 items-center justify-center rounded-[15px] ring-offset-2 ring-offset-panel transition-[box-shadow,transform] duration-150 group-active:scale-95 ${
            selected ? 'ring-2 ring-accent' : 'group-hover:ring-1 group-hover:ring-border-strong'
          }`}
        >
          {children}
          {selected && (
            <span className="absolute -right-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-accent text-on-accent ring-2 ring-panel">
              <Check className="size-3" strokeWidth={3} />
            </span>
          )}
        </span>
        <span
          className={`w-full truncate text-center ${selected ? 'text-foreground' : 'text-muted group-hover:text-foreground'}`}
        >
          {name}
        </span>
      </button>
      {onRemove && (
        <button
          type="button"
          aria-label={`Delete ${name}`}
          onClick={onRemove}
          className="absolute -top-1.5 right-0.5 hidden size-5 items-center justify-center rounded-full border border-border bg-panel text-muted group-hover:flex hover:text-foreground focus-visible:flex"
        >
          <X className="size-3" />
        </button>
      )}
    </div>
  );
}
