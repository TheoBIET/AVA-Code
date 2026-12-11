import { PawPrint } from 'lucide-react';

import { setSetting } from '@/lib/appearance';
import {
  COMPANION_ENABLED_KEY,
  openCompanionSettings,
  petName,
  setCompanionPet,
  useCompanion,
  useCompanionSettings,
  useInstalledPets,
} from '@/lib/pets';
import { hoursLabel } from '@/lib/stats';
import { localDay } from '@/lib/timeTracking';

import { Toggle } from '../AppearanceSettings';
import { PetSprite } from '../pets/PetSprite';
import { PanelHeader, Segment } from './Segment';

/** The companion in the status bar: its face and today's time together; its panel shows or hides it and picks another. */
export function CompanionSegment() {
  const companion = useCompanion();
  const { enabled } = useCompanionSettings();
  const { pets } = useInstalledPets();
  if (!companion?.pet) return null;
  const slug = companion.pet;
  const today = companion.time[localDay()]?.[slug] ?? 0;

  return (
    <Segment
      label="Companion"
      align="right"
      width={300}
      title={`${petName(pets, slug)}: ${hoursLabel(today)} together today`}
      button={
        <>
          <PetSprite slug={slug} name={petName(pets, slug)} size={18} paused className={enabled ? '' : 'opacity-50'} />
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
          <div className="flex flex-col gap-2 p-3">
            <span className="text-xs text-muted">Your favourites</span>
            <div className="grid grid-cols-5 gap-1">
              {companion.favourites.map((favourite) => (
                <button
                  key={favourite}
                  type="button"
                  title={petName(pets, favourite)}
                  aria-pressed={favourite === slug}
                  onClick={() => void setCompanionPet(favourite)}
                  className="grid h-12 place-items-center rounded-md hover:bg-hover aria-pressed:bg-active aria-pressed:ring-1 aria-pressed:ring-accent"
                >
                  <PetSprite slug={favourite} name={petName(pets, favourite)} size={36} paused />
                </button>
              ))}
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
            <PawPrint className="size-3.5" />
            Companion settings
          </button>
        </>
      )}
    </Segment>
  );
}
