import { type FormEvent, useState } from 'react';

import { Button, Input } from './ui';

type Props = {
  initialName?: string;
  initialRepoUrl?: string;
  submitLabel: string;
  onSubmit: (name: string, repoUrl: string) => Promise<boolean>;
  onCancel: () => void;
};

/** Name and optional repository URL (GitHub or GitLab) of a service, to add one or edit it. Sits in the service list as a row. */
export function ServiceForm({ initialName = '', initialRepoUrl = '', submitLabel, onSubmit, onCancel }: Props) {
  const [name, setName] = useState(initialName);
  const [repoUrl, setRepoUrl] = useState(initialRepoUrl);

  async function submit(event: FormEvent) {
    event.preventDefault();
    await onSubmit(name, repoUrl);
  }

  return (
    <form
      onSubmit={submit}
      onKeyDown={(e) => e.key === 'Escape' && onCancel()}
      className="flex items-center gap-2 bg-hover/50 px-3 py-2.5"
    >
      <Input
        autoFocus
        aria-label="Service name"
        className="w-44"
        placeholder="Service name"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Input
        aria-label="Repository URL"
        className="flex-1 font-mono text-xs"
        placeholder="Repository URL (optional)"
        value={repoUrl}
        onChange={(e) => setRepoUrl(e.target.value)}
      />
      <Button variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      <Button type="submit" variant="primary" disabled={name.trim() === ''}>
        {submitLabel}
      </Button>
    </form>
  );
}
