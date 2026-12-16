import { describe, expect, it } from 'vitest';

import type { WorkflowColumn } from './api';
import { describeActions, describeTrigger, hasTask, isForge } from './automations';
import { projectForge } from './forge';
import { sampleProjects } from './sampleData';
import { ruleTemplates } from './workflowRules';

const column = (id: string, name: string, category: WorkflowColumn['category']): WorkflowColumn => ({
  id,
  name,
  category,
});

/** A board that ships in steps after the merge. */
const shipping = {
  workflow: [
    column('todo', 'Todo', 'todo'),
    column('inProgress', 'In progress', 'started'),
    column('inReview', 'In review', 'review'),
    column('waitingForTag', 'Waiting for tag', 'review'),
    column('waitingForRelease', 'Waiting-for-release', 'review'),
    column('staging', 'Testing in Staging', 'started'),
    column('shipped', 'Shipped', 'done'),
  ],
};

describe('ruleTemplates', () => {
  it('offers each rule whose column the board has, by its name', () => {
    const rules = ruleTemplates(shipping);
    expect(rules.map((r) => r.name)).toEqual([
      'Merged → Waiting for tag',
      'Tagged → Waiting-for-release',
      'Deployed to staging → Testing in Staging',
      'Released → Shipped',
    ]);
    expect(rules[0]?.boardActions).toEqual([{ kind: 'move', status: 'waitingForTag' }]);
    expect(rules[2]?.trigger).toEqual({ kind: 'deployed', environment: 'staging', outcome: 'succeeded' });
  });

  it('offers only Released → Done on the default board', () => {
    const rules = ruleTemplates(null);
    expect(rules.map((r) => r.id)).toEqual(['released-done']);
    expect(rules[0]?.boardActions).toEqual([{ kind: 'move', status: 'done' }]);
  });
});

describe('workflow rules in words', () => {
  it('says the forge triggers', () => {
    expect(describeTrigger({ kind: 'pullMerged' })).toBe('When a task’s pull or merge request is merged');
    const onGitHub = sampleProjects().find((p) => projectForge(p) === 'github');
    // The same project with its repositories moved to GitLab.
    const onGitLab = onGitHub && {
      ...onGitHub,
      org: null,
      services: onGitHub.services.map((s) => ({ ...s, repo: s.repo && { ...s.repo, provider: 'gitlab' as const } })),
    };
    expect(describeTrigger({ kind: 'pullMerged' }, onGitLab)).toBe('When a task’s merge request is merged');
    expect(describeTrigger({ kind: 'ciFailed' }, onGitHub)).toBe('When CI fails on a task’s pull request');
    expect(describeTrigger({ kind: 'deployed', environment: 'production', outcome: 'failed' })).toBe(
      'When a deployment to production fails',
    );
    expect(describeTrigger({ kind: 'pipeline', outcome: 'succeeded' })).toBe('When the merge’s pipeline passes');
    expect(isForge({ kind: 'tagged' })).toBe(true);
    expect(isForge({ kind: 'ciFailed' })).toBe(false);
    expect(hasTask({ kind: 'ciFailed' })).toBe(true);
    expect(hasTask({ kind: 'daily', at: '09:00' })).toBe(false);
  });

  it('says the board actions', () => {
    expect(
      describeActions(
        [
          { kind: 'move', status: 'waitingForTag' },
          { kind: 'addTag', tag: 'shipped' },
          { kind: 'assign', assignee: 'you' },
          { kind: 'comment', body: 'Merged.' },
        ],
        shipping,
      ),
    ).toBe('moves it to Waiting for tag, tags it “shipped”, assigns you, comments');
    expect(describeActions([], shipping)).toBeNull();
    expect(describeActions(undefined, shipping)).toBeNull();
  });
});
