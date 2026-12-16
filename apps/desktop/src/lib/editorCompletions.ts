import { acceptCompletion, selectedCompletion } from '@codemirror/autocomplete';
import { EditorState, type Extension, Prec } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';

import { languageIdOf } from './editorCommands';
import { emmetSource } from './emmet';
import { overtyped } from './snippetMatch';
import { snippetSource } from './snippets';

const theme = EditorView.baseTheme({
  // The editor's tooltips clip their content to their rounded corners: the list's would hide the preview beside it.
  '.cm-tooltip.cm-tooltip-autocomplete': { overflow: 'visible' },
  '.cm-tooltip.cm-tooltip-autocomplete > ul': { borderRadius: '8px' },
  '.cm-tooltip.cm-completionInfo': { padding: '6px 10px' },
  '.cm-completionIcon-snippet:after': { content: "'❏'" },
  '.cm-completionIcon-emmet:after': { content: "'›'" },
  '.cm-snippet-preview': {
    margin: '0',
    maxWidth: '420px',
    overflow: 'hidden',
    fontFamily: 'var(--font-mono)',
    fontSize: '11.5px',
    lineHeight: '1.5',
    whiteSpace: 'pre',
  },
});

/**
 * The user's snippets and Emmet's abbreviations in a file's completions, beside the language's and its server's. Tab
 * takes them as Enter does, before any ghost text: put this ahead of `ghostText`.
 */
export function writingCompletions(path: string, emmetOn: () => boolean): Extension {
  const language = languageIdOf(path);
  const emmet = emmetSource(language, emmetOn);
  const data = [{ autocomplete: snippetSource(path, language) }, ...(emmet ? [{ autocomplete: emmet }] : [])];
  return [
    overtyped,
    EditorState.languageData.of(() => data),
    theme,
    Prec.highest(
      keymap.of([
        {
          key: 'Tab',
          run: (view) => {
            const type = selectedCompletion(view.state)?.type;
            return (type === 'emmet' || type === 'snippet') && acceptCompletion(view);
          },
        },
      ]),
    ),
  ];
}

/** Tab takes any other completion too, as in VS Code, unless ghost text is there: put this after `ghostText`. */
export const tabTakesCompletion = Prec.highest(keymap.of([{ key: 'Tab', run: acceptCompletion }]));
