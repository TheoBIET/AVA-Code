import { ArrowRightIcon, CheckSquareIcon, XIcon } from '@getnothing/icons';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { Task } from '@/lib/api';
import { useMediaUrl } from '@/lib/design/media';
import type { Proof } from '@/lib/design/types';
import { trapTab } from '@/lib/focusTrap';

import { Button, IconButton, Select } from '../ui';

type Natural = { width: number; height: number };

/** One side of the pair, drawn at `scale` of its pixel size, or what keeps it from showing. */
function Side({
  title,
  url,
  scale,
  onSize,
  missing,
}: {
  title: string;
  url: string | null | undefined;
  scale: number;
  onSize: (size: Natural) => void;
  missing: string;
}) {
  const [size, setSize] = useState<Natural | null>(null);
  return (
    <figure className="flex min-w-0 flex-1 flex-col gap-2">
      <figcaption className="text-[12px] font-medium text-muted">{title}</figcaption>
      <div className="grid min-h-40 place-items-center overflow-hidden rounded-control bg-plate-2 p-3">
        {url ? (
          <img
            src={url}
            alt={title}
            className="block max-w-none"
            style={size ? { width: size.width * scale, height: size.height * scale } : { visibility: 'hidden' }}
            onLoad={(e) => {
              const next = { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight };
              setSize(next);
              onSize(next);
            }}
          />
        ) : (
          <span className="text-[12px] text-faint">{url === undefined ? 'Loading…' : missing}</span>
        )}
      </div>
    </figure>
  );
}

/**
 * A before/after proof: the two captures side by side at the same scale (the larger one fits its column), what they
 * show, and the board task it is attached to, or a list to attach it to one (the task gets a comment naming both
 * captures). A dialog over the canvas, so glass like the app's other dialogs (DESIGN.md › Materials); the captures
 * themselves sit on opaque `plate-2` wells, so their colours are judged on a neutral ground, never through the frost.
 */
export function ProofView({
  projectId,
  root,
  proof,
  label,
  tasks,
  allTasks,
  taskKey,
  onAttach,
  onClose,
}: {
  projectId: string;
  root: string;
  proof: Proof;
  label: string;
  /** The project's open tasks, newest first. */
  tasks: Task[];
  /** Every task, to show the one the proof is attached to whatever its state. */
  allTasks: Task[];
  taskKey: (task: Task) => string;
  onAttach: (taskId: string) => void;
  onClose: () => void;
}) {
  const before = useMediaUrl(projectId, root, proof.before);
  const after = useMediaUrl(projectId, root, proof.after ?? null);
  const [sizes, setSizes] = useState<{ before?: Natural; after?: Natural }>({});
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 400, height: 400 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // Two columns around the arrow, each with its padding; at most 480 px high.
    const read = () => setRoom({ width: (el.clientWidth - 40 - 48) / 2 - 24, height: 480 });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  // One scale for both: the largest side of either fits, and nothing is drawn above its pixel size.
  const known = [sizes.before, sizes.after].filter((s): s is Natural => s !== undefined);
  const widest = Math.max(1, ...known.map((s) => s.width));
  const tallest = Math.max(1, ...known.map((s) => s.height));
  const scale = Math.min(1, Math.max(0.05, room.width) / widest, Math.max(0.05, room.height) / tallest);

  const task = proof.task ? allTasks.find((t) => t.id === proof.task) : undefined;
  const [choice, setChoice] = useState('');
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    document.addEventListener('keydown', escape, true);
    return () => document.removeEventListener('keydown', escape, true);
  }, [onClose]);

  // The dialog takes the focus as it opens (the canvas's keys then stay out of it) and keeps Tab inside.
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => {
    dialog.current?.focus({ preventScroll: true });
  }, []);

  return (
    <div
      data-canvas-ui
      data-command-scope="designOverlay"
      className="absolute inset-0 z-40 grid animate-fade place-items-center bg-black/30 p-6 backdrop-blur-[4px]"
      onPointerDown={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={`Proof of ${label}`}
        tabIndex={-1}
        onKeyDown={(e) => trapTab(e, dialog.current)}
        className="glass relative flex max-h-full w-full max-w-[1100px] animate-sheet flex-col overflow-hidden rounded-sheet outline-none glass-strong"
      >
        <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border pr-2 pl-5">
          <h2 className="min-w-0 flex-1 truncate font-semibold" title={label}>
            Before and after <span className="font-normal text-muted">· {label}</span>
          </h2>
          <IconButton label="Close" onClick={onClose}>
            <XIcon />
          </IconButton>
        </div>
        <div ref={box} className="relative flex min-h-0 items-stretch gap-4 px-5 py-4">
          <Side
            title="Before"
            url={before}
            scale={scale}
            onSize={(s) => setSizes((x) => ({ ...x, before: s }))}
            missing="The before capture is missing."
          />
          <div aria-hidden className="grid place-items-center pt-6 text-faint">
            <ArrowRightIcon className="size-4" />
          </div>
          <Side
            title="After"
            url={proof.after ? after : null}
            scale={scale}
            onSize={(s) => setSizes((x) => ({ ...x, after: s }))}
            missing="Not captured yet: select the element and use Capture after."
          />
        </div>
        <div className="flex min-h-12 shrink-0 items-center gap-2 border-t border-border px-5 py-2 text-[13px]">
          <CheckSquareIcon className="size-4 shrink-0 text-faint" />
          {task ? (
            <p className="min-w-0 flex-1 truncate">
              Attached to <span className="font-mono text-[12px] text-muted">{taskKey(task)}</span> {task.title}
            </p>
          ) : (
            <>
              <span className="shrink-0 text-muted">Attach to a task</span>
              <Select
                aria-label="Task"
                value={choice}
                onChange={(e) => setChoice(e.target.value)}
                className="max-w-[420px] min-w-0 flex-1"
              >
                <option value="">Choose a task…</option>
                {tasks.map((t) => (
                  <option key={t.id} value={t.id}>
                    {taskKey(t)} · {t.title}
                  </option>
                ))}
              </Select>
              <Button disabled={!choice} onClick={() => onAttach(choice)}>
                Attach
              </Button>
            </>
          )}
          <span className="ml-auto shrink-0 text-[12px] text-faint">
            {proof.after ? 'Same element, same scale' : 'The task gets its comment once the after is captured'}
          </span>
        </div>
      </div>
    </div>
  );
}
