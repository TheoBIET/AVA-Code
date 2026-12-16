// How a diff shows, inline or side by side, and which text is "before" in either view.

import { getOriginalDoc, mergeViewSiblings } from '@codemirror/merge';
import type { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/** VS Code's name for it; side by side unless settings.json says `false`, as there. */
export const SIDE_BY_SIDE_KEY = 'diffEditor.renderSideBySide';

/** Under this, two columns of code show too little of each line: the diff goes inline. */
const MIN_WIDTH = 680;

export const fitsSideBySide = (width: number) => width >= MIN_WIDTH;

/** The text a diff's view compares with: the left side's, or the one an inline diff holds. */
export function originalOf(view: EditorView): Text {
  return mergeViewSiblings(view)?.a.state.doc ?? getOriginalDoc(view.state);
}
