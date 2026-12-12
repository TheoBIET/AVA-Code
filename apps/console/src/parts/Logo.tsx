import avaIcon from '../assets/ava-icon.svg';

/** AVA Code's mark: AVA, the character, on its pearl ground (the designer's app icon, `brand/ava-icone-perle-entier.svg`). */
export function Logo({ className = 'size-7' }: { className?: string }) {
  return <img src={avaIcon} alt="" aria-hidden="true" draggable={false} className={className} />;
}
