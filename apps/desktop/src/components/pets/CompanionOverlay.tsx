import { useEffect, useRef, useState } from 'react';

import type { Presence, Project } from '@/lib/api';
import { setSetting } from '@/lib/appearance';
import { useCompanionTime } from '@/lib/companionTime';
import {
  COMPANION_ENABLED_KEY,
  companionMood,
  petName,
  type PetAnim,
  useCompanion,
  useCompanionSettings,
  useInstalledPets,
} from '@/lib/pets';
import { useSessionStates } from '@/lib/sessionActivity';
import { hoursLabel } from '@/lib/stats';
import { localDay } from '@/lib/timeTracking';
import { botOf, describeEvent, memberName, useBots, useMemberStates } from '@/lib/workforce';

import { useOverlay } from '../Overlay';
import { PetSprite } from './PetSprite';

/**
 * The companion, floating bottom right above the status bar: it mirrors what the agents do (running while one works,
 * waiting when one needs you), jumps when hovered, waves when clicked. Its time with you is counted while it shows.
 */
export function CompanionOverlay({ projects, onOpenSettings }: { projects: Project[]; onOpenSettings: () => void }) {
  const companion = useCompanion();
  const { enabled, size } = useCompanionSettings();
  const { pets } = useInstalledPets();
  const { bots } = useBots();
  const members = useMemberStates();
  const sessions = useSessionStates();
  const { openMenu } = useOverlay();
  const [hover, setHover] = useState(false);
  const [waving, setWaving] = useState(false);
  const wave = useRef(0);
  const slug = companion?.pet ?? null;
  const visible = enabled && slug !== null;
  useCompanionTime(slug, visible);
  useEffect(() => () => window.clearTimeout(wave.current), []);
  if (!visible || !slug) return null;

  const name = petName(pets, slug);
  const mood = companionMood(members, sessions);
  let anim: PetAnim = mood;
  if (hover) anim = 'jumping';
  if (waving) anim = 'waving';
  const today = companion?.time[localDay()]?.[slug] ?? 0;
  const doing = whatAgentsDo(projects, bots ?? [], members);

  return (
    <div
      className="fixed right-4 bottom-10 z-40 flex flex-col items-end gap-1.5"
      onMouseEnter={() => setHover(true)}
      onMouseLeave={() => setHover(false)}
    >
      {hover && (
        <div
          role="status"
          className="line-clamp-3 max-w-64 animate-pop rounded-lg border border-border-strong bg-panel px-2.5 py-1.5 text-xs shadow-[0_4px_16px_rgb(0_0_0/0.18)]"
        >
          <span className="font-medium">{name}</span>
          <span className="text-muted">
            {' · '}
            {today >= 60 ? `${hoursLabel(today)} together today` : 'just got here today'}
            {doing && ` · ${doing}`}
          </span>
        </div>
      )}
      <button
        type="button"
        aria-label={`${name}, your companion. Open its settings`}
        onClick={() => {
          setWaving(true);
          window.clearTimeout(wave.current);
          wave.current = window.setTimeout(() => setWaving(false), 1100);
          onOpenSettings();
        }}
        onContextMenu={(e) =>
          openMenu(e, [
            { label: 'Hide', onSelect: () => void setSetting(COMPANION_ENABLED_KEY, false) },
            { label: 'Change pet…', onSelect: onOpenSettings },
            'separator',
            { label: 'Settings', onSelect: onOpenSettings },
          ])
        }
        className="cursor-default rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        style={{ filter: 'drop-shadow(0 4px 6px rgb(0 0 0 / 0.18))' }}
      >
        <PetSprite slug={slug} name={name} anim={anim} size={size} />
      </button>
    </div>
  );
}

/** "Developer is testing": the most pressing thing an agent of any project is doing, or nothing. */
function whatAgentsDo(
  projects: Project[],
  bots: Parameters<typeof botOf>[1],
  states: ReturnType<typeof useMemberStates>,
): string | null {
  const rank: Partial<Record<Presence, number>> = { blocked: 0, waiting: 1, working: 2 };
  let best: { rank: number; text: string } | null = null;
  for (const project of projects) {
    for (const member of project.team?.members ?? []) {
      const state = states[member.id];
      const r = state ? rank[state.state] : undefined;
      if (!state?.last || r === undefined || (best && best.rank <= r)) continue;
      const who = botOf(project, bots, member) ? memberName(project, bots, member.id) : 'An agent';
      best = { rank: r, text: `${who} ${describeEvent(state.last)}` };
    }
  }
  return best?.text ?? null;
}
