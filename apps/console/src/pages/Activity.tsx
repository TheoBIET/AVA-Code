import { Button, Reveal } from '@ava/ui';
import { FolderKanban, Radio, User, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { type ActivityItem, api } from '../api';
import { useData } from '../live';
import { ActivityFeed } from '../parts/Activity';
import { Empty, ErrorNote, FilterSelect, PageHeader, Plate, RowsSkeleton, Segmented } from '../parts/kit';
import { notify } from '../parts/overlay';
import { href, navigate, paths, useLocation } from '../router';

const PAGE = 60;
type Kind = '' | 'task' | 'audit';

/**
 * Everything that happened, newest first: the boards' task activity and the server's audit log (access, admins,
 * members), as sentences. Filters live in the URL; older pages load on demand.
 */
export function Activity() {
  const { search } = useLocation();
  const project = search.get('project') ?? '';
  const login = search.get('login') ?? '';
  const kindParam = search.get('kind');
  const kind: Kind = kindParam === 'task' || kindParam === 'audit' ? kindParam : '';
  const query = { project, login, kind, limit: PAGE };

  const first = useData(`activity:${JSON.stringify(query)}`, () => api.activity(query));
  const projects = useData('projects', api.projects);
  const people = useData('people', api.people);

  // Older pages, loaded with Load more; dropped when the filters or the first page change.
  const [older, setOlder] = useState<{ items: ActivityItem[]; more: boolean } | null>(null);
  const [loading, setLoading] = useState(false);
  useEffect(() => setOlder(null), [first.data]);

  const items = [...(first.data?.items ?? []), ...(older?.items ?? [])];
  const more = older ? older.more : (first.data?.more ?? false);

  async function loadMore() {
    const last = items.at(-1);
    if (!last) return;
    setLoading(true);
    try {
      const page = await api.activity({ ...query, before: last.at });
      setOlder((before) => ({ items: [...(before?.items ?? []), ...page.items], more: page.more }));
    } catch (e) {
      notify('error', 'Could not load more', e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }

  function set(changes: Record<string, string | null>) {
    navigate(href(paths.activity, { project, login, kind, ...changes }), { replace: true });
  }

  const filtered = project !== '' || login !== '' || kind !== '';

  return (
    <>
      <PageHeader
        title="Activity"
        subtitle="What people and their agents did on the boards, and who got in, joined or left. Live."
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Segmented
          label="Kind"
          value={kind === '' ? 'all' : kind}
          onChange={(k) => set({ kind: k === 'all' ? null : k })}
          options={[
            { id: 'all', label: 'Everything' },
            { id: 'task', label: 'Boards' },
            { id: 'audit', label: 'Access' },
          ]}
        />
        <span className="mx-1 h-4 w-px bg-border-strong" aria-hidden="true" />
        <FilterSelect
          label="Project"
          icon={FolderKanban}
          active={project !== ''}
          value={project}
          onChange={(e) => set({ project: e.target.value || null })}
        >
          <option value="">All projects</option>
          {(projects.data?.projects ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </FilterSelect>
        <FilterSelect
          label="Person"
          icon={User}
          active={login !== ''}
          value={login}
          onChange={(e) => set({ login: e.target.value || null })}
        >
          <option value="">Everyone</option>
          {[...new Set([...(people.data?.people ?? []).map((p) => p.login), login].filter(Boolean))].sort().map((l) => (
            <option key={l} value={l}>
              {l}
            </option>
          ))}
        </FilterSelect>
        {filtered && (
          <button
            type="button"
            onClick={() => set({ project: null, login: null, kind: null })}
            className="inline-flex h-7 press items-center gap-1 rounded-control px-2 text-xs font-medium text-muted hover:bg-hover hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
            Clear
          </button>
        )}
      </div>

      {first.error && !first.data && <ErrorNote message={first.error} onRetry={first.reload} />}
      {!first.data && !first.error && (
        <Plate flush>
          <RowsSkeleton rows={8} label="Loading the activity" />
        </Plate>
      )}
      {first.data && (
        <Reveal className={`transition-opacity duration-200 ${first.stale ? 'opacity-60' : ''}`}>
          <Plate flush>
            {items.length === 0 ? (
              <Empty icon={Radio} title={filtered ? 'Nothing matches these filters' : 'Nothing has happened yet'}>
                {filtered
                  ? 'Try another person or project, or clear the filters.'
                  : 'Once a project is shared from AVA, its tasks, its people and its agents show up here as they move.'}
              </Empty>
            ) : (
              <ActivityFeed items={items} />
            )}
            {more && (
              <div className="flex justify-center px-4 py-3 shadow-[0_-1px_0_var(--color-border)]">
                <Button variant="ghost" disabled={loading} onClick={() => void loadMore()}>
                  {loading ? 'Loading…' : 'Load more'}
                </Button>
              </div>
            )}
          </Plate>
        </Reveal>
      )}
    </>
  );
}
