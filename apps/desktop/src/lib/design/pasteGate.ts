/*
 * ⌘V on the canvas: the page's own `paste` event carries the clipboard (images from Finder or a screenshot included),
 * but a paste from a menu or the palette has none. So a paste arms a short wait: the event takes it if it comes,
 * otherwise the fallback reads the clipboard itself. Pure timing, no DOM.
 */

export class PasteGate {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inPlace = false;

  constructor(private readonly wait: number) {}

  /** A paste was asked for: `fallback` runs after the wait unless the paste event takes it first. */
  arm(inPlace: boolean, fallback: (inPlace: boolean) => void): void {
    this.dispose();
    this.inPlace = inPlace;
    this.timer = setTimeout(() => {
      this.timer = null;
      fallback(inPlace);
    }, this.wait);
  }

  /** The paste event came: cancels the fallback; true when the waiting paste was "in place". */
  take(): boolean {
    const waiting = this.timer !== null;
    this.dispose();
    return waiting && this.inPlace;
  }

  /** Drops a waiting paste. */
  dispose(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
}
