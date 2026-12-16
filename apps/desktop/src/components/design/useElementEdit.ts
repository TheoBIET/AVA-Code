import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '@/lib/api';
import type { ElementFacts, ElementLook } from '@/lib/design/protocol';
import { classEdits, scopeName } from '@/lib/design/styling';
import type { Frame, SourcePlace } from '@/lib/design/types';

import { liveFrame, useLiveFrames } from './useFrameBridge';

/** One change of the panel: what it is called, how it shows at once, and the Tailwind classes that say it. */
export type LookChange = { label: string; style: Record<string, string>; utilities: string[] };

export type ElementEdit = {
  look: ElementLook | null;
  /** Null while it is looked for. */
  places: SourcePlace[] | null;
  /** The one changes are written in: the only one found, else the one the user chose. */
  place: SourcePlace | null;
  choose: (index: number) => void;
  /** What the last change came to. */
  note: { text: string; bad: boolean } | null;
  change: (change: LookChange) => void;
  /** Shows a change without writing it (a number being dragged); null takes it back. */
  preview: (style: Record<string, string> | null) => void;
  setText: (text: string) => void;
};

function message(e: unknown): string {
  if (typeof e === 'string') return e;
  return e instanceof Error ? e.message : 'It could not be written.';
}

/**
 * Changing the selected element by hand. The page tells how it looks (`inspect`), the project's code where it is
 * written; a change shows in the page at once (`preview`), is written in the code at the size the frame shows, and the
 * preview goes once the page has it from its code (`keep`).
 */
export function useElementEdit(projectId: string, root: string, frame: Frame, facts: ElementFacts): ElementEdit {
  const [look, setLook] = useState<ElementLook | null>(null);
  const [places, setPlaces] = useState<SourcePlace[] | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  const [note, setNote] = useState<ElementEdit['note']>(null);
  const live = useLiveFrames();
  const place = (chosen === null ? null : places?.[chosen]) ?? null;

  // What the next write starts from: several may follow before the page has the first.
  const now = useRef<{ look: ElementLook | null; place: SourcePlace | null }>({ look: null, place: null });
  const asked = useRef(0);
  const queue = useRef(Promise.resolve());
  const names = [facts.component, ...facts.owners].filter((n) => n !== null).join('\n');

  const find = useCallback(
    async (seen: ElementLook) => {
      const turn = ++asked.current;
      const picked = { trail: seen.trail, names: names ? names.split('\n') : [], text: seen.text, root: seen.rootOf };
      const found = await api.designSourceFind(projectId, root, picked).catch(() => []);
      if (turn !== asked.current) return;
      // Found again after a change, the place chosen stays so.
      const was = now.current.place;
      const same = was ? found.findIndex((p) => p.file === was.file && p.start === was.start) : -1;
      const kept = same >= 0 ? same : null;
      const at = found.length === 1 ? 0 : kept;
      setPlaces(found);
      setChosen(at);
      now.current = { look: seen, place: at === null ? null : (found[at] ?? null) };
    },
    [projectId, root, names],
  );

  const { path } = facts;
  useEffect(() => {
    const bridge = liveFrame(root, frame.id);
    if (!bridge) return;
    const off = bridge.on((m) => {
      if (m.type === 'inspected' && m.path === path) {
        setLook(m.look);
        if (m.look) void find(m.look);
      } else if (m.type === 'kept' && !m.took) {
        setNote({ text: 'Written in the code, but something else in the page decides it.', bad: true });
      }
    });
    bridge.send({ type: 'inspect', path });
    return () => {
      off();
      bridge.send({ type: 'preview', style: null });
    };
  }, [root, frame.id, path, live, find]);

  const preview = useCallback(
    (style: Record<string, string> | null) => liveFrame(root, frame.id)?.send({ type: 'preview', style }),
    [root, frame.id],
  );

  const later = (write: () => Promise<void>) => {
    queue.current = queue.current.then(write).catch((e: unknown) => {
      preview(null);
      setNote({ text: message(e), bad: true });
    });
  };

  const change = ({ label, style, utilities }: LookChange) => {
    preview(style);
    setNote(null);
    later(async () => {
      const at = now.current;
      if (!at.look || !at.place) return;
      const edit = classEdits(utilities, at.look, frame.width, at.look.theme);
      if (edit.add.length === 0 && edit.remove.length === 0) return preview(null);
      const done = await api.designSourceWrite(projectId, root, at.place, label, {
        kind: 'classes',
        edit: { remove: edit.remove, add: edit.add },
      });
      const without = (all: string[]) => all.filter((c) => !edit.remove.includes(c));
      now.current = {
        place: { ...at.place, hash: done.hash, classes: done.classes },
        look: {
          ...at.look,
          classes: [...without(at.look.classes), ...edit.add],
          active: [...without(at.look.active), ...edit.add],
        },
      };
      liveFrame(root, frame.id)?.send({ type: 'keep', classes: edit.add });
      setNote({ text: `${edit.add.join(' ')} · ${scopeName(edit.scope)}`, bad: false });
    });
  };

  const setText = (text: string) => {
    setNote(null);
    later(async () => {
      const at = now.current.place;
      if (!at?.text) return;
      const done = await api.designSourceWrite(projectId, root, at.text, 'Change the text', { kind: 'text', text });
      const written = { ...at.text, hash: done.hash, value: text };
      const hash = at.text.file === at.file ? done.hash : at.hash;
      now.current = { ...now.current, place: { ...at, hash, text: written } };
      setNote({ text: `Written in ${at.text.file}`, bad: false });
    });
  };

  const choose = (index: number) => {
    setChosen(index);
    now.current = { ...now.current, place: places?.[index] ?? null };
  };

  return { look, places, place, choose, note, change, preview, setText };
}
