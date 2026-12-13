import {
  ArrowClockwiseIcon,
  ArrowSquareOutIcon,
  CaretRightIcon,
  MagnifyingGlassIcon,
  PlusIcon,
  SealCheckIcon,
  ShieldCheckIcon,
  ShieldIcon,
  ShieldSlashIcon,
  ShieldWarningIcon,
  XIcon,
} from '@getnothing/icons';
import { openUrl } from '@tauri-apps/plugin-opener';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useState } from 'react';

import {
  type Audit,
  type LockedSkill,
  type Project,
  type ProjectSkills,
  type SkillAudit,
  type SkillBoard,
  type SkillHit,
  api as backend,
  errorMessage,
} from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { formatCount, shortPath } from '@/lib/format';
import { optimistic } from '@/lib/optimistic';
import type { ProjectActions } from '@/lib/useProjects';

import { AvaSkillsCard } from './AvaSkillsCard';
import { useOverlay } from './Overlay';
import { SkeletonList } from './Skeleton';
import { Tabs } from './Tabs';
import { Button, IconButton, Input } from './ui';

type Props = { project: Project; actions: ProjectActions };

/**
 * The project's agent skills, as its folder's `skills-lock.json` lists them, each with the security report skills.sh
 * publishes; skills.sh is searched in a side panel. Adding and removing run the `skills` CLI in Terminal, so the person
 * picks the agents and sees what it does; the list reloads when AVA comes back to the front.
 */
export function SkillsView({ project, actions }: Props) {
  const cacheKey = `skills:${project.id}`;
  const [skills, setSkills] = useState<ProjectSkills | null>(() => peek(cacheKey));
  const [error, setError] = useState<string | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const { openMenu, confirm } = useOverlay();

  const load = useCallback(async () => {
    try {
      setSkills(keep(cacheKey, await backend.projectSkills(project.id)));
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [project.id, cacheKey]);

  useEffect(() => {
    setSkills(peek(cacheKey));
    void load();
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [load, project.path, cacheKey]);

  /** Opens Terminal on the `skills` CLI; a failure says why in a toast, with Retry. */
  async function run(error: string, task: () => Promise<void>) {
    await optimistic({ call: task, error });
  }

  async function remove(skill: LockedSkill) {
    const ok = await confirm({
      title: `Remove ${skill.name}?`,
      body: 'Terminal opens on `npx skills remove`, in the project’s folder, for every agent it was installed for.',
      confirmLabel: 'Remove skill',
      danger: true,
    });
    if (ok) await run('Couldn’t remove the skill', () => backend.removeSkill(project.id, skill.name));
  }

  const installed = new Set(skills?.skills.map((s) => `${s.source}/${s.name}`) ?? []);
  const canEdit = project.path !== null;

  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-10 py-8">
          <AvaSkillsCard />
          <header className="flex items-start gap-3">
            <div className="flex min-w-0 flex-col gap-1">
              <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-[-0.01em]">
                Skills
                {skills && <span className="font-normal text-muted tabular-nums">{skills.skills.length}</span>}
              </h2>
              <Source project={project} skills={skills} onPick={() => void actions.pickProjectPath(project.id)} />
            </div>
            <div className="ml-auto flex shrink-0 gap-2">
              <IconButton label="Read the lock file again" onClick={() => void load()}>
                <ArrowClockwiseIcon className="size-4" />
              </IconButton>
              <Button variant={browsing ? 'secondary' : 'primary'} onClick={() => setBrowsing((b) => !b)}>
                <MagnifyingGlassIcon className="size-3.5" /> Browse skills.sh
              </Button>
            </div>
          </header>

          {error && <p className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-danger">{error}</p>}
          {skills?.error && <p className="text-muted">{skills.error}</p>}

          {skills === null && !error && <SkeletonList framed label="Reading skills-lock.json" />}

          {skills && skills.skills.length === 0 && (
            <div className="flex flex-col items-start gap-3 rounded-lg border border-dashed border-border px-5 py-6">
              <p className="max-w-[60ch] text-muted">
                {canEdit
                  ? 'No skills yet. Skills teach Claude Code, Codex and other agents how this project works: its stack, its conventions, its tools. They are listed in skills-lock.json, so a fresh clone gets them back with npx skills install.'
                  : 'Choose the project’s folder to see its skills and add new ones.'}
              </p>
              {canEdit ? (
                <Button onClick={() => setBrowsing(true)}>
                  <PlusIcon className="size-3.5" /> Add a skill
                </Button>
              ) : (
                <Button onClick={() => void actions.pickProjectPath(project.id)}>Choose folder</Button>
              )}
            </div>
          )}

          {skills && skills.skills.length > 0 && (
            <ul className="stagger divide-y divide-border overflow-hidden rounded-lg border border-border">
              {skills.skills.map((skill) => {
                const expanded = open === skill.name;
                return (
                  <li key={skill.name}>
                    <SkillRow
                      skill={skill}
                      expanded={expanded}
                      onToggle={() => setOpen(expanded ? null : skill.name)}
                      onContextMenu={(e) =>
                        openMenu(e, [
                          {
                            label: 'Open on skills.sh',
                            onSelect: () => void openUrl(`https://skills.sh/${skill.source}/${skill.name}`),
                          },
                          ...(skill.sourceType === 'github'
                            ? [
                                {
                                  label: 'View the source on GitHub',
                                  onSelect: () => void openUrl(sourceUrl(skill)),
                                },
                              ]
                            : []),
                          { label: 'Copy name', onSelect: () => void navigator.clipboard.writeText(skill.name) },
                          'separator',
                          {
                            label: 'Remove…',
                            danger: true,
                            disabled: !canEdit,
                            onSelect: () => void remove(skill),
                          },
                        ])
                      }
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      {browsing && (
        <BrowsePanel
          installed={installed}
          canAdd={canEdit}
          onAdd={(hit) => run('Couldn’t add the skill', () => backend.addSkill(project.id, hit.source, hit.skillId))}
          onPickFolder={() => void actions.pickProjectPath(project.id)}
          onClose={() => setBrowsing(false)}
        />
      )}
    </div>
  );
}

function Source({ project, skills, onPick }: { project: Project; skills: ProjectSkills | null; onPick: () => void }) {
  if (project.path) {
    return (
      <p className="truncate font-mono text-xs text-muted" title={project.path}>
        {shortPath(project.path)}/skills-lock.json
      </p>
    );
  }
  return (
    <p className="text-muted">
      {skills?.from === 'github' && skills.repo ? `Read from ${skills.repo.path} on GitHub. ` : 'No folder yet. '}
      <button type="button" onClick={onPick} className="text-foreground hover:underline">
        Choose the project’s folder
      </button>{' '}
      to add skills.
    </p>
  );
}

function SkillRow({
  skill,
  expanded,
  onToggle,
  onContextMenu,
}: {
  skill: LockedSkill;
  expanded: boolean;
  onToggle: () => void;
  onContextMenu: (event: MouseEvent) => void;
}) {
  const audit = useAudit(skill.source, skill.name);
  return (
    <>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={onToggle}
        onContextMenu={onContextMenu}
        className="flex min-h-12 w-full items-center gap-3 px-3 py-2 text-left transition-colors duration-100 hover:bg-hover/60"
      >
        <CaretRightIcon
          className={`size-3.5 shrink-0 text-faint transition-transform duration-150 ${expanded ? 'rotate-90' : ''}`}
        />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate">{skill.name}</span>
          <span className="truncate font-mono text-xs text-muted">{skill.source}</span>
        </span>
        <Verdict audit={audit} />
      </button>
      {expanded && (
        <div className="border-t border-border bg-window/50 px-3 py-3 pl-9">
          <Report audit={audit} />
        </div>
      )}
    </>
  );
}

function BrowsePanel({
  installed,
  canAdd,
  onAdd,
  onPickFolder,
  onClose,
}: {
  installed: ReadonlySet<string>;
  canAdd: boolean;
  onAdd: (hit: SkillHit) => Promise<void>;
  onPickFolder: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<SkillHit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<SkillHit | null>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setHits(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      backend
        .searchSkills(q)
        .then((found) => {
          if (!live) return;
          setHits(found);
          setError(null);
        })
        .catch((e: unknown) => live && setError(errorMessage(e)));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query]);

  return (
    <aside
      aria-label="Browse skills.sh"
      className="flex w-[400px] shrink-0 animate-slide-in flex-col border-l border-border"
    >
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-3">
        {picked ? (
          <Button variant="ghost" className="-ml-1" onClick={() => setPicked(null)}>
            <CaretRightIcon className="size-3.5 rotate-180" /> Results
          </Button>
        ) : (
          <span className="font-medium">skills.sh</span>
        )}
        <IconButton label="Close" className="ml-auto" onClick={onClose}>
          <XIcon className="size-4" />
        </IconButton>
      </div>

      {picked ? (
        <SkillDetail
          hit={picked}
          installed={installed.has(`${picked.source}/${picked.skillId}`)}
          canAdd={canAdd}
          onAdd={() => onAdd(picked)}
          onPickFolder={onPickFolder}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="p-3">
            <div className="relative">
              <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
              <Input
                autoFocus
                aria-label="Search skills"
                placeholder="Search skills"
                className="w-full pl-8"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3">
            {error && <p className="px-2 text-danger">{error}</p>}
            {hits === null && (
              <div className="flex flex-col gap-3 pt-1">
                <div className="flex flex-wrap gap-1.5 px-2">
                  {SUGGESTIONS.map((s) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => setQuery(s)}
                      className="rounded-md border border-border px-2 py-1 text-xs text-muted transition-colors duration-100 hover:border-border-strong hover:text-foreground"
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <Leaderboard installed={installed} onPick={setPicked} />
              </div>
            )}
            {hits?.length === 0 && <p className="px-2 text-muted">No skill matches “{query.trim()}”.</p>}
            {hits && hits.length > 0 && (
              <ul className="flex flex-col">
                {hits.map((hit) => (
                  <HitRow key={hit.id} hit={hit} installed={installed} onPick={setPicked} />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </aside>
  );
}

const BOARDS: { id: SkillBoard; label: string }[] = [
  { id: 'all', label: 'All time' },
  { id: 'trending', label: 'Trending' },
  { id: 'hot', label: 'Hot' },
];
const PAGE = 50;

/** skills.sh's leaderboards, to browse without a word to search: all time, trending (24 hours), hot. */
function Leaderboard({ installed, onPick }: { installed: ReadonlySet<string>; onPick: (hit: SkillHit) => void }) {
  const [board, setBoard] = useState<SkillBoard>('all');
  const key = `skills.sh:${board}`;
  const [lists, setLists] = useState<Partial<Record<SkillBoard, SkillHit[]>>>(() => ({
    [board]: peek<SkillHit[]>(key) ?? undefined,
  }));
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(PAGE);
  const list = lists[board];

  useEffect(() => {
    let live = true;
    setError(null);
    backend
      .skillLeaderboard(board)
      .then((found) => live && setLists((l) => ({ ...l, [board]: keep(`skills.sh:${board}`, found) })))
      .catch((e: unknown) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [board]);

  return (
    <section aria-label="skills.sh leaderboard" className="flex flex-col gap-2">
      <div className="flex items-center gap-2 px-2">
        <Tabs
          label="Leaderboard"
          value={board}
          options={BOARDS}
          onChange={(b) => {
            setBoard(b);
            setShown(PAGE);
          }}
        />
        <button
          type="button"
          aria-label="Open the leaderboard on skills.sh"
          title="Open on skills.sh"
          onClick={() => void openUrl(`https://skills.sh/${board === 'all' ? '' : board}`)}
          className="ml-auto grid size-7 place-items-center rounded-md text-muted hover:bg-hover hover:text-foreground"
        >
          <ArrowSquareOutIcon className="size-3.5" />
        </button>
      </div>
      {error && !list && <p className="px-2 text-danger">{error}</p>}
      {!list && !error && <SkeletonList rows={8} label="Reading the skills.sh leaderboard" dense />}
      {list && (
        <ol className="flex flex-col">
          {list.slice(0, shown).map((hit, i) => (
            <HitRow key={hit.id} hit={hit} rank={i + 1} installed={installed} onPick={onPick} hot={board === 'hot'} />
          ))}
        </ol>
      )}
      {list && list.length > shown && (
        <Button variant="ghost" className="mx-2 self-start" onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, list.length - shown)} more
        </Button>
      )}
    </section>
  );
}

/** A skill in a list: its name and repository, then installed, its installs, or (hot) what it gained since yesterday. */
function HitRow({
  hit,
  rank,
  hot = false,
  installed,
  onPick,
}: {
  hit: SkillHit;
  rank?: number;
  hot?: boolean;
  installed: ReadonlySet<string>;
  onPick: (hit: SkillHit) => void;
}) {
  let count = (
    <span className="text-xs text-muted tabular-nums" title={`${hit.installs} installs`}>
      {formatCount(hit.installs)}
    </span>
  );
  if (installed.has(`${hit.source}/${hit.skillId}`)) count = <span className="text-xs text-muted">Installed</span>;
  else if (hot && hit.change != null)
    count = (
      <span className="text-xs text-success tabular-nums" title={`${hit.change} installs since yesterday`}>
        +{formatCount(hit.change)}
      </span>
    );
  return (
    <li>
      <button
        type="button"
        onClick={() => onPick(hit)}
        className="flex w-full items-center gap-3 rounded-md px-2 py-2 text-left transition-colors duration-100 hover:bg-hover"
      >
        {rank !== undefined && <span className="w-6 shrink-0 text-right text-xs text-faint tabular-nums">{rank}</span>}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate">{hit.name}</span>
            {hit.isOfficial && <SealCheckIcon className="size-3.5 shrink-0 text-accent" title="Official" />}
          </span>
          <span className="truncate font-mono text-xs text-muted">{hit.source}</span>
        </span>
        {count}
      </button>
    </li>
  );
}

function SkillDetail({
  hit,
  installed,
  canAdd,
  onAdd,
  onPickFolder,
}: {
  hit: SkillHit;
  installed: boolean;
  canAdd: boolean;
  onAdd: () => Promise<void>;
  onPickFolder: () => void;
}) {
  const audit = useAudit(hit.source, hit.skillId);
  const verdict = audit === 'loading' || audit instanceof Error ? null : verdictOf(audit);
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-[15px] font-semibold">{hit.name}</h3>
        <p className="font-mono text-xs text-muted">{hit.source}</p>
        <p className="text-xs text-muted tabular-nums">{formatCount(hit.installs)} installs</p>
      </div>

      <div className="mt-4 flex gap-2">
        {installed && (
          <Button disabled>
            <ShieldCheckIcon className="size-3.5" /> Installed
          </Button>
        )}
        {!installed && canAdd && (
          <Button variant={verdict === 'flagged' ? 'secondary' : 'primary'} onClick={() => void onAdd()}>
            <PlusIcon className="size-3.5" /> {verdict === 'flagged' ? 'Add anyway' : 'Add to project'}
          </Button>
        )}
        {!installed && !canAdd && <Button onClick={onPickFolder}>Choose the project’s folder first</Button>}
        <Button
          variant="ghost"
          onClick={() => void openUrl(`https://skills.sh/${hit.source}/${encodeURIComponent(hit.skillId)}`)}
        >
          skills.sh <ArrowSquareOutIcon className="size-3.5" />
        </Button>
      </div>
      {!installed && canAdd && (
        <p className="mt-2 text-xs text-muted">Terminal opens on npx skills add, which asks which agents get it.</p>
      )}

      <h4 className="mt-6 mb-2 font-medium">Security report</h4>
      <Report audit={audit} />
    </div>
  );
}

const SUGGESTIONS = ['react', 'testing', 'design', 'git', 'docs', 'pdf', 'browser', 'database', 'security'];

type Verdict = 'clean' | 'review' | 'flagged' | 'unscanned';

const VERDICTS: Record<Verdict, { label: string; icon: typeof ShieldCheckIcon; tone: string }> = {
  clean: { label: 'Clean', icon: ShieldCheckIcon, tone: 'text-success' },
  review: { label: 'Review', icon: ShieldWarningIcon, tone: 'text-warning' },
  flagged: { label: 'Flagged', icon: ShieldSlashIcon, tone: 'text-danger' },
  unscanned: { label: 'Not scanned', icon: ShieldIcon, tone: 'text-muted' },
};

/** The worst of what the scanners said. */
function verdictOf(report: SkillAudit): Verdict {
  if (report.audits.length === 0) return 'unscanned';
  const levels = report.audits.map(levelOf);
  if (levels.includes('flagged')) return 'flagged';
  if (levels.includes('review')) return 'review';
  return 'clean';
}

function levelOf(audit: Audit): Verdict {
  const risk = audit.riskLevel?.toUpperCase();
  if (audit.status === 'fail' || risk === 'HIGH' || risk === 'CRITICAL') return 'flagged';
  if (audit.status === 'warn' || risk === 'MEDIUM') return 'review';
  return 'clean';
}

type AuditState = SkillAudit | 'loading' | Error;

function Verdict({ audit }: { audit: AuditState }) {
  if (audit === 'loading') return <span className="text-xs text-faint">Checking…</span>;
  if (audit instanceof Error) return <span className="text-xs text-faint">No report</span>;
  const { label, icon: Icon, tone } = VERDICTS[verdictOf(audit)];
  return (
    <span className={`flex shrink-0 items-center gap-1 text-xs ${tone}`}>
      <Icon className="size-3.5" /> {label}
    </span>
  );
}

function Report({ audit }: { audit: AuditState }) {
  if (audit === 'loading') return <SkeletonList rows={3} icon={false} label="Asking skills.sh" />;
  if (audit instanceof Error) return <p className="text-muted">{audit.message}</p>;
  if (audit.audits.length === 0) {
    return <p className="text-muted">skills.sh has not scanned this skill. Read its files before adding it.</p>;
  }
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-3">
        {audit.audits.map((a) => {
          const { icon: Icon, tone } = VERDICTS[levelOf(a)];
          return (
            <li key={a.slug} className="flex gap-2.5">
              <Icon className={`mt-0.5 size-4 shrink-0 ${tone}`} />
              <div className="flex min-w-0 flex-col gap-0.5">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <button
                    type="button"
                    onClick={() => void openUrl(`${audit.url}/security/${a.slug}`)}
                    className="flex items-center gap-1 font-medium hover:underline"
                  >
                    {a.provider} <ArrowSquareOutIcon className="size-3 text-faint" />
                  </button>
                  <span className={`text-xs ${tone}`}>{riskText(a)}</span>
                </p>
                {a.summary && <p className="text-muted">{a.summary}</p>}
                {a.categories.length > 0 && (
                  <p className="mt-1 flex flex-wrap gap-1">
                    {a.categories.map((c) => (
                      <Chip key={c}>{c.toLowerCase().replaceAll('_', ' ')}</Chip>
                    ))}
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <button
        type="button"
        onClick={() => void openUrl(audit.url)}
        className="flex items-center gap-1 self-start text-xs text-muted hover:text-foreground"
      >
        The skill on skills.sh <ArrowSquareOutIcon className="size-3.5" />
      </button>
    </div>
  );
}

function riskText(audit: Audit): string {
  const risk = audit.riskLevel?.toUpperCase();
  const status = { pass: 'Passed', warn: 'Warning', fail: 'Failed' }[audit.status] ?? audit.status;
  if (!risk || risk === 'NONE' || risk === 'SAFE') return status;
  return `${status} · ${risk.charAt(0)}${risk.slice(1).toLowerCase()} risk`;
}

function Chip({ children }: { children: ReactNode }) {
  return <span className="rounded border border-border px-1.5 py-px text-[11px] text-muted">{children}</span>;
}

function sourceUrl(skill: LockedSkill): string {
  const folder = skill.skillPath?.replace(/\/?SKILL\.md$/, '');
  return `https://github.com/${skill.source}${folder ? `/tree/HEAD/${folder}` : ''}`;
}

/** Reports are kept for the session: they change about weekly. */
const audits = new Map<string, Promise<SkillAudit>>();

function useAudit(source: string, skill: string): AuditState {
  const key = `${source}/${skill}`;
  const [state, setState] = useState<{ key: string; value: AuditState }>({ key, value: 'loading' });
  useEffect(() => {
    let live = true;
    let request = audits.get(key);
    if (!request) {
      request = backend.skillAudit(source, skill);
      audits.set(key, request);
      request.catch(() => audits.delete(key));
    }
    request
      .then((value) => live && setState({ key, value }))
      .catch((e: unknown) => live && setState({ key, value: new Error(errorMessage(e)) }));
    return () => {
      live = false;
    };
  }, [key, source, skill]);
  return state.key === key ? state.value : 'loading';
}
