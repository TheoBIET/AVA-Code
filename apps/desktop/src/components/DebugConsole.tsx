import { CaretRightIcon, EraserIcon, XIcon } from '@getnothing/icons';
import { type PointerEvent, useEffect, useRef, useState } from 'react';

import { type ConsoleLine, clearConsole, evaluateInConsole, showConsole, useDebugPart } from '@/lib/debug';

import { VariableNode } from './DebugPanel';
import { IconButton } from './ui';

const HEIGHT_KEY = 'ava.debugConsole.height';

const TONES: Record<ConsoleLine['category'], string> = {
  stdout: 'text-foreground',
  stderr: 'text-danger',
  console: 'text-muted',
  important: 'text-warning',
  input: 'text-accent-text',
  result: 'text-foreground',
  error: 'text-danger',
};

/** Terminal colours are not drawn here: their escapes are taken out. */
// oxlint-disable-next-line no-control-regex -- ANSI escapes start with ESC
const stripAnsi = (text: string) => text.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, '');

/**
 * The Debug console, under the editor: the program's output and the adapter's, by category, and an input that
 * evaluates in the frame looked at (↑ and ↓ go through what was typed). Objects unfold.
 */
export function DebugConsole({ visible }: { visible: boolean }) {
  const open = useDebugPart((s) => s.consoleOpen);
  const lines = useDebugPart((s) => s.console);
  const status = useDebugPart((s) => s.status);
  const [height, setHeight] = useState(() => Number(localStorage.getItem(HEIGHT_KEY)) || 220);
  const [history, setHistory] = useState<string[]>([]);
  const [at, setAt] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [lines, open]);

  function resize(event: PointerEvent<HTMLDivElement>) {
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = event.clientY;
    const from = height;
    let last = from;
    const move = (e: globalThis.PointerEvent) => {
      last = Math.min(window.innerHeight - 160, Math.max(100, from + start - e.clientY));
      setHeight(last);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      document.body.style.cursor = '';
      localStorage.setItem(HEIGHT_KEY, String(last));
    };
    document.body.style.cursor = 'row-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }

  if (!visible || !open) return null;
  return (
    <section
      aria-label="Debug console"
      className="relative mt-2 flex shrink-0 flex-col overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]"
      style={{ height }}
    >
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the Debug console"
        onPointerDown={resize}
        className="absolute inset-x-0 top-0 z-10 h-1.5 cursor-row-resize hover:bg-accent/40"
      />
      <div className="flex h-8 shrink-0 items-center gap-1 pr-1.5 pl-3 shadow-[inset_0_-1px_0_var(--color-border)]">
        <span className="text-xs font-medium">Debug console</span>
        {status !== 'idle' && (
          <span className="text-[11px] text-faint">{status === 'stopped' ? 'paused' : status}</span>
        )}
        <span className="ml-auto flex items-center">
          <IconButton label="Clear the console" size="sm" onClick={clearConsole}>
            <EraserIcon className="size-3.5" />
          </IconButton>
          <IconButton label="Hide the Debug console" size="sm" onClick={() => showConsole(false)}>
            <XIcon className="size-3.5" />
          </IconButton>
        </span>
      </div>
      <div
        ref={list}
        role="log"
        aria-live="polite"
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
        }}
        className="min-h-0 flex-1 overflow-auto px-3 py-1.5 font-mono text-[12px] leading-[18px]"
      >
        {lines.length === 0 && <p className="text-faint">The program's output and what you evaluate show here.</p>}
        {lines.map((line) =>
          line.ref > 0 ? (
            <div key={line.id} role="tree" className="-ml-2">
              <VariableNode
                name={stripAnsi(line.text).trim() || 'Object'}
                value=""
                reference={line.ref}
                depth={0}
                scope
              />
            </div>
          ) : (
            <pre
              key={line.id}
              className={`break-words whitespace-pre-wrap ${TONES[line.category]} ${line.category === 'input' ? 'mt-1' : ''}`}
            >
              {line.category === 'input' && (
                <CaretRightIcon aria-hidden className="mr-1 inline size-3 align-[-1px] text-faint" />
              )}
              {stripAnsi(line.text).replace(/\n$/, '')}
            </pre>
          ),
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center gap-1.5 px-3 shadow-[inset_0_1px_0_var(--color-border)]">
        <CaretRightIcon aria-hidden className="size-3.5 shrink-0 text-accent-text" />
        <input
          aria-label="Evaluate an expression"
          placeholder={
            status === 'stopped'
              ? 'Evaluate in the selected frame'
              : 'Evaluate (pause the program first for its variables)'
          }
          disabled={status === 'idle'}
          spellCheck={false}
          onKeyDown={(e) => {
            const input = e.currentTarget;
            if (e.key === 'Enter') {
              const text = input.value;
              if (!text.trim()) return;
              setHistory((h) => [...h.filter((x) => x !== text), text].slice(-100));
              setAt(null);
              input.value = '';
              stick.current = true;
              void evaluateInConsole(text);
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              if (history.length === 0) return;
              e.preventDefault();
              const up = e.key === 'ArrowUp';
              let next: number | null = at === null ? null : at + (up ? -1 : 1);
              if (at === null && up) next = history.length - 1;
              if (next === null || next >= history.length) {
                setAt(null);
                input.value = '';
              } else {
                const i = Math.max(0, next);
                setAt(i);
                input.value = history[i] ?? '';
              }
            }
          }}
          className="h-7 min-w-0 flex-1 bg-transparent font-mono text-[12px] outline-none placeholder:text-faint disabled:opacity-60"
        />
      </div>
    </section>
  );
}
