import { useEffect } from 'react';

import { api, logFailure } from './api';
import { localDay, saveEveryFiveMinutes, TICK, trackActivity } from './timeTracking';

/**
 * Counts the time spent with the companion: the seconds AVA counts as active (window focused, not idle) while the
 * companion is on screen. Saved every five minutes and when it goes away; the day is the one it was counted on.
 */
export function useCompanionTime(slug: string | null, visible: boolean) {
  useEffect(() => {
    if (!slug || !visible) return undefined;
    let pending = 0;
    let day = localDay();
    const stopTicking = trackActivity(() => {
      // Past midnight the seconds so far belong to the day before.
      if (localDay() !== day && pending > 0) save();
      day = localDay();
      pending += TICK;
    });
    function save() {
      if (pending === 0 || !slug) return;
      void api.trackCompanionTime(day, slug, pending).catch(logFailure('Couldn’t save the companion’s time'));
      pending = 0;
    }
    const stopSaving = saveEveryFiveMinutes(save);
    return () => {
      stopSaving();
      stopTicking();
    };
  }, [slug, visible]);
}
