import { useAppearance } from '@/lib/appearance';
import { type AppIcon, appIconUrl, useResolvedAppIcon } from '@/lib/appIcon';

/** Keep the image outside the SVG: browsers do not load external images inside an SVG img. */
export function AppIconImage({ icon, className = '' }: { icon: AppIcon; className?: string }) {
  return (
    <span aria-hidden="true" className={`relative inline-block shrink-0 ${className}`}>
      {icon.image && (
        <img
          src={icon.image}
          alt=""
          draggable={false}
          className="absolute inset-[9.765625%] size-[80.46875%] rounded-[22.45%] object-cover"
        />
      )}
      <img src={appIconUrl(icon, !!icon.image)} alt="" draggable={false} className="relative size-full max-w-none" />
    </span>
  );
}

/** The selected Dock artwork in About and update notices, including custom backgrounds. */
export function SelectedAppIcon({ className = '' }: { className?: string }) {
  const [appearance] = useAppearance();
  return <AppIconImage icon={useResolvedAppIcon(appearance.appIcon)} className={className} />;
}
