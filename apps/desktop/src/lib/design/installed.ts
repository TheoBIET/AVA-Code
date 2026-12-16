// The screen around an installed app (a PWA): the safe areas of the device a frame's size stands for, and where its page
// goes on that screen.

export type Areas = { top: number; bottom: number };

/** The status bar's and the home indicator's heights on the device of that viewport; none on a desktop. */
export function screenAreas(width: number, height: number): Areas {
  const [short, long] = width < height ? [width, height] : [height, width];
  if (short >= 1000 || width >= 1200) return { top: 0, bottom: 0 };
  if (short >= 744) return { top: 24, bottom: 20 };
  // On its side, a phone has no status bar.
  if (width > height) return { top: 0, bottom: 21 };
  // A phone with a home button.
  if (long < 700) return { top: 20, bottom: 0 };
  return { top: short > 390 ? 59 : 47, bottom: 34 };
}

/** How much of the screen the page leaves to the bars: none where it draws under them. */
export function reserved(areas: Areas, fit: { cover: boolean; translucent: boolean } | null): Areas {
  if (!fit) return { top: 0, bottom: 0 };
  return { top: fit.cover && fit.translucent ? 0 : areas.top, bottom: fit.cover ? 0 : areas.bottom };
}
