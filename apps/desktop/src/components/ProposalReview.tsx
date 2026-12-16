import { acceptChunk, type Chunk, getChunks, getOriginalDoc, rejectChunk } from '@codemirror/merge';
import { type EditorState, type Extension, Prec, RangeSetBuilder, StateField, type Text } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, keymap, WidgetType } from '@codemirror/view';
import { IconProvider } from '@getnothing/icons';
import { createRoot, type Root } from 'react-dom/client';

import { shortcutLabel } from '@/lib/commands';
import { ICON_DEFAULTS } from '@/lib/icons';

import { AgentMark } from './AgentMark';
import { Button } from './ui';

/**
 * An agent's proposed edit, reviewed in the file itself: the editor holds the proposal over the file as it is (a
 * unified diff), and under each change a small bar asks to accept or reject it (⌘↵, ⌘⌫ for the change at the
 * cursor). Once every change is answered, `onSettled` gets the text to keep, or null when all of it was rejected.
 */
export function proposalReview({
  agent,
  original,
  onSettled,
}: {
  /** Who proposes it, as the bar names it. */
  agent: string;
  /** The file as it was when the proposal came: all of it rejected gives this text back. */
  original: string;
  onSettled: (contents: string | null) => void;
}): Extension {
  // Called after each answer: the proposal is settled when no change is left.
  const settle = (view: EditorView) => {
    if (getChunks(view.state)?.chunks.length) return;
    const text = view.state.doc.toString();
    onSettled(text === original ? null : text);
  };
  const answer = (view: EditorView, how: 'accept' | 'reject', pos?: number) => {
    const done = how === 'accept' ? acceptChunk(view, pos) : rejectChunk(view, pos);
    if (!done) return false;
    // The merge view counts its changes again in the same update: read them once it is applied.
    queueMicrotask(() => settle(view));
    return true;
  };
  /** The change at the cursor, else the next one, else the first: what the keys answer. */
  const current = (view: EditorView) => {
    const chunks = getChunks(view.state)?.chunks ?? [];
    const head = view.state.selection.main.head;
    const chunk =
      chunks.find((c) => head >= c.fromB && head <= c.toB) ?? chunks.find((c) => c.fromB >= head) ?? chunks[0];
    return chunk?.fromB;
  };

  const bars = StateField.define<DecorationSet>({
    create: (state) => barsOf(state, agent, answer),
    // An edit, or an answer (it moves the original): the changes are counted again.
    update: (value, tr) => (tr.docChanged || tr.effects.length > 0 ? barsOf(tr.state, agent, answer) : value),
    provide: (field) => EditorView.decorations.from(field),
  });

  return [
    bars,
    Prec.highest(
      keymap.of([
        { key: 'Mod-Enter', run: (view) => answer(view, 'accept', current(view)) },
        { key: 'Mod-Backspace', run: (view) => answer(view, 'reject', current(view)) },
      ]),
    ),
  ];
}

type Answer = (view: EditorView, how: 'accept' | 'reject', pos?: number) => boolean;

/** A bar under each change: after its last line, or where the removed lines were. */
function barsOf(state: EditorState, agent: string, answer: Answer): DecorationSet {
  const chunks = getChunks(state)?.chunks ?? [];
  const original = getOriginalDoc(state);
  const builder = new RangeSetBuilder<Decoration>();
  chunks.forEach((chunk, at) => {
    const added = lineCount(state.doc, chunk.fromB, chunk.toB);
    const removed = lineCount(original, chunk.fromA, chunk.toA);
    const pos = chunk.toB > chunk.fromB ? state.doc.lineAt(chunk.toB - 1).to : chunk.fromB;
    builder.add(
      pos,
      pos,
      Decoration.widget({
        widget: new BarWidget(chunk, added, removed, at, chunks.length, agent, answer),
        block: true,
        side: 1,
      }),
    );
  });
  return builder.finish();
}

/** The lines a span covers: a span that ends at a line's start does not take that line. */
function lineCount(doc: Text, from: number, to: number): number {
  if (to <= from) return 0;
  return doc.lineAt(Math.max(from, to - 1)).number - doc.lineAt(from).number + 1;
}

class BarWidget extends WidgetType {
  private root: Root | null = null;

  constructor(
    readonly chunk: Chunk,
    readonly added: number,
    readonly removed: number,
    readonly at: number,
    readonly total: number,
    readonly agent: string,
    readonly answer: Answer,
  ) {
    super();
  }

  eq(other: BarWidget) {
    return (
      other.chunk.fromB === this.chunk.fromB &&
      other.added === this.added &&
      other.removed === this.removed &&
      other.at === this.at &&
      other.total === this.total
    );
  }

  toDOM(view: EditorView) {
    const host = document.createElement('div');
    host.className = 'cm-proposalBar';
    this.root = createRoot(host);
    // A root of its own: the app's icon defaults do not reach it.
    this.root.render(
      <IconProvider {...ICON_DEFAULTS}>
        <ProposalBar
          agent={this.agent}
          added={this.added}
          removed={this.removed}
          at={this.at}
          total={this.total}
          onAnswer={(how) => this.answer(view, how, this.chunk.fromB)}
        />
      </IconProvider>,
    );
    return host;
  }

  destroy() {
    const root = this.root;
    this.root = null;
    // Not while CodeMirror is updating the view: React unmounts on its own turn.
    setTimeout(() => root?.unmount());
  }

  ignoreEvent() {
    return true;
  }
}

function ProposalBar({
  agent,
  added,
  removed,
  at,
  total,
  onAnswer,
}: {
  agent: string;
  added: number;
  removed: number;
  at: number;
  total: number;
  onAnswer: (how: 'accept' | 'reject') => void;
}) {
  const lines = (n: number) => (n === 1 ? 'a line' : `${n} lines`);
  let what = `${agent} wants to change this`;
  if (removed === 0) what = `${agent} wants to add ${lines(added)} here`;
  else if (added === 0) what = `${agent} wants to remove ${lines(removed)} here`;
  // Buttons answer on click; the mouse never moves the editor's cursor.
  const keep = (e: React.MouseEvent) => e.preventDefault();
  return (
    <div className="flex py-1">
      <div
        role="group"
        aria-label={what}
        className="flex w-fit animate-lift items-center gap-2.5 rounded-[10px] bg-plate-2 py-[5px] pr-1.5 pl-2 font-sans text-[12.5px] text-foreground shadow-[inset_0_0_0_1px_var(--color-border-strong),0_6px_16px_-10px_var(--ava-glass-depth)]"
      >
        <AgentMark
          kind="claude"
          state="waiting"
          size={18}
          ring="var(--color-plate-2)"
          title={`${agent} waits for you`}
        />
        <span>{what}</span>
        <span className="num text-faint">
          {added > 0 && `+${added}`}
          {added > 0 && removed > 0 && ' '}
          {removed > 0 && `−${removed}`}
          {total > 1 && ` · ${at + 1} of ${total}`}
        </span>
        <Button variant="ghost" className="h-6 px-2" onMouseDown={keep} onClick={() => onAnswer('reject')}>
          Reject <kbd className="font-sans text-[11px] text-faint">{shortcutLabel('mod+backspace')}</kbd>
        </Button>
        <Button variant="primary" className="h-6 px-2" onMouseDown={keep} onClick={() => onAnswer('accept')}>
          Accept <kbd className="font-sans text-[11px] opacity-75">{shortcutLabel('mod+enter')}</kbd>
        </Button>
      </div>
    </div>
  );
}
