import { HourglassIcon, XIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import {
  hasAgentInput,
  interruptAgent,
  lastInputAt,
  noteInput,
  sendToAgent,
  unattendedMinutes,
} from '@/lib/agentInput';
import type { Project, ProjectSessions } from '@/lib/api';
import { peek } from '@/lib/cache';
import { notify } from '@/lib/notify';
import { useSessionStates } from '@/lib/sessionActivity';

import { AgentMark } from './AgentMark';
import { Button, IconButton, Input } from './ui';

/** A dismissed nudge comes back after as long again. */
const SNOOZE = 25 * 60_000;

/**
 * A session whose agent has run more than 25 minutes without the user: a quiet card at the bottom right offers to
 * interrupt it and re-brief. The brief goes after an Escape (a terminal) or a Stop (a chat), as if typed.
 */
export function SessionNudge({ project }: { project: Project }) {
  const states = useSessionStates();
  const [now, setNow] = useState(() => Date.now());
  const [snoozed, setSnoozed] = useState<Record<string, number>>({});
  const [briefing, setBriefing] = useState(false);
  const [brief, setBrief] = useState('');
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  const sessions = peek<ProjectSessions>(`sessions:${project.id}`)?.sessions ?? [];
  const nudges = sessions
    .filter((s) => s.id !== null && !s.missing)
    .flatMap((s) => {
      const state = states.get(s.path);
      const minutes = unattendedMinutes(state?.working ?? false, state?.since, lastInputAt(s.path), now);
      if (minutes === null || (snoozed[s.path] ?? 0) > now) return [];
      return [{ session: s, minutes }];
    })
    .sort((a, b) => b.minutes - a.minutes);
  const first = nudges[0];
  const path = first?.session.path;
  // Another session's nudge starts closed.
  useEffect(() => {
    setBriefing(false);
    setBrief('');
  }, [path]);
  if (!first) return null;
  const { session, minutes } = first;

  function snooze() {
    if (!path) return;
    setSnoozed((s) => ({ ...s, [path]: Date.now() + SNOOZE }));
  }

  function send() {
    const text = brief.trim();
    if (!text || !path) return;
    if (!hasAgentInput(path)) {
      notify.info('The agent is not open', `Open ${session.name} to talk to its agent.`);
      return;
    }
    interruptAgent(path);
    // The interrupt lands first: the agent's prompt is back before the brief arrives.
    window.setTimeout(() => sendToAgent(path, text), 400);
    noteInput(path);
    setBriefing(false);
    setBrief('');
    notify.success('Re-briefed', `${session.name}: ${text}`);
  }

  return (
    <div
      role="status"
      data-covers-browser
      className="glass fixed right-4 bottom-10 z-40 flex w-[340px] animate-lift flex-col gap-2.5 rounded-glass p-3.5 glass-strong"
    >
      <div className="flex items-start gap-2.5">
        <AgentMark kind={session.agent} state="working" size={24} ring="var(--color-glass-ring)" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="text-[13px] font-medium">
            {session.name} has run {minutes} min without you
          </p>
          <p className="flex items-center gap-1 text-xs text-muted">
            <HourglassIcon className="size-3 shrink-0" />
            Long runs drift: a short re-brief keeps it on track.
          </p>
        </div>
        <IconButton size="sm" label="Not now" onClick={snooze}>
          <XIcon className="size-3.5" />
        </IconButton>
      </div>
      {briefing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
          className="flex gap-2"
        >
          <Input
            autoFocus
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                setBriefing(false);
              }
            }}
            placeholder="Stop the refactor, fix the failing test first"
            aria-label="The new brief"
            className="flex-1"
          />
          <Button type="submit" variant="primary" disabled={!brief.trim()}>
            Send
          </Button>
        </form>
      ) : (
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={snooze}>
            Not now
          </Button>
          <Button variant="secondary" onClick={() => setBriefing(true)}>
            Interrupt and re-brief
          </Button>
        </div>
      )}
    </div>
  );
}
