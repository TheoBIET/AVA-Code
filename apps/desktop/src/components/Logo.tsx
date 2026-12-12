import avaCharacter from '@/assets/ava/ava.svg';
import { useAppearance } from '@/lib/appearance';
import { DEFAULT_ICON, ava3dLayers, avaMarkSvg, avaRecipeOf, choiceKey, useAvaParts } from '@/lib/avaIcon';

const marks = new Map<string, string>();

/**
 * AVA Code's mark: AVA, the character, alone, without a ground, so the Home button never reads as one more project.
 * The designer's drawing (`brand/ava-personnage.svg`); with another AVA picked in Settings › Appearance, that one's
 * body, eyes and accessories, in its style (flat once the kit's parts are loaded, or 3D).
 */
export function Logo({ className = '' }: { className?: string }) {
  const [appearance] = useAppearance();
  const { appIcon } = appearance;
  const recipe = avaRecipeOf(appIcon);
  const flat = appIcon !== DEFAULT_ICON && recipe.style !== '3d';
  const parts = useAvaParts(flat);
  if (recipe.style === '3d') {
    return (
      <span aria-hidden="true" className={`relative inline-block ${className}`}>
        {ava3dLayers(recipe, false).map((url) => (
          <img key={url} src={url} alt="" draggable={false} className="absolute inset-0 size-full max-w-none" />
        ))}
      </span>
    );
  }
  let src = avaCharacter;
  if (flat && parts) {
    const key = choiceKey(appIcon);
    src = marks.get(key) ?? '';
    if (!src) {
      src = `data:image/svg+xml,${encodeURIComponent(avaMarkSvg(recipe, parts))}`;
      marks.set(key, src);
    }
  }
  return <img src={src} alt="" aria-hidden="true" draggable={false} className={`object-contain ${className}`} />;
}
