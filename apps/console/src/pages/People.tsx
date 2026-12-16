import { Button, IconButton, Input, PLATE_ROWS, Reveal } from '@ava/ui';
import { Building2, ListChecks, Plus, Search, Trash2, Users } from 'lucide-react';
import { type FormEvent, useMemo, useState } from 'react';

import { api, type Person, type Settings } from '../api';
import { formatCost, formatWhole } from '../format';
import { useData } from '../live';
import {
  Ago,
  Avatar,
  Badge,
  ColumnHead,
  Empty,
  ErrorNote,
  LiveDot,
  PageHeader,
  Plate,
  ProjectMark,
  RowsSkeleton,
} from '../parts/kit';
import { ConfirmDialog, notify } from '../parts/overlay';
import { href, Link, paths } from '../router';

const GRID =
  'grid grid-cols-[minmax(0,1.3fr)_minmax(0,1.4fr)_84px] items-center gap-4 2xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1.4fr)_88px_56px_84px]';

/** Everyone who uses the server: members of shared projects, admins and allowlisted logins; and the allowlist. */
export function People() {
  const people = useData('people', api.people);
  const settings = useData('settings', api.settings);
  const [query, setQuery] = useState('');

  const list = useMemo(() => {
    const words = query.trim().toLowerCase();
    return (people.data?.people ?? [])
      .filter(
        (p) =>
          !words || p.login.includes(words) || p.projects.some((x) => (x.name ?? '').toLowerCase().includes(words)),
      )
      .sort((a, b) => (b.lastSeen ?? 0) - (a.lastSeen ?? 0) || a.login.localeCompare(b.login));
  }, [people.data, query]);

  return (
    <>
      <PageHeader
        title="People"
        subtitle={
          people.data
            ? `${people.data.people.length} ${people.data.people.length === 1 ? 'person' : 'people'} · cost over ${people.data.costDays} days`
            : 'Who uses this server, and who may.'
        }
        actions={
          people.data &&
          people.data.people.length > 0 && (
            <label className="relative flex items-center">
              <Search className="pointer-events-none absolute left-2.5 size-4 text-faint" aria-hidden="true" />
              <span className="sr-only">Find someone</span>
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find someone"
                className="h-7 w-52 pl-8"
              />
            </label>
          )
        }
      />
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0">
          {people.error && !people.data && <ErrorNote message={people.error} onRetry={people.reload} />}
          {!people.data && !people.error && (
            <div className={PLATE_ROWS}>
              <RowsSkeleton rows={5} label="Loading people" />
            </div>
          )}
          {people.data && people.data.people.length === 0 && (
            <Reveal className={PLATE_ROWS}>
              <Empty icon={Users} title="Nobody yet">
                People show up once they share a project or join one from AVA, or once you add them to the allowlist.
              </Empty>
            </Reveal>
          )}
          {people.data && people.data.people.length > 0 && (
            <Reveal className={PLATE_ROWS}>
              <div className={`${GRID} min-h-9 px-4`}>
                <ColumnHead>Person</ColumnHead>
                <ColumnHead>Projects</ColumnHead>
                <ColumnHead className="hidden 2xl:block">Last seen</ColumnHead>
                <ColumnHead className="hidden text-right 2xl:block">Done</ColumnHead>
                <ColumnHead className="text-right">Cost</ColumnHead>
              </div>
              {list.map((person) => (
                <PersonRow key={person.login} person={person} />
              ))}
              {list.length === 0 && <p className="px-4 py-6 text-center text-muted">Nobody matches “{query}”.</p>}
            </Reveal>
          )}
        </div>
        <Reveal order={1} className="min-w-0">
          <Allowlist
            settings={settings.data}
            error={settings.error}
            orgs={people.data?.orgs ?? []}
            onChange={settings.reload}
          />
        </Reveal>
      </div>
    </>
  );
}

function PersonRow({ person }: { person: Person }) {
  return (
    <div className={`${GRID} min-h-[60px] px-4 py-2.5 transition-colors duration-[120ms] hover:bg-hover/60`}>
      <span className="flex min-w-0 items-center gap-3">
        <span className="relative">
          <Avatar login={person.login} size={32} />
          {person.working > 0 && (
            <span
              title={`${person.working} agent${person.working === 1 ? '' : 's'} working`}
              className="absolute -right-0.5 -bottom-0.5 grid size-3 place-items-center rounded-full bg-panel"
            >
              <LiveDot />
            </span>
          )}
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <a
              href={`https://github.com/${person.login}`}
              target="_blank"
              rel="noreferrer"
              className="truncate font-medium hover:underline"
            >
              {person.login}
            </a>
            {person.owner ? <Badge tone="accent">Owner</Badge> : person.admin && <Badge tone="accent">Admin</Badge>}
            {person.allowed && <Badge>Allowed</Badge>}
          </span>
          <span className="num truncate text-xs text-faint">
            {formatWhole(person.actions)} action{person.actions === 1 ? '' : 's'}
            <span className="2xl:hidden">
              {' '}
              · {person.done} done · <Ago ms={person.lastSeen} />
            </span>
          </span>
        </span>
      </span>
      <span className="flex min-w-0 flex-wrap gap-1">
        {person.projects.length === 0 && <span className="text-xs text-faint">No project</span>}
        {person.projects.map((project) => (
          <Link
            key={project.id}
            to={paths.project(project.id)}
            title={`${project.role} of ${project.name ?? 'a project'}`}
            className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-chip bg-hover pr-2 pl-1 text-xs hover:bg-active"
          >
            <ProjectMark id={project.id} name={project.name ?? '?'} size={16} />
            <span className="truncate">{project.name}</span>
            {project.role !== 'member' && <span className="text-[11px] text-faint">{project.role}</span>}
          </Link>
        ))}
      </span>
      <Ago ms={person.lastSeen} className="hidden text-xs text-muted 2xl:block" />
      <span className="num hidden text-right text-[13px] 2xl:block">{person.done}</span>
      <span className="text-right">
        {person.cost > 0 ? (
          <Link
            to={href(paths.costs, { login: person.login })}
            className="num font-medium hover:text-accent-text hover:underline"
          >
            {formatCost(person.cost)}
          </Link>
        ) : (
          <span className="text-faint">—</span>
        )}
      </span>
    </div>
  );
}

/** An organisation (GitHub) or a group (GitLab): everyone in it. */
const isGroup = (entry: string) => entry.startsWith('org:') || entry.startsWith('group:');

function allowlistNote(settings: Settings | null, count: number): string {
  if (settings?.dev) return 'In development mode every account may use the server, whatever the list says.';
  if (count === 0)
    return 'Empty: only the admins may use the server. Add GitHub logins or org:name for a whole organisation, GitLab accounts (user@gitlab.com) or group:path for a GitLab group.';
  return 'Only these accounts, and the admins, may share projects and join them.';
}

/**
 * Who may use the server: GitHub logins, and `org:name` for everyone in an organisation; GitLab accounts
 * (`user@host`), and `group:path` for everyone in a GitLab group or its subgroups.
 */
function Allowlist({
  settings,
  error,
  orgs,
  onChange,
}: {
  settings: Settings | null;
  error: string | null;
  orgs: string[];
  onChange: () => void;
}) {
  const [entry, setEntry] = useState('');
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  async function add(event: FormEvent) {
    event.preventDefault();
    const value = entry.trim();
    if (!value) return;
    setBusy(true);
    setInvalid(null);
    try {
      await api.allow(value);
      setEntry('');
      onChange();
      notify('success', `${value} is on the allowlist`);
    } catch (e) {
      setInvalid(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove(value: string) {
    try {
      await api.disallow(value);
      onChange();
      notify('success', `${value} is off the allowlist`);
    } catch (e) {
      notify('error', `Could not remove ${value}`, e instanceof Error ? e.message : String(e));
    }
  }

  const entries = [...(settings?.allowed ?? [])].sort(
    (a, b) => Number(isGroup(b.entry)) - Number(isGroup(a.entry)) || a.entry.localeCompare(b.entry),
  );

  return (
    <Plate
      title={
        <span className="flex items-center gap-2">
          <ListChecks className="size-4 text-faint" aria-hidden="true" />
          Allowlist
        </span>
      }
      count={settings ? entries.length : undefined}
      flush
    >
      <div className="flex flex-col gap-2 px-4 pt-3 pb-3">
        <p className="text-xs leading-[17px] text-muted">{allowlistNote(settings, entries.length)}</p>
        <form onSubmit={(e) => void add(e)} className="flex gap-2">
          <Input
            value={entry}
            onChange={(e) => {
              setEntry(e.target.value);
              setInvalid(null);
            }}
            placeholder="login, org:name, user@gitlab.com or group:path"
            aria-label="GitHub login or org: and an organisation, GitLab account or group: and a group"
            aria-invalid={invalid ? true : undefined}
            spellCheck={false}
            autoComplete="off"
            className="flex-1 font-mono text-xs"
          />
          <Button type="submit" variant="primary" disabled={busy || entry.trim() === ''} className="h-8">
            <Plus />
            Add
          </Button>
        </form>
        {invalid && <p className="text-xs text-danger">{invalid}</p>}
        {orgs.length > 0 && (
          <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
            Organisations:
            {orgs.map((org) => (
              <span
                key={org}
                className="inline-flex items-center gap-1 rounded-chip bg-hover px-1.5 py-0.5 font-mono text-[11px] text-foreground"
              >
                <Building2 className="size-3 text-faint" aria-hidden="true" />
                {org}
              </span>
            ))}
          </p>
        )}
      </div>
      {error && !settings && (
        <div className="px-4 pb-4">
          <ErrorNote message={error} />
        </div>
      )}
      {!settings && !error && <RowsSkeleton rows={3} label="Loading the allowlist" />}
      {entries.length > 0 && (
        <ul className="flex flex-col shadow-[0_-1px_0_var(--color-border)]">
          {entries.map((allowed) => {
            const org = allowed.entry.startsWith('org:') ? allowed.entry.slice(4) : null;
            const group = allowed.entry.startsWith('group:') ? allowed.entry.slice(6) : null;
            return (
              <li
                key={allowed.entry}
                className="group flex min-h-11 items-center gap-3 px-4 py-2 transition-colors duration-[120ms] hover:bg-hover/60 [&+&]:shadow-[0_-1px_0_var(--color-border)]"
              >
                {org || group ? (
                  <span className="grid size-[26px] shrink-0 place-items-center bg-accent-soft squircle text-accent-text">
                    <Building2 className="size-3.5" aria-hidden="true" />
                  </span>
                ) : (
                  <Avatar login={allowed.entry} size={26} />
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium">
                    {org ?? group ?? allowed.entry}
                    {org && <span className="ml-1.5 text-xs font-normal text-faint">everyone in the organisation</span>}
                    {group && (
                      <span className="ml-1.5 text-xs font-normal text-faint">everyone in the GitLab group</span>
                    )}
                  </span>
                  <span className="truncate text-xs text-faint">
                    added by {allowed.addedBy} · <Ago ms={allowed.at} />
                  </span>
                </span>
                <IconButton
                  label={`Remove ${allowed.entry}`}
                  size="sm"
                  variant="danger"
                  className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
                  onClick={() => setRemoving(allowed.entry)}
                >
                  <Trash2 />
                </IconButton>
              </li>
            );
          })}
        </ul>
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove ${removing} from the allowlist?`}
          confirm="Remove"
          onConfirm={() => remove(removing)}
          onClose={() => setRemoving(null)}
        >
          {isGroup(removing)
            ? 'People allowed only through this organisation lose access to the server and its shared projects at once.'
            : `${removing} loses access to the server and its shared projects at once, unless an organisation on the list lets them in.`}
        </ConfirmDialog>
      )}
    </Plate>
  );
}
