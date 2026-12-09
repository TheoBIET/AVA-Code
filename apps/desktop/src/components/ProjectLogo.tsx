import type { Project } from '@/lib/api';

/** The website's favicon, or the project's first letter, in a squircle; a ring spins over it while the favicon loads. */
export function ProjectLogo({
  project,
  loading = false,
  className = '',
}: {
  project: Project;
  loading?: boolean;
  className?: string;
}) {
  return (
    <span
      role={loading ? 'status' : undefined}
      aria-label={loading ? 'Loading the website’s logo' : undefined}
      className={`relative grid shrink-0 place-items-center overflow-hidden squircle ${className}`}
    >
      {project.icon ? (
        <img src={project.icon} alt="" className={`size-full squircle object-contain ${loading ? 'opacity-40' : ''}`} />
      ) : (
        <span
          aria-hidden="true"
          className="grid size-full place-items-center bg-active squircle font-semibold text-muted uppercase"
        >
          {loading ? '' : project.name.trim().charAt(0) || '·'}
        </span>
      )}
      {loading && (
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
