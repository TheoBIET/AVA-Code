import { type CSSProperties, useEffect, useRef } from 'react';

import { editedName, MAX_NAME } from '@/lib/design/layers';

/**
 * A name edited in place, on the canvas (a frame's title, a section's label) or in the layers panel: it opens with the
 * name selected; Enter or a click away saves, Escape cancels. `onDone` gets the text, or null when cancelled or
 * unchanged. Its keys
 * stay its own: the canvas's (V, Delete, the arrows) do not run while it has the focus.
 */
export function RenameField({
  initial,
  onDone,
  label = 'Name',
  className = '',
  style,
}: {
  initial: string;
  onDone: (value: string | null) => void;
  label?: string;
  className?: string;
  style?: CSSProperties;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  // The name it opened with: what an unchanged field is compared to, whatever the name became since.
  const opened = useRef(initial);
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }, []);
  const finish = (value: string | null) => {
    if (done.current) return;
    done.current = true;
    // Left as it opened: nothing to keep (an agent may have renamed it meanwhile).
    onDone(editedName(value, opened.current));
  };
  return (
    <input
      ref={ref}
      aria-label={label}
      defaultValue={initial}
      // Characters, as Rust counts them, are checked when it is saved; this keeps typing in bounds.
      maxLength={MAX_NAME * 2}
      spellCheck={false}
      autoComplete="off"
      data-canvas-ui
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(e.currentTarget.value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish(null);
        }
      }}
      onKeyUp={(e) => e.stopPropagation()}
      onBlur={(e) => finish(e.currentTarget.value)}
      className={`min-w-0 rounded-[5px] bg-panel px-1 text-foreground shadow-[inset_0_0_0_1px_var(--color-accent),0_0_0_3px_color-mix(in_oklab,var(--color-accent)_22%,transparent)] outline-none ${className}`}
      style={style}
    />
  );
}
