import { CheckIcon, XIcon } from '@getnothing/icons';
import type { ReactNode } from 'react';

import { useAppearance } from '@/lib/appearance';
import { type AppIconChoice, type AvaRecipe, BACKGROUND_PREFIX, groundImage, useGeneratedGrounds } from '@/lib/appIcon';
import { MASK, avaLayers, avaRecipeOf, isKitBackground } from '@/lib/avaIcon';

/** Where a kit's 1024 canvas goes in an icon: the macOS grid, an 824 square with a 100 margin. */
const GRID = 'absolute inset-[9.765625%] size-[80.46875%] max-w-none';

/** AVA put together from the kit's parts; a picture ground (gallery, generated) is an image under it, cut the same. */
export function AvaIconImage({ recipe, className = '' }: { recipe: AvaRecipe; className?: string }) {
  const { background } = recipe;
  useGeneratedGrounds(background.startsWith(BACKGROUND_PREFIX));
  const image = isKitBackground(recipe) ? undefined : groundImage(background);
  return (
    <span aria-hidden="true" className={`relative inline-block shrink-0 ${className}`}>
      {image && MASK && (
        <img
          src={image}
          alt=""
          draggable={false}
          style={{ maskImage: `url("${MASK}")`, maskSize: '100% 100%' }}
          className={`${GRID} object-cover`}
        />
      )}
      {avaLayers(recipe).map((url) => (
        <img key={url} src={url} alt="" draggable={false} className={GRID} />
      ))}
    </span>
  );
}

/** A square window on the kit's 1024 canvas: its centre and side, as fractions of the canvas. */
export type Crop = { x: number; y: number; size: number };

/**
 * Pictures of the kit (aligned layers on one canvas, bottom to top) cut to a `crop`, to show a part on its own: the
 * face, a hat, a ground. The layers sit on the canvas itself, without the macOS margin an icon has.
 */
export function CropImage({ layers, crop, className = '' }: { layers: string[]; crop: Crop; className?: string }) {
  const { x, y, size } = crop;
  return (
    <span aria-hidden="true" className={`relative block shrink-0 overflow-hidden ${className}`}>
      <span
        className="absolute block aspect-square"
        style={{
          width: `${100 / size}%`,
          left: `${(-(x - size / 2) / size) * 100}%`,
          top: `${(-(y - size / 2) / size) * 100}%`,
        }}
      >
        {layers.map((url) => (
          <img key={url} src={url} alt="" draggable={false} className="absolute inset-0 size-full max-w-none" />
        ))}
      </span>
    </span>
  );
}

/** The icon a choice names, put together from the kit. */
export function ChoiceImage({ choice, className = '' }: { choice: AppIconChoice; className?: string }) {
  return <AvaIconImage recipe={avaRecipeOf(choice)} className={className} />;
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
    <div className="group relative mx-auto w-[72px]">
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
              <CheckIcon className="size-3" variant="bold" />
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
          <XIcon className="size-3" />
        </button>
      )}
    </div>
  );
}
