import type { EditorView } from '@codemirror/view';
import { ArrowsInLineVerticalIcon, ArrowsOutLineVerticalIcon, RowsIcon, ColumnsIcon } from '@getnothing/icons';
import { useCallback, useState } from 'react';

import type { LineChange } from '@/lib/api';
import { useSettingValue } from '@/lib/appearance';
import { runCommand } from '@/lib/commands';
import { fitsSideBySide, SIDE_BY_SIDE_KEY } from '@/lib/diffLayout';
import { useEditorOptions } from '@/lib/editorOptions';

import { CodeEditor } from './CodeEditor';
import { SideBySideDiff } from './SideBySideDiff';
import { IconButton } from './ui';

/** How a diff shows: as settings.json asks (`diffEditor.renderSideBySide`), inline when its pane is too narrow. */
export function useDiffLayout() {
  const wanted = useSettingValue(SIDE_BY_SIDE_KEY) !== false;
  const [width, setWidth] = useState<number | null>(null);
  const [folded, setFolded] = useState(true);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return undefined;
    // Hidden (another tab of the project on screen) it is 0 wide: the layout stays, and the undo history with it.
    const read = () => element.clientWidth > 0 && setWidth(element.clientWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const narrow = width !== null && !fitsSideBySide(width);
  return { measure, ready: width !== null, wanted, narrow, sideBySide: wanted && !narrow, folded, setFolded };
}

export type DiffLayout = ReturnType<typeof useDiffLayout>;

/** The header's buttons: inline or side by side, and the unchanged lines folded or not. */
export function DiffLayoutButtons({ layout }: { layout: DiffLayout }) {
  const { wanted, narrow, sideBySide, folded, setFolded } = layout;
  let label = wanted ? 'Show the changes inline' : 'Show the changes side by side';
  if (wanted && narrow) label = 'Inline while the pane is too narrow for side by side: click to keep it inline';
  return (
    <>
      {sideBySide && (
        <IconButton
          label={folded ? 'Show all the unchanged lines' : 'Fold the unchanged lines'}
          onClick={() => setFolded(!folded)}
        >
          {folded ? <ArrowsOutLineVerticalIcon /> : <ArrowsInLineVerticalIcon />}
        </IconButton>
      )}
      <IconButton label={label} onClick={() => runCommand('toggleDiffSideBySide')}>
        {wanted ? <RowsIcon /> : <ColumnsIcon />}
      </IconButton>
    </>
  );
}

/** A diff in the layout chosen: `text` against `original`. */
export function DiffPane({
  layout,
  path,
  originalPath,
  original,
  text,
  readOnly,
  controls,
  onChunk,
  onChange,
  onSelect,
  onReady,
}: {
  layout: DiffLayout;
  path: string;
  originalPath?: string;
  original: string;
  text: string;
  readOnly: boolean;
  controls: 'stage' | 'unstage' | 'revert' | 'none';
  onChunk?: (view: EditorView, change: LineChange) => void;
  onChange: (text: string) => void;
  onSelect?: (view: EditorView) => void;
  onReady?: (view: EditorView | null) => void;
}) {
  const options = useEditorOptions();
  // Another original: the inline view is made again, the side by side one follows.
  const [made, setMade] = useState({ original, version: 0 });
  if (made.original !== original) setMade({ original, version: made.version + 1 });
  return (
    <div ref={layout.measure} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {layout.ready && layout.sideBySide && (
        <SideBySideDiff
          path={path}
          originalPath={originalPath}
          original={original}
          text={text}
          readOnly={readOnly}
          controls={controls}
          folded={layout.folded}
          options={options}
          onChunk={onChunk}
          onChange={onChange}
          onSelect={onSelect}
          onReady={onReady}
        />
      )}
      {layout.ready && !layout.sideBySide && (
        <CodeEditor
          key={made.version}
          path={path}
          text={text}
          original={original}
          readOnly={readOnly}
          controls={controls}
          options={options}
          onChunk={onChunk}
          reveal={null}
          onChange={onChange}
          onCursor={() => {}}
          onReady={onReady}
          onSelect={onSelect}
        />
      )}
    </div>
  );
}
