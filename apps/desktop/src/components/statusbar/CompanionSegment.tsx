import { SlidersHorizontalIcon } from '@getnothing/icons';

import { setSetting } from '@/lib/appearance';
import {
  COMPANION_ENABLED_KEY,
  companionMood,
  openCompanionSettings,
  useCompanion,
  useCompanionLook,
  useCompanionSettings,
} from '@/lib/companion';
import { useSessionStates } from '@/lib/sessionActivity';
import { hoursLabel } from '@/lib/stats';
import { localDay } from '@/lib/timeTracking';
import { useMemberStates } from '@/lib/workforce';

import { Toggle } from '../AppearanceSettings';
import { AvaPet } from '../ava/AvaPet';
import { PanelHeader, Segment } from './Segment';

/** The companion in the status bar: AVA's face, in the agents' mood, and today's time together; its panel shows or hides it. */
export function CompanionSegment() {
  const companion = useCompanion();
  const { enabled } = useCompanionSettings();
  const look = useCompanionLook();
  const state = companionMood(useMemberStates(), useSessionStates());
  if (!companion) return null;
  const today = companion.time[localDay()]?.ava ?? 0;

  return (
    <Segment
      label="Companion"
      align="right"
      width={300}
      title={`AVA: ${hoursLabel(today)} together today`}
      button={
        <>
          <AvaPet look={look} state={state} size={18} animate={false} className={enabled ? '' : 'opacity-50'} />
          <span className="tabular-nums">{hoursLabel(today)}</span>
        </>
      }
    >
      {(close) => (
        <>
          <PanelHeader title="Companion">
            <Toggle
              label="Show the companion"
              on={enabled}
              onChange={(on) => void setSetting(COMPANION_ENABLED_KEY, on)}
            />
          </PanelHeader>
          <div className="flex items-center gap-3 p-3">
            <AvaPet look={look} state={state} size={72} interactive />
            <div className="flex flex-col gap-0.5 text-xs text-muted">
              <span className="text-sm font-medium text-foreground">AVA</span>
              <span>{hoursLabel(today)} together today</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              close();
              openCompanionSettings();
            }}
            className="flex items-center gap-2 border-t border-border px-3 py-2.5 text-left text-muted hover:bg-hover hover:text-foreground"
          >
            <SlidersHorizontalIcon className="size-3.5" />
            Companion settings
          </button>
        </>
      )}
    </Segment>
  );
}
