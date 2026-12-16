import {
  ArrowElbowUpRightIcon,
  ArrowsSplitIcon,
  AtIcon,
  BellSlashIcon,
  CaretRightIcon,
  ChatCircleDotsIcon,
  CheckIcon,
  ClockIcon,
  CloudWarningIcon,
  GaugeIcon,
  InfoIcon,
  GitPullRequestIcon,
  ListChecksIcon,
  StopCircleIcon,
  WarningOctagonIcon,
  XCircleIcon,
} from '@getnothing/icons';
import type { Editor } from '@tiptap/react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';

import { useLimitHits } from '@/lib/activity';
import { type Bot, type InboxItem, type InboxKind, type Project, api } from '@/lib/api';
import { askBranch, deliveryNote, dropDraft } from '@/lib/asks';
import { closeReview, openReview, reviewMoves, reviewWorkspace } from '@/lib/design/reviewAsk';
import { openExternal } from '@/lib/externalLinks';
import type { IconComponent } from '@/lib/icons';
import {
  askIdOf,
  decisionOf,
  dismissAction,
  filterKey,
  filterKinds,
  GROUPING_KEY,
  type Grouping,
  KIND_LABELS,
  kindCounts,
  parseFilter,
  tiersOf,
  type SnoozeChoice,
  backLabel,
  groupItems,
  itemAfter,
  limitHitOf,
  nextStatus,
  reloadInbox,
  rowSummary,
  setInbox,
  snoozeUntil,
  stepTo,
  useInbox,
  useInboxLevels,
  whoName,
} from '@/lib/inbox';
import { cancelResume } from '@/lib/limitResume';
import { fallbacksOf, resumesLabel } from '@/lib/limits';
import { notify } from '@/lib/notify';
import { elapsedLabel } from '@/lib/taskAgents';
import { statusLabel } from '@/lib/tasks';
import type { ProjectActions } from '@/lib/useProjects';
import { useBots } from '@/lib/workforce';

import { AgentMark, type AgentState } from './AgentMark';
import { AskCard } from './AskCard';
import { AvaRig } from './ava/AvaRig';
import { fixCi } from './CiStatus';
import { continueItems, continueOn, resumeItems } from './LimitHandover';
import { MarkdownEditor } from './MarkdownEditor';
import { useOverlay } from './Overlay';
import { PLATE_ROWS } from './Plates';
import { ProjectLogo } from './ProjectLogo';
import type { ProjectTab } from './projectTabs';
import { Tabs } from './Tabs';
import { hasAgentIn, sendToAgentIn } from './TerminalPane';
import { Button, Input } from './ui';

const KIND_ICONS: Record<InboxKind, IconComponent> = {
  question: ChatCircleDotsIcon,
  blocker: WarningOctagonIcon,
  stopped: StopCircleIcon,
  review: GitPullRequestIcon,
  mention: AtIcon,
  ciFailed: XCircleIcon,
  ciInfra: CloudWarningIcon,
  delegation: ArrowsSplitIcon,
  limitHit: GaugeIcon,
  ask: ListChecksIcon,
};

/** The colour of a kind's icon: coral for what holds an agent up, amber for what stopped, quiet for the rest. */
const KIND_TONE: Record<InboxKind, string> = {
  question: 'text-danger',
  blocker: 'text-danger',
  stopped: 'text-warning',
  review: 'text-muted',
  mention: 'text-muted',
  ciFailed: 'text-danger',
  ciInfra: 'text-muted',
  delegation: 'text-warning',
  limitHit: 'text-warning',
  ask: 'text-danger',
};

/** The state a mark shows for each kind. */
const MARK_STATE: Record<InboxKind, AgentState> = {
  question: 'waiting',
  blocker: 'waiting',
  stopped: 'stopped',
  review: 'done',
  mention: 'idle',
  ciFailed: 'stopped',
  ciInfra: 'idle',
  delegation: 'waiting',
  limitHit: 'stopped',
  ask: 'waiting',
};

type Props = {
  projects: Project[];
  actions: ProjectActions;
  onOpen: (projectId: string, tab: ProjectTab) => void;
  /**
   * A project's own Inbox: `projects` is that project alone, so only its items show, grouped by kind. Answering or
   * snoozing here does it in Home's Inbox too: it is the same store.
   */
  scoped?: boolean;
};

/**
 * Where the composer of Redirect sends: the agent's terminal, its member's messages, a comment on its task, or, for an
 * ask, the ask itself (skipped with the re-brief as its note: where the agent waits for an answer, it reads that).
 */
type Target = 'session' | 'member' | 'comment' | 'ask';

/** Where the FYI tier's fold is remembered. */
const FYI_OPEN_KEY = 'ava.inbox.fyiOpen';

/**
 * Home › Inbox: everything that waits on the user across the projects, newest first, grouped by project or by kind;
 * a project's Inbox view is the same, for that project alone (`scoped`). Two tiers: what needs the user on top, what is
 * only for their information (FYI, per kind in Settings) folded below; chips filter both by kind, remembered per view.
 * Three actions per item, after T3 Code's software factory: Decide does the natural thing, Defer snoozes it, Redirect
 * re-briefs the agent. j/k move, d/f/r act, Enter opens.
 */
export function InboxView({ projects, actions, onOpen, scoped = false }: Props) {
  const { items: all, snoozed: allSnoozed, loaded } = useInbox(projects);
  const { levels } = useInboxLevels();
  const snoozed = allSnoozed.filter((i) => levels[i.kind] !== 'hidden');
  const limits = useLimitHits();
  const { bots } = useBots();
  const { openMenuAt } = useOverlay();
  const [chosenGrouping, setGrouping] = useState<Grouping>(() =>
    localStorage.getItem(GROUPING_KEY) === 'kind' ? 'kind' : 'project',
  );
  // One project has one group by project: its own Inbox groups by kind.
  const grouping: Grouping = scoped ? 'kind' : chosenGrouping;
  const [selected, setSelected] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState<InboxItem | null>(null);
  const [picking, setPicking] = useState<InboxItem | null>(null);
  const [showSnoozed, setShowSnoozed] = useState(false);
  // The kinds the chips keep, per view: Home's, or this project's.
  const viewKey = filterKey(scoped ? (projects[0]?.id ?? null) : null);
  // The FYI fold as left, open when the remembered filter keeps an FYI kind (else its items would not show).
  const [fyiOpen, setFyiOpen] = useState(
    () =>
      localStorage.getItem(FYI_OPEN_KEY) === '1' ||
      parseFilter(localStorage.getItem(viewKey)).some((k) => levels[k] === 'quiet'),
  );
  const [filters, setFilters] = useState<Record<string, InboxKind[]>>({});
  const filter = useMemo(() => filters[viewKey] ?? parseFilter(localStorage.getItem(viewKey)), [filters, viewKey]);
  const list = useRef<HTMLDivElement>(null);

  // Hidden kinds never show; the chips count what is left, then keep their kinds.
  const visible = useMemo(() => all.filter((i) => levels[i.kind] !== 'hidden'), [all, levels]);
  const chips = useMemo(() => kindCounts(visible), [visible]);
  const kept = useMemo(() => filter.filter((k) => chips.some((c) => c.kind === k)), [filter, chips]);
  const { needs: items, fyi } = useMemo(() => tiersOf(filterKinds(visible, kept), levels), [visible, kept, levels]);
  const needsCount = useMemo(() => tiersOf(visible, levels).needs.length, [visible, levels]);

  const groups = useMemo(() => groupItems(items, grouping, projects), [items, grouping, projects]);
  const flat = useMemo(() => [...groups.flatMap((g) => g.items), ...(fyiOpen ? fyi : [])], [groups, fyi, fyiOpen]);
  const at = flat.findIndex((i) => i.id === selected);
  const current = at === -1 ? null : flat[at];
  const projectOf = (item: InboxItem) => projects.find((p) => p.id === item.projectId);
  const botOf = (item: InboxItem): Bot | null => {
    const id = item.who?.botId;
    if (!id) return null;
    return [...(projectOf(item)?.team?.bots ?? []), ...(bots ?? [])].find((b) => b.id === id) ?? null;
  };

  const group = (next: Grouping) => {
    localStorage.setItem(GROUPING_KEY, next);
    setGrouping(next);
  };

  /** A chip pressed: its kind joins the filter or leaves it; All clears it. */
  const choose = (kind: InboxKind | null) => {
    let next: InboxKind[] = [];
    if (kind !== null) next = kept.includes(kind) ? kept.filter((k) => k !== kind) : [...kept, kind];
    if (next.length) localStorage.setItem(viewKey, JSON.stringify(next));
    else localStorage.removeItem(viewKey);
    setFilters((all) => ({ ...all, [viewKey]: next }));
    // A chip of an FYI kind pressed: its items show, the fold opened for them.
    if (kind !== null && next.includes(kind) && levels[kind] === 'quiet') setFyiOpen(true);
  };

  const foldFyi = () => {
    localStorage.setItem(FYI_OPEN_KEY, fyiOpen ? '0' : '1');
    setFyiOpen(!fyiOpen);
  };

  async function dismiss(item: InboxItem) {
    // A chat's question is the UI's own: it leaves when the agent is answered. An agent waits on an ask: it is skipped.
    const action = dismissAction(item);
    if (action === 'none') return;
    try {
      if (action === 'skip') {
        // Skipped from the row: the draft written in its card or bar is dropped with it.
        const askId = askIdOf(item);
        setInbox(await api.askSkip(askId, null));
        dropDraft(askId);
      } else setInbox(await api.inboxDismiss(item.id));
    } catch (e) {
      notify.error('Couldn’t update the inbox', e);
    }
  }

  /**
   * An ask's card was sent or skipped: its row leaves, the next one is selected and takes the focus (its card's first
   * option when it opens one, else its Decide), so the keyboard goes on from there.
   */
  function afterAnswer(item: InboxItem) {
    const next = itemAfter(flat, item.id);
    setSelected(next);
    if (!next) return;
    // Two frames: the list without the row sent, then the next row's card.
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const row = list.current?.querySelector(`[data-item="${CSS.escape(next)}"]`);
        const target =
          row?.querySelector<HTMLElement>('[data-ask-option]') ?? row?.querySelector<HTMLElement>('[data-decide]');
        target?.focus();
      }),
    );
  }

  /** Decide on a questionnaire: its row opens into its card, the caret on its first option. */
  function answer(item: InboxItem) {
    setSelected(item.id);
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(item.id)}"] [data-ask-option]`)?.focus(),
    );
  }

  async function snooze(item: InboxItem, until: number) {
    try {
      setInbox(await api.inboxSnooze(item.id, until));
      notify.success('Snoozed', `Back ${backLabel(until)}.`);
    } catch (e) {
      notify.error('Couldn’t snooze it', e);
    }
  }

  async function wake(item: InboxItem) {
    try {
      setInbox(await api.inboxWake(item.id));
    } catch (e) {
      notify.error('Couldn’t bring it back', e);
    }
  }

  /** The agent's session in the Code tab, or the project's tasks when it has no folder. */
  async function openSession(item: InboxItem) {
    const project = projectOf(item);
    if (!project) return;
    if (!item.folder) {
      onOpen(project.id, 'tasks');
      return;
    }
    const workspace = item.folder === project.path ? null : item.folder;
    if ((project.workspace ?? null) !== workspace) await actions.setWorkspace(project.id, workspace);
    onOpen(project.id, 'code');
  }

  /** Enter: what the item is about. A pull request opens in the browser, an agent's session in the Code tab. */
  function open(item: InboxItem) {
    if (item.url && (item.kind === 'review' || item.kind === 'ciFailed' || item.kind === 'ciInfra'))
      openExternal(item.url);
    else if (item.folder) void openSession(item);
    else onOpen(item.projectId, 'tasks');
  }

  async function decide(item: InboxItem) {
    const project = projectOf(item);
    if (!project) return;
    switch (item.kind) {
      case 'question':
        // It stays until the agent moves on: answering is what takes it out.
        await openSession(item);
        return;
      case 'stopped':
        await openSession(item);
        await dismiss(item);
        return;
      case 'review': {
        const task = project.tasks.find((t) => t.id === item.taskId);
        const next = task ? nextStatus(project, task.status, Boolean(task.pullRequest)) : null;
        if (task && next) {
          const moved = await actions.moveTask(project.id, task.id, next, null);
          if (!moved) return;
          const label = statusLabel(project, next);
          notify.success(`${item.taskKey ?? task.title} moved to ${label}`);
        }
        await dismiss(item);
        void reloadInbox();
        return;
      }
      case 'blocker': {
        const member = item.who?.memberId;
        if (member) {
          try {
            await api.sendMessage(project.id, `member:${member}`, 'Unblocked: you can go on.', item.taskId);
          } catch (e) {
            notify.error('Couldn’t tell the bot', e);
            return;
          }
        }
        await dismiss(item);
        return;
      }
      case 'mention':
        await dismiss(item);
        return;
      case 'ciFailed':
        // A new failure, on the agent's next commit, is a new item.
        if (item.url && (await fixCi(item.url))) await dismiss(item);
        return;
      case 'ciInfra':
        // Billing, runners: the user's to settle, never an agent's fix. The same outage stays away once seen.
        await dismiss(item);
        return;
      case 'delegation':
        if (!item.delegationId) return;
        try {
          await api.approveDelegation(item.delegationId);
        } catch (e) {
          notify.error('Couldn’t let the delegation go on', e);
          return;
        }
        void reloadInbox();
        break;
      case 'limitHit':
        await continueMenu(item);
        return;
      case 'ask':
        // A questionnaire is answered in place; a review is answered in the Design view.
        if (item.ask?.body.kind === 'questionnaire') answer(item);
        else await openReviewOf(item);
    }
  }

  /** A review ask: the Design view of its folder (the agent's session, or the project's), on its sections. */
  async function openReviewOf(item: InboxItem) {
    const project = projectOf(item);
    const ask = item.ask;
    if (!project || ask?.body.kind !== 'review') return;
    let sessions: { path: string; missing: boolean }[] = [];
    try {
      sessions = (await api.projectSessions(project.id)).sessions;
    } catch {
      // Not a repository: only the project's own folder can be reviewed.
    }
    const place = reviewWorkspace(ask.folder, project, sessions);
    if (place === 'gone') {
      const branch = askBranch(ask);
      notify.error(
        branch ? `The session ${branch} is gone` : 'The session is gone',
        'Skip this review, or ask the agent for a new one.',
      );
      return;
    }
    // Its session, else the repository it was asked in (the focus may have moved since): the Design view shows it.
    const moves = reviewMoves(project, place);
    if (moves.repoFocus !== undefined && !(await actions.setRepoFocus(project.id, moves.repoFocus))) return;
    if (moves.workspace !== undefined && !(await actions.setWorkspace(project.id, moves.workspace))) return;
    onOpen(project.id, 'design');
    openReview({
      askId: ask.id,
      projectId: project.id,
      root: ask.folder,
      page: ask.body.page,
      sections: ask.body.sections,
    });
  }

  /** The accounts and agents to go on with, in a menu under the item's Continue. */
  async function continueMenu(item: InboxItem) {
    const hit = limitHitOf(item);
    if (!hit) return;
    const button = list.current?.querySelector(`[data-item="${CSS.escape(item.id)}"] [data-decide]`);
    const box = button?.getBoundingClientRect();
    const fallbacks = await fallbacksOf(hit).catch(() => []);
    openMenuAt(box?.left ?? window.innerWidth / 2, (box?.bottom ?? window.innerHeight / 3) + 4, [
      ...resumeItems(limits.get(hit.folder) ?? hit),
      ...continueItems(
        fallbacks,
        (to) =>
          void continueOn(hit, to, item.projectId, item.taskId, () => openSession(item)).then(() => dismiss(item)),
      ),
    ]);
  }

  function deferMenu(item: InboxItem, x: number, y: number) {
    const choice = (label: string, id: SnoozeChoice) => ({
      label,
      hint: backLabel(snoozeUntil(id)),
      onSelect: () => void snooze(item, snoozeUntil(id)),
    });
    openMenuAt(x, y, [
      choice('Later today', 'laterToday'),
      choice('Tomorrow', 'tomorrow'),
      choice('Next week', 'nextWeek'),
      'separator',
      { label: 'Pick a time…', onSelect: () => setPicking(item) },
    ]);
  }

  /** Opens the Defer menu under the row's button: from a click, or from `f`. */
  function deferFrom(item: InboxItem, element: Element | null) {
    const box = element?.getBoundingClientRect();
    if (box) deferMenu(item, box.left, box.bottom + 4);
  }

  // The keys: j/k or the arrows move, d/f/r act on the selected item, Enter opens it. Not while typing or in a dialog.
  const latest = useRef({ flat, at, current, decide, deferFrom, open });
  latest.current = { flat, at, current, decide, deferFrom, open };
  const busy = redirecting !== null || picking !== null;
  useEffect(() => {
    if (busy) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], .xterm, [role="dialog"], [role="menu"]'))
        return;
      // In an ask's card, Enter presses the focused option or button.
      if (event.key === 'Enter' && target?.closest('[data-ask-card]')) return;
      const { flat: rows, at: index, current: item } = latest.current;
      const move = (step: number) => {
        const next = rows[stepTo(index, step, rows.length)];
        if (next) {
          setSelected(next.id);
          list.current?.querySelector(`[data-item="${CSS.escape(next.id)}"]`)?.scrollIntoView({ block: 'nearest' });
        }
      };
      const keys: Record<string, () => void> = {
        j: () => move(1),
        ArrowDown: () => move(1),
        k: () => move(-1),
        ArrowUp: () => move(-1),
      };
      if (item) {
        keys.d = () => void latest.current.decide(item);
        keys.f = () =>
          latest.current.deferFrom(
            item,
            list.current?.querySelector(`[data-item="${CSS.escape(item.id)}"] [data-defer]`) ?? null,
          );
        if (redirectable(item)) keys.r = () => setRedirecting(item);
        keys.Enter = () => latest.current.open(item);
      }
      const run = keys[event.key];
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy]);

  // The selection follows the list: the first item once it loads, the next one when the selected item leaves.
  const lastAt = useRef(0);
  if (at !== -1) lastAt.current = at;
  useEffect(() => {
    if (selected !== null && flat.some((i) => i.id === selected)) return;
    const next = flat[Math.min(lastAt.current, flat.length - 1)];
    setSelected(next?.id ?? null);
  }, [flat, selected]);

  return (
    <div className="min-h-0 flex-1 animate-enter overflow-y-auto">
      <div ref={list} className="mx-auto flex max-w-4xl flex-col gap-6 px-10 py-10">
        <header className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h1 className="text-title font-semibold">
              Needs you {needsCount > 0 && <span className="num font-normal text-faint">{needsCount}</span>}
            </h1>
            <p className="text-muted">
              {scoped
                ? `Agents asking, work to review, blockers and mentions, in ${projects[0]?.name ?? 'this project'}; failing checks and stops below. Newest first.`
                : 'Agents asking, work to review, blockers and mentions, across your projects; failing checks and stops below. Newest first.'}
            </p>
          </div>
          {!scoped && (
            <Tabs
              label="Group by"
              value={grouping}
              onChange={group}
              options={[
                { id: 'project', label: 'Project' },
                { id: 'kind', label: 'Kind' },
              ]}
            />
          )}
        </header>

        {chips.length > 1 && (
          <div role="group" aria-label="Filter by kind" className="-mt-2 flex flex-wrap items-center gap-1.5">
            <KindChip on={kept.length === 0} count={visible.length} onClick={() => choose(null)}>
              All
            </KindChip>
            {chips.map(({ kind, count }) => {
              const Icon = KIND_ICONS[kind];
              return (
                <KindChip key={kind} on={kept.includes(kind)} count={count} onClick={() => choose(kind)}>
                  <Icon className={`size-3.5 ${KIND_TONE[kind]}`} aria-hidden />
                  {KIND_LABELS[kind]}
                </KindChip>
              );
            })}
          </div>
        )}

        {loaded && items.length === 0 && !(kept.length > 0 && fyi.length > 0) && (
          <div className="flex flex-col items-center gap-3 py-12 text-center text-muted">
            <AvaRig size={64} />
            <p className="font-medium text-foreground">Nothing needs you</p>
            <p className="max-w-sm">
              {kept.length > 0
                ? 'Nothing of these kinds waits on you. All shows the rest.'
                : 'When an agent asks something, is blocked or has work to review, it shows here.'}
            </p>
          </div>
        )}

        {groups.map((g) => {
          const project = grouping === 'project' ? projects.find((p) => p.id === g.key) : undefined;
          const Icon = g.kind ? KIND_ICONS[g.kind] : null;
          return (
            <section key={g.key} aria-label={g.label} className="flex flex-col gap-2.5">
              <h2 className="ml-0.5 flex items-center gap-2 text-[13px] font-semibold">
                {project && <ProjectLogo project={project} className="size-4 text-[9px]" />}
                {Icon && <Icon className={`size-4 ${KIND_TONE[g.kind ?? 'review']}`} />}
                {g.label}
                <span className="num text-xs font-normal text-faint">{g.items.length}</span>
              </h2>
              <ul className={PLATE_ROWS}>
                {g.items.map((item) => (
                  <Row
                    key={item.id}
                    item={item}
                    project={projectOf(item)}
                    bot={botOf(item)}
                    showProject={grouping === 'kind' && !scoped}
                    selected={item.id === selected}
                    resumesAt={item.kind === 'limitHit' ? (limits.get(item.folder ?? '')?.resumesAt ?? null) : null}
                    onSelect={() => setSelected(item.id)}
                    onOpen={() => open(item)}
                    onDecide={() => void decide(item)}
                    onDefer={(el) => deferFrom(item, el)}
                    onRedirect={redirectable(item) ? () => setRedirecting(item) : null}
                  >
                    {item.id === selected && item.ask?.body.kind === 'questionnaire' && (
                      <AskCard key={item.ask.id} ask={item.ask} who={whoName(item)} onDone={() => afterAnswer(item)} />
                    )}
                  </Row>
                ))}
              </ul>
            </section>
          );
        })}

        {fyi.length > 0 && (
          <section aria-label="For your information" className="flex flex-col gap-2.5">
            <button
              type="button"
              aria-expanded={fyiOpen}
              onClick={foldFyi}
              title="Failing checks, CI that could not run, agents stopped or out of their limit: not counted unless you choose to, in Settings › Sessions › Inbox"
              className="ml-0.5 flex items-center gap-2 self-start text-[13px] font-semibold text-muted hover:text-foreground"
            >
              <CaretRightIcon className={`size-3.5 transition-transform ${fyiOpen ? 'rotate-90' : ''}`} />
              <InfoIcon className="size-4" />
              FYI <span className="num text-xs font-normal text-faint">{fyi.length}</span>
            </button>
            {fyiOpen && (
              <ul className={PLATE_ROWS}>
                {fyi.map((item) => (
                  <Row
                    key={item.id}
                    item={item}
                    project={projectOf(item)}
                    bot={botOf(item)}
                    showProject={!scoped}
                    selected={item.id === selected}
                    resumesAt={item.kind === 'limitHit' ? (limits.get(item.folder ?? '')?.resumesAt ?? null) : null}
                    onSelect={() => setSelected(item.id)}
                    onOpen={() => open(item)}
                    onDecide={() => void decide(item)}
                    onDefer={(el) => deferFrom(item, el)}
                    onRedirect={redirectable(item) ? () => setRedirecting(item) : null}
                  />
                ))}
              </ul>
            )}
          </section>
        )}

        {flat.length > 0 && (
          <p className="text-center text-xs text-faint">
            <Kbd>j</Kbd> <Kbd>k</Kbd> to move · <Kbd>d</Kbd> decide · <Kbd>f</Kbd> defer · <Kbd>r</Kbd> redirect ·{' '}
            <Kbd>↵</Kbd> open
          </p>
        )}

        {snoozed.length > 0 && (
          <section className="flex flex-col gap-2.5">
            <button
              type="button"
              aria-expanded={showSnoozed}
              onClick={() => setShowSnoozed((s) => !s)}
              className="ml-0.5 flex items-center gap-2 self-start text-[13px] font-semibold text-muted hover:text-foreground"
            >
              <CaretRightIcon className={`size-3.5 transition-transform ${showSnoozed ? 'rotate-90' : ''}`} />
              <BellSlashIcon className="size-4" />
              Snoozed <span className="num text-xs font-normal text-faint">{snoozed.length}</span>
            </button>
            {showSnoozed && (
              <ul className={PLATE_ROWS}>
                {snoozed.map((item) => (
                  <li key={item.id} className="flex min-h-11 items-center gap-3 px-3.5 py-2">
                    <Lead item={item} bot={botOf(item)} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <Title item={item} />
                      <span className="truncate text-xs text-muted">
                        {scoped ? 'Back' : `${projectOf(item)?.name ?? ''} · back`}{' '}
                        {item.snoozedUntil ? backLabel(item.snoozedUntil) : 'soon'}
                      </span>
                    </span>
                    <Button className="h-6 px-2 text-xs" onClick={() => void wake(item)}>
                      Bring back
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
      {redirecting && (
        <RedirectDialog
          item={redirecting}
          project={projectOf(redirecting)}
          actions={actions}
          onClose={() => setRedirecting(null)}
          onSent={() => {
            const item = redirecting;
            setRedirecting(null);
            // An ask was skipped with the re-brief already; the rest leave the inbox.
            if (dismissAction(item) !== 'skip') void dismiss(item);
          }}
        />
      )}
      {picking && (
        <PickTimeDialog
          onClose={() => setPicking(null)}
          onPick={(until) => {
            const item = picking;
            setPicking(null);
            void snooze(item, until);
          }}
        />
      )}
    </div>
  );
}

/** Redirect's tooltip: what it does for the item, or why it cannot. */
function redirectTitle(item: InboxItem, possible: boolean): string {
  if (!possible) return 'Not the code’s fault: nothing for an agent to fix';
  if (item.kind === 'ask') return 'Skip the ask with a note the agent goes on with (R)';
  return 'Re-brief the agent: a message to its session or a comment on its task (R)';
}

/** Whether an item may be re-briefed: CI that could not run is the user's to settle (billing, runners). */
const redirectable = (item: InboxItem) => item.kind !== 'ciInfra';

/** A kind in the filter: its name and how many wait. */
function KindChip({
  on,
  count,
  onClick,
  children,
}: {
  on: boolean;
  count: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={`inline-flex h-6 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium transition-colors duration-[120ms] ${
        on
          ? 'bg-selected text-foreground shadow-[inset_0_0_0_1px_var(--color-border-strong)]'
          : 'bg-hover text-muted hover:text-foreground'
      }`}
    >
      {children}
      <span className="num font-normal text-faint">{count}</span>
    </button>
  );
}

function Kbd({ children }: { children: string }) {
  return (
    <kbd className="rounded-chip bg-hover px-1 py-px font-sans text-[11px] text-muted shadow-[inset_0_0_0_1px_var(--color-border)]">
      {children}
    </kbd>
  );
}

/** The agent's mark (its bot's face, or its provider's logo); a person or the lead gets the kind's icon. */
function Lead({ item, bot }: { item: InboxItem; bot: Bot | null }) {
  const runtime = item.who?.runtime ?? null;
  if (bot || runtime)
    return <AgentMark kind={runtime} bot={bot} state={MARK_STATE[item.kind]} size={28} className="shrink-0" />;
  const Icon = KIND_ICONS[item.kind];
  return (
    <span
      title={item.who?.name}
      className="grid size-7 shrink-0 place-items-center bg-hover squircle text-[12px] font-semibold text-muted"
    >
      {item.who?.name ? item.who.name.charAt(0).toUpperCase() : <Icon className="size-4" />}
    </span>
  );
}

/** The task it is about (key and title), or, without one, who it comes from. */
function Title({ item }: { item: InboxItem }) {
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      {item.taskKey && <span className="shrink-0 font-mono text-[11.5px] text-faint">{item.taskKey}</span>}
      <span className="truncate font-medium">{item.taskTitle ?? item.who?.name ?? KIND_LABELS[item.kind]}</span>
    </span>
  );
}

function Row({
  item,
  project,
  bot,
  showProject,
  selected,
  resumesAt,
  onSelect,
  onOpen,
  onDecide,
  onDefer,
  onRedirect,
  children,
}: {
  item: InboxItem;
  project: Project | undefined;
  bot: Bot | null;
  showProject: boolean;
  selected: boolean;
  /** For a usage limit: when the agent goes on by itself. */
  resumesAt: number | null;
  onSelect: () => void;
  onOpen: () => void;
  onDecide: () => void;
  onDefer: (element: Element) => void;
  /** `null` when nothing may be re-briefed: CI that could not run is no agent's to fix. */
  onRedirect: (() => void) | null;
  /** What opens under the row: an ask's card. Its Send is then the view's primary action, not Decide. */
  children?: ReactNode;
}) {
  const Icon = KIND_ICONS[item.kind];
  const decision = decisionOf(item);
  const chat = item.id.startsWith('chat:');
  const actions = selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100';
  return (
    <li
      data-item={item.id}
      aria-current={selected ? 'true' : undefined}
      onClick={onSelect}
      onDoubleClick={onOpen}
      className="group flex cursor-default flex-col"
    >
      <div
        className={`flex min-h-[52px] items-center gap-3 px-3.5 py-2 transition-colors duration-[120ms] ${
          selected ? 'bg-active' : 'hover:bg-hover'
        }`}
      >
        <Lead item={item} bot={bot} />
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          <Title item={item} />
          <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
            <Icon title={KIND_LABELS[item.kind]} className={`size-3.5 shrink-0 ${KIND_TONE[item.kind]}`} />
            {item.who && item.taskTitle && <span className="shrink-0 text-foreground">{item.who.name}</span>}
            {resumesAt !== null && (
              <span className="shrink-0 text-foreground">
                {resumesLabel(resumesAt)}
                <button
                  type="button"
                  className="ml-1.5 text-muted underline underline-offset-2 hover:text-foreground"
                  title="Don’t resume when the limit resets"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (item.folder) cancelResume(item.folder);
                  }}
                >
                  Cancel
                </button>
              </span>
            )}
            {item.who?.managers && item.who.managers.length > 0 && (
              <span
                className="max-w-[40%] shrink-0 truncate text-faint"
                title={`On the team’s chart, ${item.who.name} reports to ${item.who.managers.join(', then ')}`}
              >
                ↑ {item.who.managers.join(' › ')}
              </span>
            )}
            <span className="truncate">{rowSummary(item)}</span>
          </span>
        </span>
        {showProject && project && (
          <span className="flex w-[8.5rem] shrink-0 items-center gap-1.5 text-xs text-muted">
            <ProjectLogo project={project} className="size-3.5 text-[8px]" />
            <span className="truncate">{project.name}</span>
          </span>
        )}
        <span className="num w-8 shrink-0 text-right text-xs text-faint" title={new Date(item.at).toLocaleString()}>
          {elapsedLabel(item.at)}
        </span>
        <span className={`flex shrink-0 items-center gap-1 transition-opacity duration-[120ms] ${actions}`}>
          <Button
            data-decide
            variant={selected && !children ? 'primary' : undefined}
            className="h-6 w-[6.75rem] justify-center px-2 text-xs whitespace-nowrap"
            title={`${decision.detail} (D)`}
            onClick={(e) => {
              e.stopPropagation();
              onDecide();
            }}
          >
            <CheckIcon /> {decision.label}
          </Button>
          <Button
            data-defer
            className="h-6 px-2 text-xs"
            disabled={chat}
            title={chat ? 'A chat’s question waits for its answer' : 'Snooze: it comes back later (F)'}
            onClick={(e) => {
              e.stopPropagation();
              onDefer(e.currentTarget);
            }}
          >
            <ClockIcon /> Defer
          </Button>
          <Button
            className="h-6 px-2 text-xs"
            disabled={!onRedirect}
            title={redirectTitle(item, Boolean(onRedirect))}
            onClick={(e) => {
              e.stopPropagation();
              onRedirect?.();
            }}
          >
            <ArrowElbowUpRightIcon /> Redirect
          </Button>
        </span>
      </div>
      {children}
    </li>
  );
}

/** Escape closes a dialog, wherever the focus is inside it (the editor keeps its keys). */
function useEscape(onClose: () => void) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') latest.current();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);
}

/** Redirect: a few lines to put a drifting agent back on track, sent where it reads them. */
function RedirectDialog({
  item,
  project,
  actions,
  onClose,
  onSent,
}: {
  item: InboxItem;
  project: Project | undefined;
  actions: ProjectActions;
  onClose: () => void;
  onSent: () => void;
}) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const editor = useRef<Editor | null>(null);
  useEscape(onClose);
  // The composer takes the keys at once: r, then type.
  useEffect(() => {
    const timer = window.setTimeout(() => editor.current?.commands.focus('end'), 60);
    return () => window.clearTimeout(timer);
  }, []);
  const who = item.who?.name ?? 'the agent';
  // An agent that waits on its ask reads the answer, not a message or a comment: an ask's re-brief is its answer.
  const asked = item.kind === 'ask';
  const targets: { id: Target; label: string }[] = asked
    ? [{ id: 'ask', label: 'The answer to its ask' }]
    : [
        ...(item.folder && hasAgentIn(item.folder) ? [{ id: 'session' as const, label: 'Its session' }] : []),
        ...(item.who?.memberId ? [{ id: 'member' as const, label: `A message to ${who}` }] : []),
        ...(item.taskId ? [{ id: 'comment' as const, label: `A comment on ${item.taskKey ?? 'the task'}` }] : []),
      ];
  const [target, setTarget] = useState<Target | null>(targets[0]?.id ?? null);
  const hint: Record<Target, string> = {
    session: `Typed at ${who}’s prompt in its terminal, then sent.`,
    member: `${who} reads it through the boards’ messages (get_messages).`,
    comment: 'Agents read the task’s comments through the boards MCP server.',
    ask: `The ask is skipped with this as its note: ${who} reads it where it waits for the answer, and goes on with it.`,
  };

  async function send() {
    const body = text.trim();
    if (!body || !target || !project) return;
    setSending(true);
    try {
      if (target === 'ask') {
        const askId = askIdOf(item);
        setInbox(await api.askSkip(askId, body));
        dropDraft(askId);
        closeReview(askId);
        notify.success(`Sent to ${who}`, item.ask ? deliveryNote(item.ask, who) : undefined);
        onSent();
        return;
      }
      if (target === 'session') {
        if (!item.folder || !sendToAgentIn(item.folder, body)) throw new Error(`${who} has no terminal open anymore.`);
      } else if (target === 'member' && item.who?.memberId) {
        await api.sendMessage(project.id, `member:${item.who.memberId}`, body, item.taskId);
      } else if (target === 'comment' && item.taskId) {
        if (!(await actions.addTaskComment(project.id, item.taskId, body))) return;
      }
      notify.success(`Sent to ${target === 'comment' ? (item.taskKey ?? 'the task') : who}`);
      onSent();
    } catch (e) {
      notify.error('Couldn’t send it', e);
    } finally {
      setSending(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="inbox-redirect-title"
        className="glass relative flex w-full max-w-lg animate-sheet flex-col gap-3 rounded-sheet p-5 glass-strong"
      >
        <h2 id="inbox-redirect-title" className="text-[15px] font-semibold">
          Redirect {who}
        </h2>
        <p className="-mt-1 truncate text-xs text-muted">
          {[project?.name, item.taskKey, item.taskTitle].filter(Boolean).join(' · ')}
        </p>
        {targets.length === 0 ? (
          <p className="text-muted">
            Nowhere to send it: the agent has no terminal open in AVA, is no team member and works on no task.
          </p>
        ) : (
          <>
            {targets.length > 1 && target && (
              <Tabs label="Send as" value={target} onChange={setTarget} options={targets} className="self-start" />
            )}
            <div className="max-h-64 min-h-24 overflow-y-auto rounded-control bg-well px-3 py-2 shadow-[inset_0_0_0_1px_var(--color-border)]">
              <MarkdownEditor
                label="What the agent should do instead"
                placeholder="Stop here: keep the refund in the order’s currency, and add a test for it."
                value=""
                onChange={setText}
                onSubmit={() => void send()}
                editorRef={editor}
              />
            </div>
            {target && <p className="text-xs text-faint">{hint[target]} ⌘↵ sends.</p>}
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={!text.trim() || !target || sending} onClick={() => void send()}>
            <ArrowElbowUpRightIcon /> Send
          </Button>
        </div>
      </div>
    </div>
  );
}

/** `YYYY-MM-DDTHH:mm` in local time, as a datetime-local field takes it. */
function localInput(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function PickTimeDialog({ onClose, onPick }: { onClose: () => void; onPick: (until: number) => void }) {
  const [value, setValue] = useState(() => localInput(snoozeUntil('tomorrow')));
  useEscape(onClose);
  const until = new Date(value).getTime();
  const valid = Number.isFinite(until) && until > Date.now();
  return (
    <div
      className="fixed inset-0 z-[60] grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="inbox-pick-title"
        className="glass relative flex w-full max-w-sm animate-sheet flex-col gap-3 rounded-sheet p-5 glass-strong"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onPick(until);
        }}
      >
        <h2 id="inbox-pick-title" className="text-[15px] font-semibold">
          Snooze until
        </h2>
        <Input
          type="datetime-local"
          aria-label="When it comes back"
          value={value}
          min={localInput(Date.now())}
          onChange={(e) => setValue(e.target.value)}
          autoFocus
        />
        <p className="text-xs text-faint">{valid ? `Back ${backLabel(until)}.` : 'Pick a time to come.'}</p>
        <div className="flex justify-end gap-2">
          <Button type="button" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!valid}>
            <ClockIcon /> Snooze
          </Button>
        </div>
      </form>
    </div>
  );
}
