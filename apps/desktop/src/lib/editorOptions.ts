import { autocompletion, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { indentUnit } from '@codemirror/language';
import { EditorState, type Extension, type Text } from '@codemirror/state';
import {
  EditorView,
  drawSelection,
  highlightTrailingWhitespace,
  highlightWhitespace,
  keymap,
  lineNumbers,
} from '@codemirror/view';
import { indentationMarkers } from '@replit/codemirror-indentation-markers';
import { useEffect, useState } from 'react';

import { api, logFailure } from './api';
import { useSettingValue } from './appearance';

/** The editor's everyday settings, from settings.json (VS Code's names), and `.editorconfig` for the indentation. */
export type EditorOptions = {
  autoClose: boolean;
  wordWrap: boolean;
  rulers: number[];
  indentGuides: boolean;
  whitespace: 'none' | 'all' | 'trailing';
  tabSize: number;
  insertSpaces: boolean;
  /** Indentation read from the file itself, over `tabSize` and `insertSpaces`. */
  detectIndentation: boolean;
  lineNumbers: boolean;
  cursorBlinking: boolean;
  cursorStyle: 'line' | 'block';
  /** The completion popup as you type (the language's words, the language server's). */
  suggest: boolean;
  /** Emmet's abbreviations among the completions (`lib/emmet.ts`). */
  emmet: boolean;
  /** In a file's own editor only, not in diffs and previews (`CodeEditor`). */
  minimap: boolean;
  stickyScroll: boolean;
};

/** What `.editorconfig` says for a file (`editorconfig.rs`). */
export type EditorConfig = {
  indentStyle: 'tab' | 'space' | null;
  indentSize: number | null;
  tabWidth: number | null;
  insertFinalNewline: boolean | null;
  trimTrailingWhitespace: boolean | null;
};

export const WORD_WRAP_KEY = 'editor.wordWrap';
export const MINIMAP_KEY = 'editor.minimap.enabled';
export const STICKY_SCROLL_KEY = 'editor.stickyScroll.enabled';

export const DEFAULT_OPTIONS: EditorOptions = {
  autoClose: true,
  wordWrap: false,
  rulers: [],
  indentGuides: true,
  whitespace: 'none',
  tabSize: 2,
  insertSpaces: true,
  detectIndentation: true,
  lineNumbers: true,
  cursorBlinking: true,
  cursorStyle: 'line',
  suggest: true,
  emmet: true,
  minimap: false,
  stickyScroll: true,
};

const flag = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
const count = (value: unknown, fallback: number) =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 16 ? value : fallback;

export function useEditorOptions(): EditorOptions {
  const rulers = useSettingValue('editor.rulers');
  const whitespace = useSettingValue('editor.renderWhitespace');
  return {
    autoClose: useSettingValue('editor.autoClosingBrackets') !== 'never',
    wordWrap: useSettingValue(WORD_WRAP_KEY) === 'on',
    rulers: Array.isArray(rulers) ? rulers.filter((r): r is number => typeof r === 'number' && r > 0) : [],
    indentGuides: flag(useSettingValue('editor.guides.indentation'), true),
    whitespace: whitespace === 'all' || whitespace === 'trailing' ? whitespace : 'none',
    tabSize: count(useSettingValue('editor.tabSize'), 2),
    insertSpaces: flag(useSettingValue('editor.insertSpaces'), true),
    detectIndentation: flag(useSettingValue('editor.detectIndentation'), true),
    lineNumbers: useSettingValue('editor.lineNumbers') !== 'off',
    cursorBlinking: useSettingValue('editor.cursorBlinking') !== 'solid',
    cursorStyle: useSettingValue('editor.cursorStyle') === 'block' ? 'block' : 'line',
    suggest: flag(useSettingValue('editor.quickSuggestions'), true),
    emmet: flag(useSettingValue('emmet.enabled'), true),
    minimap: flag(useSettingValue(MINIMAP_KEY), false),
    stickyScroll: flag(useSettingValue(STICKY_SCROLL_KEY), true),
  };
}

/**
 * The indentation the file already uses: tabs when most indented lines start with one, else the smallest step
 * between the spaces of consecutive lines. Null for a file with too little indentation to tell.
 */
export function detectIndent(doc: Text): { tabs: boolean; size: number } | null {
  let tabs = 0;
  let spaced = 0;
  const steps = new Map<number, number>();
  let previous = 0;
  const lines = Math.min(doc.lines, 2000);
  for (let n = 1; n <= lines; n++) {
    const text = doc.line(n).text;
    if (!text.trim()) continue;
    if (text.startsWith('\t')) {
      tabs += 1;
      continue;
    }
    const spaces = text.length - text.trimStart().length;
    if (spaces > 0) spaced += 1;
    const step = Math.abs(spaces - previous);
    if (step >= 2 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1);
    previous = spaces;
  }
  if (tabs + spaced < 3) return null;
  if (tabs > spaced) return { tabs: true, size: 0 };
  const best = [...steps].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  return best ? { tabs: false, size: best[0] } : null;
}

/** The indentation for a file: `.editorconfig` first, then what the file uses, then the settings. */
export function indentationOf(
  options: EditorOptions,
  config: EditorConfig | null,
  doc: Text,
): { tabs: boolean; size: number } {
  const size = config?.indentSize ?? config?.tabWidth ?? null;
  if (config?.indentStyle) return { tabs: config.indentStyle === 'tab', size: size ?? options.tabSize };
  const found = options.detectIndentation ? detectIndent(doc) : null;
  if (found) return { tabs: found.tabs, size: found.tabs ? (size ?? options.tabSize) : found.size };
  return { tabs: !options.insertSpaces, size: size ?? options.tabSize };
}

/** Vertical lines at the rulers' columns, drawn behind the text (the code font is monospace). */
function rulers(columns: number[]): Extension {
  if (columns.length === 0) return [];
  const image = columns
    .map(
      (c) =>
        `linear-gradient(to right, transparent calc(${c}ch + 6px), var(--color-border) calc(${c}ch + 6px), var(--color-border) calc(${c}ch + 7px), transparent calc(${c}ch + 7px))`,
    )
    .join(', ');
  return EditorView.theme({ '.cm-content': { backgroundImage: image } });
}

/** The extensions of the options, for a compartment: changed at once when a setting changes. */
export function optionExtensions(
  options: EditorOptions,
  indent: { tabs: boolean; size: number },
  readOnly: boolean,
): Extension {
  return [
    options.lineNumbers ? lineNumbers() : [],
    drawSelection({ cursorBlinkRate: options.cursorBlinking ? 1200 : 0 }),
    options.cursorStyle === 'block'
      ? EditorView.theme({
          '.cm-cursor, .cm-dropCursor': {
            borderLeftWidth: '0.6em',
            borderLeftColor: 'color-mix(in srgb, var(--color-accent) 55%, transparent)',
          },
        })
      : [],
    options.wordWrap ? EditorView.lineWrapping : [],
    rulers(options.rulers),
    options.indentGuides
      ? indentationMarkers({
          markerType: 'codeOnly',
          colors: {
            light: 'var(--color-border)',
            dark: 'var(--color-border)',
            activeLight: 'var(--color-border-strong)',
            activeDark: 'var(--color-border-strong)',
          },
        })
      : [],
    options.whitespace === 'all' ? highlightWhitespace() : [],
    options.whitespace === 'trailing' ? highlightTrailingWhitespace() : [],
    EditorState.tabSize.of(indent.tabs ? indent.size || options.tabSize : indent.size),
    indentUnit.of(indent.tabs ? '\t' : ' '.repeat(indent.size)),
    readOnly || !options.autoClose ? [] : [closeBrackets(), keymap.of(closeBracketsKeymap)],
    readOnly ? [] : autocompletion({ activateOnTyping: options.suggest }),
  ];
}

// `.editorconfig` read once per file, again after the window comes back (it may have changed meanwhile).
const configs = new Map<string, Promise<EditorConfig | null>>();
window.addEventListener('focus', () => configs.clear());

export function editorConfigOf(projectId: string, path: string): Promise<EditorConfig | null> {
  const key = `${projectId}:${path}`;
  let config = configs.get(key);
  if (!config) {
    config = api.editorConfig(projectId, path).catch(logFailure('Couldn’t read .editorconfig', null));
    configs.set(key, config);
  }
  return config;
}

export function useEditorConfig(projectId: string, path: string | null): EditorConfig | null {
  const [config, setConfig] = useState<{ path: string; value: EditorConfig | null } | null>(null);
  useEffect(() => {
    if (!path) return undefined;
    let live = true;
    void editorConfigOf(projectId, path).then((value) => live && setConfig({ path, value }));
    return () => {
      live = false;
    };
  }, [projectId, path]);
  return config?.path === path ? config.value : null;
}
