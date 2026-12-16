// What changing an element by hand takes to know, read off the page's own style sheets: which of its classes apply as
// it is shown now, and the theme's sizes and colours.

type Style = { length: number; item(i: number): string; getPropertyValue(name: string): string };
export type SheetRule = {
  selectorText?: string;
  style?: Style;
  media?: { mediaText: string };
  cssRules?: ArrayLike<SheetRule>;
};

export type SheetFacts = {
  /** The element's classes that apply now. */
  active: string[];
  /** The colours utilities name (`bg-surface` gives `surface`), as their style sheet writes them. */
  colors: Record<string, string>;
  /** The theme's variables by name, without `--`: `text-sm`, `radius-lg`, `spacing`. */
  theme: string[];
};

const CLASS = /^\.((?:\\[0-9a-f]{1,6}\s?|\\.|[\w-]|[\u0080-\uffff])+)/i;
const COLOR = /^(?:bg|text|border)-([a-z][\w-]*)$/;
const THEME = /^--((?:text|radius)-[\w-]+|spacing)$/;
const MAX_COLORS = 200;

/** A class as its attribute has it, from its selector (`md\:p-4`). */
export function unescapeClass(escaped: string): string {
  return escaped.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_, hex: string | undefined, char: string) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : char,
  );
}

/** A nested rule's selector as a whole one. */
export function nested(selector: string, parent: string): string {
  if (!parent) return selector;
  return selector.includes('&') ? selector.replaceAll('&', `:is(${parent})`) : `:is(${parent}) ${selector}`;
}

/** Reads `sheets` once. `matches` tells whether the element is of a selector, `media` whether a query holds. */
export function readSheets(
  sheets: Iterable<ArrayLike<SheetRule>>,
  classes: string[],
  matches: (selector: string) => boolean,
  media: (query: string) => boolean,
): SheetFacts {
  const own = new Set(classes);
  const active = new Set<string>();
  const colors: Record<string, string> = {};
  const theme = new Set<string>();
  let known = 0;
  const walk = (rules: ArrayLike<SheetRule>, parent: string, token: string | null) => {
    for (const rule of Array.from(rules)) {
      let selector = parent;
      let of = token;
      if (rule.media && !media(rule.media.mediaText)) continue;
      if (rule.selectorText) {
        selector = nested(rule.selectorText, parent);
        if (!parent) {
          const found = CLASS.exec(rule.selectorText)?.[1];
          of = found ? unescapeClass(found) : null;
          const color = of && COLOR.exec(of)?.[1];
          if (color && rule.style && known < MAX_COLORS && !(color in colors)) {
            const value =
              rule.style.getPropertyValue('background-color') ||
              rule.style.getPropertyValue('color') ||
              rule.style.getPropertyValue('border-color');
            if (value && !/^(transparent|inherit|currentcolor)$/i.test(value)) {
              colors[color] = value;
              known++;
            }
          }
          if (/:root|:host/.test(rule.selectorText) && rule.style) {
            for (let i = 0; i < rule.style.length; i++) {
              const name = THEME.exec(rule.style.item(i))?.[1];
              if (name && !name.includes('--')) theme.add(name);
            }
          }
        }
      }
      // Declarations in a nested `@media` hang from a rule without a selector of its own.
      if (of && own.has(of) && !active.has(of) && rule.style && rule.style.length > 0 && matches(selector)) {
        active.add(of);
      }
      if (rule.cssRules && rule.cssRules.length > 0 && (!selector || !of || own.has(of))) {
        walk(rule.cssRules, selector, of);
      }
    }
  };
  for (const rules of sheets) walk(rules, '', null);
  return { active: classes.filter((c) => active.has(c)), colors, theme: [...theme] };
}

/** Whether an element laid over others shows nothing of its own: empty, out of the flow, with no fill nor border. */
export function seesThrough(
  el: { tagName: string; childElementCount: number; textContent: string | null },
  style: Pick<CSSStyleDeclaration, 'position' | 'backgroundColor' | 'backgroundImage' | 'borderTopWidth'>,
): boolean {
  return (
    el.childElementCount === 0 &&
    !el.textContent?.trim() &&
    /^(a|button|span|div|label)$/i.test(el.tagName) &&
    (style.position === 'absolute' || style.position === 'fixed') &&
    style.backgroundImage === 'none' &&
    /^transparent$|^rgba\(.*, 0\)$/.test(style.backgroundColor) &&
    style.borderTopWidth === '0px'
  );
}

/** Where an element is in the document, by its place among its parents' children: it holds when its classes change. */
export function placeOf(el: Element): number[] {
  const place: number[] = [];
  for (let at: Element | null = el; at?.parentElement; at = at.parentElement) {
    place.unshift(Array.from(at.parentElement.children).indexOf(at));
  }
  return place;
}

export function atPlace(root: Element, place: number[]): Element | null {
  let at: Element | null = root;
  for (const i of place) at = at?.children[i] ?? null;
  return at;
}

/** Reads an element's computed style with its transitions off: the values it goes to, not those on the way. */
export function still<T>(el: Element, read: (style: CSSStyleDeclaration) => T): T {
  if (!(el instanceof HTMLElement || el instanceof SVGElement)) return read(getComputedStyle(el));
  const [value, priority] = [el.style.getPropertyValue('transition'), el.style.getPropertyPriority('transition')];
  el.style.setProperty('transition', 'none', 'important');
  try {
    return read(getComputedStyle(el));
  } finally {
    if (value) el.style.setProperty('transition', value, priority);
    else el.style.removeProperty('transition');
    if (el.getAttribute('style') === '') el.removeAttribute('style');
  }
}

/** Inline styles that show a change before it is written, over what the page says, and how to take them back. */
export class Preview {
  private before = new Map<string, [string, string]>();

  constructor(readonly el: HTMLElement | SVGElement) {}

  get shown(): boolean {
    return this.before.size > 0;
  }

  show(style: Record<string, string>): void {
    for (const [name, value] of Object.entries(style)) {
      if (!this.before.has(name)) {
        this.before.set(name, [this.el.style.getPropertyValue(name), this.el.style.getPropertyPriority(name)]);
      }
      this.el.style.setProperty(name, value, 'important');
    }
  }

  clear(): void {
    for (const [name, [value, priority]] of this.before) {
      if (value) this.el.style.setProperty(name, value, priority);
      else this.el.style.removeProperty(name);
    }
    this.before.clear();
    if (this.el.getAttribute('style') === '') this.el.removeAttribute('style');
  }

  /** What the element computes to for what is previewed. */
  values(): Record<string, string> {
    return still(this.el, (style) =>
      Object.fromEntries([...this.before.keys()].map((name) => [name, style.getPropertyValue(name)])),
    );
  }
}
