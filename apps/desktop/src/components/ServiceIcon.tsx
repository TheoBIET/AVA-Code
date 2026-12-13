import { CubeIcon } from '@getnothing/icons';
import { useRef, useState } from 'react';

import type { Service, ServiceIcon as Icon } from '@/lib/api';
import { defaultIcon } from '@/lib/techIcons';

import { IconPicker, IconView, LogoSvg } from './IconPicker';

export { loadLogos } from './IconPicker';

/** The service's icon: the chosen one, or the logo of its stack. */
export function ServiceIconView({ service, className = 'size-4' }: { service: Service; className?: string }) {
  if (service.icon) return <IconView icon={service.icon} className={className} />;
  const logo = defaultIcon(service);
  if (logo) return <LogoSvg icon={logo} color={null} className={className} />;
  return <CubeIcon className={`${className} text-faint`} />;
}

/** The service's icon on a small tile, a button that opens the picker. */
export function ServiceIconButton({ service, onChange }: { service: Service; onChange: (icon: Icon | null) => void }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        aria-label={`Change ${service.name}'s icon`}
        title="Change icon"
        onClick={() => setOpen((o) => !o)}
        className={`flex size-8 shrink-0 press items-center justify-center rounded-[9px] bg-plate-2 text-[18px] shadow-[inset_0_0_0_1px_var(--color-border)] hover:bg-active ${open ? 'bg-active' : ''}`}
      >
        <ServiceIconView service={service} className="size-[18px]" />
      </button>
      {open && button.current && (
        <IconPicker
          anchor={button.current}
          current={service.icon}
          tabs={['tech', 'emoji', 'symbol', 'upload']}
          label={`${service.name}'s icon`}
          removeLabel="Back to the logo of its stack"
          onPick={onChange}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
