import { useState } from 'react';

import type { Project } from '@/lib/api';
import { setSetting } from '@/lib/appearance';
import { KIT, avaRecipeOf, lookOf } from '@/lib/avaIcon';
import { AVA_STATES, type AvaState, lookOfBot } from '@/lib/avaState';
import {
  COMPANION_ENABLED_KEY,
  COMPANION_ROAM_KEY,
  COMPANION_SIZE_KEY,
  COMPANION_SIZES,
  companionMood,
  setCompanionAva,
  useCompanion,
  useCompanionLook,
  useCompanionSettings,
} from '@/lib/companion';
import { useSessionStates } from '@/lib/sessionActivity';
import { botOf, useBots, useMemberStates } from '@/lib/workforce';

import { AppIconBuilder } from '../AppIconBuilder';
import { AvaPet } from '../ava/AvaPet';
import { Card, Row, Section, Stepper, Toggle } from '../SettingsParts';
import { Button } from '../ui';

/**
 * Settings › Companion: AVA in the corner (the app icon's, or one of its own), what it can do (every state, live) and
 * the AVA each agent on a team has.
 */
export function CompanionSettings({ projects }: { projects: Project[] }) {
  return (
    <>
      <Hero />
      <States />
      <AgentAvas projects={projects} />
    </>
  );
}

/** The companion in the corner: big and moving, with its switch, its size and its AVA. */
function Hero() {
  const companion = useCompanion();
  const look = useCompanionLook();
  const { enabled, size, roam } = useCompanionSettings();
  const state = companionMood(useMemberStates(), useSessionStates());
  const [building, setBuilding] = useState(false);
  const own = companion?.ava != null;
  return (
    <div className="flex flex-wrap items-stretch gap-4">
      <div className="flex min-w-72 flex-1 items-center gap-5 rounded-lg border border-border bg-window/60 px-5 py-4">
        <span className="grid size-32 shrink-0 place-items-center">
          <AvaPet look={look} state={state} size={112} interactive label="AVA, your companion" />
        </span>
        <div className="flex min-w-0 flex-col items-start gap-1">
          <span className="text-xs text-muted">Your companion</span>
          <span className="truncate text-xl font-semibold tracking-tight">AVA</span>
          <span className="line-clamp-3 text-[13px] text-muted">
            {own ? 'Dressed as you chose here.' : 'Dressed as in Appearance, the same AVA as your icon.'} Click it, pet
            it, pick it up and drop it. It naps when you are away and follows what your agents do.
          </span>
          <div className="mt-1.5 flex gap-1.5">
            <Button className="h-7 px-2 text-xs" onClick={() => setBuilding(true)}>
              Customize
            </Button>
            {own && (
              <Button className="h-7 px-2 text-xs" onClick={() => void setCompanionAva(null)}>
                Use the app icon’s AVA
              </Button>
            )}
          </div>
        </div>
      </div>
      <div className="min-w-72 flex-1">
        <Card>
          <Row label="Show the companion" detail="Bottom right of AVA’s window, above the status bar.">
            <Toggle
              label="Show the companion"
              on={enabled}
              onChange={(on) => void setSetting(COMPANION_ENABLED_KEY, on)}
            />
          </Row>
          <Row
            label="Roam the desktop"
            detail="Out of AVA’s window, above every app, on the Dock’s line. Drop it anywhere."
          >
            <Toggle label="Roam the desktop" on={roam} onChange={(on) => void setSetting(COMPANION_ROAM_KEY, on)} />
          </Row>
          <Row label="Size" detail="Its height on screen.">
            <Stepper
              label="companion"
              value={size}
              min={COMPANION_SIZES.min}
              max={COMPANION_SIZES.max}
              step={8}
              onChange={(value) => void setSetting(COMPANION_SIZE_KEY, value)}
            />
          </Row>
        </Card>
      </div>
      {building && (
        <AppIconBuilder
          kit={KIT}
          current={{ background: KIT.original.background, ...look }}
          character={{
            title: 'Customize your companion',
            detail: 'Its own AVA, a part at a time.',
            apply: 'Use this AVA',
          }}
          onApply={(choice) => void setCompanionAva(lookOf(avaRecipeOf(choice)))}
          onClose={() => setBuilding(false)}
        />
      )}
    </div>
  );
}

/** Every state AVA can be in, live: what agents' AVAs and the companion show. */
function States() {
  const look = useCompanionLook();
  return (
    <Section
      title="What AVA does"
      detail="The agents’ AVAs take these on as they work: coding at the desk, reading in the library, sleeping when idle."
    >
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2">
        {AVA_STATES.map((s) => (
          <StateTile key={s.id} id={s.id} label={s.label} look={look} />
        ))}
      </ul>
    </Section>
  );
}

function StateTile({ id, label, look }: { id: AvaState; label: string; look: ReturnType<typeof useCompanionLook> }) {
  return (
    <li className="flex flex-col items-center gap-1 rounded-lg border border-border bg-window/60 px-2 pt-3 pb-2">
      <AvaPet look={look} state={id} size={84} />
      <span className="text-xs text-muted">{label}</span>
    </li>
  );
}

/** Each project's agents and the AVA each one has. */
function AgentAvas({ projects }: { projects: Project[] }) {
  const { bots } = useBots();
  const teams = projects.filter((p) => (p.team?.members.length ?? 0) > 0);
  if (teams.length === 0) return null;
  return (
    <Section
      title="Agents’ AVAs"
      detail="Each agent on a team has an AVA of its own, dressed in its Team page. One that is not dressed yet gets a look of its own that stays."
    >
      <div className="flex flex-col gap-3">
        {teams.map((project) => (
          <Card key={project.id}>
            <div className="flex flex-col gap-3 py-3.5">
              <span className="font-medium">{project.name}</span>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2">
                {project.team?.members.map((member) => {
                  const bot = botOf(project, bots ?? [], member);
                  return (
                    <li key={member.id} className="flex items-center gap-3 rounded-md bg-window/60 px-2.5 py-2">
                      <AvaPet look={lookOfBot(bot, `${project.id}|member:${member.id}`)} size={44} animate={false} />
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate text-[13px] font-medium">{bot?.name ?? 'An agent'}</span>
                        <span className="truncate text-xs text-muted">{bot?.role || 'No role yet'}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            </div>
          </Card>
        ))}
      </div>
    </Section>
  );
}
