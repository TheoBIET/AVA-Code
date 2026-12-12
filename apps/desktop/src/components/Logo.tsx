import avaCharacter from '@/assets/ava/ava.svg';
import { useAppearance } from '@/lib/appearance';
import { DEFAULT_ICON, avaMarkSvg, avaRecipeOf, choiceKey, useAvaParts } from '@/lib/avaIcon';

const marks = new Map<string, string>();

/**
 * AVA Code's mark: AVA, the character, alone, without a ground, so the Home button never reads as one more project.
 * The designer's drawing (`brand/ava-personnage.svg`); with another AVA picked in Settings › Appearance, that one's
 * body, eyes and accessories, once the kit's parts are loaded.
 */
export function Logo({ className = '' }: { className?: string }) {
  const [appearance] = useAppearance();
  const { appIcon } = appearance;
  const parts = useAvaParts(appIcon !== DEFAULT_ICON);
  let src = avaCharacter;
  if (appIcon !== DEFAULT_ICON && parts) {
    const key = choiceKey(appIcon);
    src = marks.get(key) ?? '';
    if (!src) {
      src = `data:image/svg+xml,${encodeURIComponent(avaMarkSvg(avaRecipeOf(appIcon), parts))}`;
      marks.set(key, src);
    }
  }
  return <img src={src} alt="" aria-hidden="true" draggable={false} className={`object-contain ${className}`} />;
}
