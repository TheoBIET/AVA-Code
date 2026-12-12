import type { TokenColor, VsCodeTheme } from './api';

/**
 * A VS Code colour theme as AVA's tokens: its workbench colours where AVA has a place for them (the editor's ground
 * is the plates', the title bar's or side bar's the window's, buttons the accent…), its TextMate token colours as the
 * syntax tokens CodeMirror's highlighting reads. Set as CSS variables on the page: no stylesheet is injected.
 */
export type ThemeTokens = { scheme: 'light' | 'dark'; vars: Record<string, string> };

/** Workbench colours by AVA token, the first one the theme has wins. */
const WORKBENCH: [string, string[]][] = [
  ['--ava-panel', ['editor.background']],
  ['--ava-fg', ['editor.foreground', 'foreground']],
  [
    '--ava-window',
    ['titleBar.activeBackground', 'sideBar.background', 'activityBar.background', 'editorGroupHeader.tabsBackground'],
  ],
  ['--ava-muted', ['descriptionForeground', 'sideBar.foreground', 'tab.inactiveForeground']],
  ['--ava-faint', ['editorLineNumber.foreground', 'disabledForeground']],
  ['--ava-accent', ['button.background', 'activityBarBadge.background', 'focusBorder', 'progressBar.background']],
  ['--ava-accent-hover', ['button.hoverBackground']],
  ['--ava-on-accent', ['button.foreground', 'activityBarBadge.foreground']],
  ['--ava-border', ['editorGroup.border', 'panel.border', 'sideBar.border', 'tab.border']],
  ['--ava-border-strong', ['input.border', 'dropdown.border', 'contrastBorder']],
  ['--ava-hover', ['list.hoverBackground', 'toolbar.hoverBackground']],
  ['--ava-active', ['list.activeSelectionBackground', 'list.inactiveSelectionBackground']],
  ['--ava-danger', ['errorForeground', 'editorError.foreground', 'terminal.ansiRed']],
  ['--ava-success', ['gitDecoration.addedResourceForeground', 'terminal.ansiGreen', 'editorGutter.addedBackground']],
  ['--ava-warning', ['editorWarning.foreground', 'list.warningForeground', 'terminal.ansiYellow']],
  ['--ava-editor-selection', ['editor.selectionBackground']],
  ['--ava-editor-line', ['editor.lineHighlightBackground']],
  ['--ava-editor-gutter', ['editorLineNumber.foreground']],
  ['--ava-editor-gutter-active', ['editorLineNumber.activeForeground']],
  ['--ava-editor-cursor', ['editorCursor.foreground']],
];

/** Tokens a theme's background would make invisible when equal to it: a hover the colour of the ground. */
const NOT_THE_BACKGROUND = new Set(['--ava-hover', '--ava-active', '--ava-border', '--ava-border-strong']);

/** Syntax tokens by TextMate scope, most specific first: the first scope a rule colours wins. */
const SYNTAX: [string, string[]][] = [
  ['--ava-syntax-keyword', ['keyword.control', 'keyword', 'storage.type', 'storage.modifier']],
  ['--ava-syntax-string', ['string.quoted', 'string']],
  ['--ava-syntax-number', ['constant.numeric']],
  ['--ava-syntax-comment', ['comment.line', 'comment']],
  ['--ava-syntax-function', ['entity.name.function', 'support.function', 'meta.function-call']],
  ['--ava-syntax-type', ['entity.name.type', 'support.type', 'entity.name.class', 'support.class']],
  [
    '--ava-syntax-property',
    [
      'variable.other.property',
      'variable.other.object.property',
      'support.type.property-name',
      'meta.object-literal.key',
    ],
  ],
  ['--ava-syntax-punctuation', ['punctuation', 'meta.brace']],
  ['--ava-syntax-variable', ['variable.other.readwrite', 'variable']],
  ['--ava-syntax-tag', ['entity.name.tag']],
  ['--ava-syntax-attribute', ['entity.other.attribute-name']],
  ['--ava-syntax-constant', ['constant.language', 'constant.character', 'constant']],
  ['--ava-syntax-operator', ['keyword.operator']],
  ['--ava-syntax-regexp', ['string.regexp']],
  ['--ava-syntax-class', ['entity.name.class', 'entity.name.type.class']],
  ['--ava-syntax-heading', ['markup.heading', 'entity.name.section']],
  ['--ava-syntax-link', ['markup.underline.link']],
];

/** Font styles: italic comments and keywords, as the theme has them. */
const STYLES: [string, string][] = [
  ['--ava-syntax-comment-style', 'comment'],
  ['--ava-syntax-keyword-style', 'keyword'],
  ['--ava-syntax-function-style', 'entity.name.function'],
  ['--ava-syntax-attribute-style', 'entity.other.attribute-name'],
];

/** Every AVA variable a theme may set: removed when another theme takes over. */
export const THEME_VARIABLES = [
  ...WORKBENCH.map(([v]) => v),
  ...SYNTAX.map(([v]) => v),
  ...STYLES.map(([v]) => v),
  '--ava-accent-text',
  'color-scheme',
];

type Match = { score: number; order: number; settings: NonNullable<TokenColor['settings']> };

/** The selectors of a rule: `"comment, string"`, `["comment", "string"]`. */
function selectors(rule: TokenColor): string[] {
  const scope = rule.scope ?? [];
  const list = typeof scope === 'string' ? scope.split(',') : scope;
  return list.map((s) => s.trim()).filter(Boolean);
}

/**
 * The rule that colours a scope, as TextMate picks it: a selector matches the scope itself or a parent of it
 * (`keyword` matches `keyword.control`); the most specific wins, then the latest. A descendant selector
 * (`meta.tag string`) counts by its last part, a little less.
 */
export function ruleFor(rules: TokenColor[], scope: string, want: 'foreground' | 'fontStyle'): string | undefined {
  let best: Match | null = null;
  for (const [order, rule] of rules.entries()) {
    const settings = rule.settings;
    if (!settings || settings[want] === undefined) continue;
    for (const selector of selectors(rule)) {
      const parts = selector.split(/\s+/);
      const last = parts.at(-1) ?? '';
      if (scope !== last && !scope.startsWith(`${last}.`)) continue;
      const score = last.split('.').length - (parts.length > 1 ? 0.5 : 0);
      if (!best || score > best.score || (score === best.score && order >= best.order)) {
        best = { score, order, settings };
      }
    }
  }
  return best?.settings[want];
}

/** A colour's relative luminance, 0 (black) to 1 (white); null when it is not `#rgb(a)` or `#rrggbb(aa)`. */
export function luminance(color: string): number | null {
  const hex = color.trim().replace(/^#/, '');
  if (!/^([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return null;
  const full = hex.length <= 4 ? [...hex.slice(0, 3)].map((c) => c + c).join('') : hex.slice(0, 6);
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

/** Dark or light: as the theme says, else by its editor's background. */
export function schemeOf(theme: Pick<VsCodeTheme, 'type' | 'colors'>): 'light' | 'dark' {
  if (theme.type === 'light' || theme.type === 'dark') return theme.type;
  const background = theme.colors['editor.background'];
  const l = background ? luminance(background) : null;
  return l !== null && l > 0.4 ? 'light' : 'dark';
}

const isColor = (value: unknown): value is string => typeof value === 'string' && /^#|^rgb|^hsl/i.test(value.trim());

/** The theme's tokens, as CSS variables, and its scheme. */
export function themeTokens(theme: VsCodeTheme): ThemeTokens {
  const scheme = schemeOf(theme);
  const dark = scheme === 'dark';
  const vars: Record<string, string> = {};
  const background = theme.colors['editor.background'];
  for (const [variable, keys] of WORKBENCH) {
    const value = keys
      .map((k) => theme.colors[k])
      .find((v) => isColor(v) && !(NOT_THE_BACKGROUND.has(variable) && v === background));
    if (value) vars[variable] = value;
  }
  const defaults = theme.tokenColors.find((r) => selectors(r).length === 0)?.settings;
  vars['--ava-panel'] ??= defaults?.background ?? (dark ? '#1e1e1e' : '#ffffff');
  vars['--ava-fg'] ??= defaults?.foreground ?? (dark ? '#d4d4d4' : '#1f1f1f');
  const panel = vars['--ava-panel'];
  const fg = vars['--ava-fg'];
  vars['--ava-window'] ??= `color-mix(in oklab, ${panel} 88%, ${dark ? 'black' : '#5b6070'})`;
  vars['--ava-muted'] ??= `color-mix(in oklab, ${fg} 72%, ${panel})`;
  vars['--ava-faint'] ??= `color-mix(in oklab, ${fg} 55%, ${panel})`;
  vars['--ava-border'] ??= `color-mix(in oklab, ${fg} ${dark ? 9 : 10}%, transparent)`;
  vars['--ava-border-strong'] ??= `color-mix(in oklab, ${fg} ${dark ? 15 : 16}%, transparent)`;
  vars['--ava-hover'] ??= `color-mix(in oklab, ${fg} 6%, transparent)`;
  vars['--ava-active'] ??= `color-mix(in oklab, ${fg} 10%, transparent)`;
  vars['--ava-danger'] ??= dark ? '#ff7a72' : '#cc3a3a';
  vars['--ava-success'] ??= dark ? '#56c592' : '#15875a';
  vars['--ava-warning'] ??= dark ? '#eeb04f' : '#a8670a';
  const accent = vars['--ava-accent'] ?? ruleFor(theme.tokenColors, 'keyword', 'foreground') ?? '#5a5fe4';
  vars['--ava-accent'] = accent;
  vars['--ava-accent-hover'] ??= `color-mix(in oklab, ${accent} 86%, ${dark ? 'white' : 'black'})`;
  vars['--ava-on-accent'] ??= '#ffffff';
  // The accent as text holds on the plates: lighter on a dark theme, deeper on a light one.
  vars['--ava-accent-text'] = `color-mix(in oklab, ${accent} ${dark ? 70 : 80}%, ${dark ? 'white' : 'black'})`;

  for (const [variable, scopes] of SYNTAX) {
    const color = scopes.map((s) => ruleFor(theme.tokenColors, s, 'foreground')).find(isColor);
    if (color) vars[variable] = color;
  }
  vars['--ava-syntax-variable'] ??= fg;
  vars['--ava-syntax-punctuation'] ??= vars['--ava-muted'];
  for (const [variable, scope] of STYLES) {
    const style = ruleFor(theme.tokenColors, scope, 'fontStyle');
    if (style !== undefined) vars[variable] = style.includes('italic') ? 'italic' : 'normal';
  }
  vars['color-scheme'] = scheme;
  return { scheme, vars };
}

/** The three colours a theme card shows: ground, text, accent. */
export function themeSwatch(theme: VsCodeTheme): readonly [string, string, string] {
  const { vars } = themeTokens(theme);
  return [vars['--ava-panel'] ?? '#1e1e1e', vars['--ava-fg'] ?? '#d4d4d4', vars['--ava-accent'] ?? '#5a5fe4'];
}

/** A theme as `themes/` holds it, read back from somewhere untyped (the launch cache). */
export function isVsCodeTheme(value: unknown): value is VsCodeTheme {
  if (!value || typeof value !== 'object') return false;
  const v: Partial<Record<keyof VsCodeTheme, unknown>> = value;
  return (
    typeof v.id === 'string' &&
    typeof v.name === 'string' &&
    typeof v.colors === 'object' &&
    v.colors !== null &&
    Array.isArray(v.tokenColors)
  );
}
