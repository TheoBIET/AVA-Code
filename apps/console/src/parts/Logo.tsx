import avaIcon from '../assets/ava-icon.png';

/** AVA Code's mark: AVA, the character, in 3D on its lilac ground (the app's icon). */
export function Logo({ className = 'size-7' }: { className?: string }) {
  return <img src={avaIcon} alt="" aria-hidden="true" draggable={false} className={className} />;
}
