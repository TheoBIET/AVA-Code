import type { AutomationTrigger, BoardAction, Project, TaskStatus } from './api';
import { columnsOf, firstOf } from './tasks';

/**
 * Workflow rules to start from: the forge moves a task along the project's own columns, without an agent (merged →
 * Waiting for tag, tagged → Waiting for release, deployed to staging → Testing in staging, released → Done). A rule is
 * offered only when the board has the column it moves to, found by its name (case, spaces and dashes aside).
 */
export type RuleTemplate = {
  id: string;
  name: string;
  summary: string;
  trigger: AutomationTrigger;
  boardActions: BoardAction[];
};

type Rule = {
  id: string;
  /** What happens, for the name: "Merged". */
  event: string;
  summary: string;
  trigger: AutomationTrigger;
  /** The names its column goes by, or the board's done column. */
  column: string[] | 'done';
};

const RULES: Rule[] = [
  {
    id: 'merged-waiting-for-tag',
    event: 'Merged',
    summary: 'When a task’s pull request or merge request is merged, it waits for a tag.',
    trigger: { kind: 'pullMerged' },
    column: ['Waiting for tag', 'Awaiting tag', 'To tag', 'Ready to tag', 'Ready for tag'],
  },
  {
    id: 'tagged-waiting-for-release',
    event: 'Tagged',
    summary: 'When a tag made after the merge holds it, the task waits for its release.',
    trigger: { kind: 'tagged' },
    column: ['Waiting for release', 'Awaiting release', 'To release', 'Ready to release', 'Ready for release'],
  },
  {
    id: 'staging-testing',
    event: 'Deployed to staging',
    summary: 'When a deployment to staging that holds the merge succeeds, the task is tested there.',
    trigger: { kind: 'deployed', environment: 'staging', outcome: 'succeeded' },
    column: ['Testing in staging', 'Testing on staging', 'In staging', 'On staging', 'Staging', 'QA staging'],
  },
  {
    id: 'released-done',
    event: 'Released',
    summary: 'When a release published after the merge holds it, the task is done.',
    trigger: { kind: 'released' },
    column: 'done',
  },
];

/** A name without case, spaces, dashes or punctuation (workflow.rs `squash`). */
const squash = (word: string) => word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/** The column a rule moves to on this board, if it has one. */
function columnFor(project: Pick<Project, 'workflow'> | null, rule: Rule): { id: TaskStatus; name: string } | null {
  const columns = columnsOf(project);
  if (rule.column === 'done') {
    const id = firstOf(project, 'done');
    return columns.find((c) => c.id === id) ?? null;
  }
  const names = new Set(rule.column.map(squash));
  return columns.find((c) => names.has(squash(c.name))) ?? null;
}

/** The rules this project's board can take, each moving to its own column. */
export function ruleTemplates(project: Pick<Project, 'workflow'> | null): RuleTemplate[] {
  return RULES.flatMap((rule) => {
    const column = columnFor(project, rule);
    if (!column) return [];
    return [
      {
        id: rule.id,
        name: `${rule.event} → ${column.name}`,
        summary: rule.summary,
        trigger: rule.trigger,
        boardActions: [{ kind: 'move', status: column.id }],
      },
    ];
  });
}
