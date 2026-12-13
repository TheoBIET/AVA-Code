import { GlobeIcon, PencilSimpleIcon, PlusIcon } from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type FormEvent, useState } from 'react';

import type { Project } from '@/lib/api';
import type { ProjectActions } from '@/lib/useProjects';

import { Button, IconButton, Input } from './ui';

/** The project's website: a link, edited in place. Saving fetches its favicon as the project's logo. */
export function WebsiteField({ project, actions }: { project: Project; actions: ProjectActions }) {
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState(project.website ?? '');

  // Optimistic: the link shows at once and the logo loads behind it; a rejected address comes back as an error.
  function submit(event: FormEvent) {
    event.preventDefault();
    void actions.setProjectWebsite(project.id, url.trim() || null);
    setEditing(false);
  }

  if (editing) {
    return (
      <form onSubmit={submit} className="flex items-center gap-2">
        <Input
          autoFocus
          aria-label="Website"
          placeholder="acme.dev"
          className="w-72"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setEditing(false)}
        />
        <Button variant="ghost" onClick={() => setEditing(false)}>
          Cancel
        </Button>
        <Button type="submit" variant="primary">
          Save
        </Button>
      </form>
    );
  }

  if (!project.website) {
    return (
      <Button variant="ghost" className="-ml-2.5 self-start" onClick={() => setEditing(true)}>
        <PlusIcon className="size-3.5" /> Add website
      </Button>
    );
  }

  return (
    <div className="group flex items-center gap-1.5 text-muted">
      <GlobeIcon className="size-3.5 shrink-0" />
      <button
        type="button"
        onClick={() => void openUrl(project.website ?? '')}
        className="truncate hover:text-foreground hover:underline"
      >
        {host(project.website)}
      </button>
      <IconButton
        label="Edit website"
        size="sm"
        className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
        onClick={() => {
          setUrl(project.website ?? '');
          setEditing(true);
        }}
      >
        <PencilSimpleIcon className="size-3.5" />
      </IconButton>
    </div>
  );
}

/** `https://www.acme.dev/shop/` reads `acme.dev/shop`. */
function host(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/$/, '');
    return parsed.host.replace(/^www\./, '') + path;
  } catch {
    return url;
  }
}
