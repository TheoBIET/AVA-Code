import type { PickedIcon, Project } from '@/lib/api';

import { IconView } from './IconPicker';

/**
 * The project's logo in a squircle: the one picked for it, else its website's favicon, else its first letter; a ring
 * spins over it while the favicon loads.
 */
export function ProjectLogo({
  project,
  loading = false,
  className = '',
}: {
  project: Project;
  loading?: boolean;
  className?: string;
}) {
  const logo = project.logo ?? null;
  return (
    <span
      role={loading ? 'status' : undefined}
      aria-label={loading ? 'Loading the website’s logo' : undefined}
      className={`relative grid shrink-0 place-items-center overflow-hidden squircle ${className}`}
    >
      <Face project={project} logo={logo} loading={loading} />
      {loading && !logo && (
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          className="absolute inset-0 m-auto size-[60%] animate-spin text-muted"
        >
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2.5" />
          <path d="M21 12a9 9 0 0 0-9-9" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
        </svg>
      )}
    </span>
  );
}

/** What fills the squircle: the picked logo, the favicon, or the first letter. */
function Face({ project, logo, loading }: { project: Project; logo: PickedIcon | null; loading: boolean }) {
  if (logo) return <Picked logo={logo} />;
  if (project.icon) {
    return (
      <img src={project.icon} alt="" className={`size-full squircle object-contain ${loading ? 'opacity-40' : ''}`} />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="grid size-full place-items-center bg-active squircle font-semibold text-muted uppercase"
    >
      {loading ? '' : project.name.trim().charAt(0) || '·'}
    </span>
  );
}

/** A picked logo: a picture fills the squircle; an emoji sits on a quiet tint; an icon on a wash of its own colour. */
function Picked({ logo }: { logo: PickedIcon }) {
  if (logo.kind === 'image') return <IconView icon={logo} className="size-full" />;
  const wash = logo.color ? { background: `color-mix(in oklab, ${logo.color} 20%, var(--color-panel))` } : undefined;
  return (
    <span
      aria-hidden="true"
      style={wash}
      className="grid size-full place-items-center bg-active squircle text-foreground"
    >
      <IconView icon={logo} className={logo.kind === 'emoji' ? 'size-[78%]' : 'size-[58%]'} />
    </span>
  );
}
