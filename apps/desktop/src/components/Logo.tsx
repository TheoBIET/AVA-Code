import { useAppearance } from '@/lib/appearance';
import { avaLayers, avaRecipeOf } from '@/lib/avaIcon';

/**
 * AVA Code's mark: AVA, the character, alone, without a ground, so the Home button never reads as one more project:
 * the body, eyes and accessories of the AVA picked in Settings › Appearance (the original by default).
 */
export function Logo({ className = '' }: { className?: string }) {
  const [appearance] = useAppearance();
  return (
    <span aria-hidden="true" className={`relative inline-block ${className}`}>
      {avaLayers(avaRecipeOf(appearance.appIcon), false).map((url) => (
        <img key={url} src={url} alt="" draggable={false} className="absolute inset-0 size-full max-w-none" />
      ))}
    </span>
  );
}
