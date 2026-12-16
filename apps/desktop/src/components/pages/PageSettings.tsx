import type { PageFilter, ProfileBlock, Project } from '@/lib/api';
import { PAGE_FIELDS } from '@/lib/pages';
import { PRIORITIES, TASK_TYPES, columnsOf, shownServices, versionsOf } from '@/lib/tasks';

import { useEveryone } from '../Assignees';
import { Section } from '../profile/ProfileInspector';
import { Tabs } from '../Tabs';
import { tagsOf } from '../TaskActivity';
import { Select } from '../ui';

type ListKey = 'statuses' | 'types' | 'priorities' | 'services' | 'versions' | 'tags' | 'members';

const WITHIN = ['any', '7', '14', '30', '90'] as const;

/** A task block's settings on a project's page: which tasks (the board's filter), and for a chart how it groups them. */
export function TaskBlockSettings({
  project,
  block,
  onUpdate,
}: {
  project: Project;
  block: ProfileBlock;
  onUpdate: (patch: Partial<ProfileBlock>) => void;
}) {
  const everyone = useEveryone(project);
  if (block.kind !== 'taskList' && block.kind !== 'taskChart' && block.kind !== 'taskCount') return null;
  const filter: PageFilter = block.filter ?? {};
  const setFilter = (next: PageFilter) => {
    const clean = Object.fromEntries(
      Object.entries(next).filter(
        ([, v]: [string, unknown]) => v !== undefined && !(Array.isArray(v) && v.length === 0),
      ),
    ) as PageFilter;
    onUpdate({ filter: Object.keys(clean).length ? clean : null });
  };
  const toggle = (key: ListKey, value: string) => {
    const list: string[] = filter[key] ?? [];
    const next = list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
    setFilter({ ...filter, [key]: next });
  };
  const groups: { key: ListKey; label: string; options: { id: string; label: string }[] }[] = [
    { key: 'statuses', label: 'Status', options: columnsOf(project).map((c) => ({ id: c.id, label: c.name })) },
    { key: 'types', label: 'Type', options: TASK_TYPES },
    { key: 'priorities', label: 'Priority', options: [...PRIORITIES, { id: 'none', label: 'None' }] },
    {
      key: 'services',
      label: 'Service',
      options: shownServices(project.services).map((s) => ({ id: s.id, label: s.name })),
    },
    { key: 'versions', label: 'Version', options: versionsOf(project.tasks).map((v) => ({ id: v, label: v })) },
    { key: 'tags', label: 'Tag', options: tagsOf(project.tasks).map((t) => ({ id: t, label: t })) },
    {
      key: 'members',
      label: 'Assignee',
      options: [...everyone.map((a) => ({ id: a.id, label: a.name })), { id: 'none', label: 'No one' }],
    },
  ];
  const within = WITHIN.find((w) => w === String(filter.doneWithin ?? 'any')) ?? 'any';
  return (
    <>
      <Section
        title="Tasks"
        aside={
          block.filter ? (
            <button type="button" className="hover:text-foreground" onClick={() => onUpdate({ filter: null })}>
              Clear
            </button>
          ) : undefined
        }
      >
        <p className="text-xs text-muted">Nothing picked in a group lets every task through.</p>
        {groups
          .filter((g) => g.options.length > 0)
          .map((group) => (
            <div key={group.key} className="flex flex-col gap-1.5">
              <span className="text-xs text-muted">{group.label}</span>
              <div className="flex flex-wrap gap-1">
                {group.options.map((option) => {
                  const picked: readonly string[] = filter[group.key] ?? [];
                  const on = picked.includes(option.id);
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggle(group.key, option.id)}
                      className={`h-6 rounded-md border px-2 text-xs transition-colors duration-100 ${
                        on
                          ? 'border-border-strong bg-active text-foreground'
                          : 'border-border text-muted hover:bg-hover hover:text-foreground'
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px]">Done in the last</span>
          <Tabs
            label="Done in the last"
            value={within}
            options={WITHIN.map((w) => ({ id: w, label: w === 'any' ? 'Any' : `${w} d` }))}
            onChange={(w) => setFilter({ ...filter, doneWithin: w === 'any' ? undefined : Number(w) })}
          />
        </div>
      </Section>
      {block.kind !== 'taskList' && (
        <Section title={block.kind === 'taskChart' ? 'Chart' : 'Count'}>
          {block.kind === 'taskChart' && (
            <>
              <label className="flex items-center justify-between gap-3">
                <span className="text-[13px]">Group by</span>
                <Select
                  value={block.field ?? 'status'}
                  onChange={(e) => onUpdate({ field: PAGE_FIELDS.find((f) => f.id === e.target.value)?.id ?? null })}
                  className="w-40"
                >
                  {PAGE_FIELDS.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </Select>
              </label>
              {block.field !== 'doneWeek' && (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[13px]">Shape</span>
                  <Tabs
                    label="Shape"
                    value={block.chart ?? 'bar'}
                    options={[
                      { id: 'bar', label: 'Bars' },
                      { id: 'donut', label: 'Donut' },
                    ]}
                    onChange={(chart) => onUpdate({ chart })}
                  />
                </div>
              )}
            </>
          )}
          <div className="flex items-center justify-between gap-3">
            <span className="text-[13px]">Count</span>
            <Tabs
              label="Count"
              value={block.measure ?? 'tasks'}
              options={[
                { id: 'tasks', label: 'Tasks' },
                { id: 'points', label: 'Points' },
              ]}
              onChange={(measure) => onUpdate({ measure: measure === 'tasks' ? null : measure })}
            />
          </div>
        </Section>
      )}
    </>
  );
}
