import { PlayIcon, SparkleIcon } from '@getnothing/icons';
import { useState } from 'react';

import { queueAsk } from '@/lib/design/asks';
import { variantsPrompt } from '@/lib/design/prompts';
import type { DesignServerConfig, ServerStatus } from '@/lib/design/types';

import { MarkdownEditor } from '../MarkdownEditor';
import { Button } from '../ui';
import { CommandField } from './ServerBar';

/**
 * A page with no frame yet: start the app's dev server (the command guessed from its scripts, editable), and ask an
 * agent of the session for three variants of a surface, written as real pages and put on this canvas. The frame tool
 * (F) stays in the toolbar below for adding a route by hand.
 */
export function EmptyCanvas({
  projectId,
  root,
  server,
  config,
  onStart,
  onSaveConfig,
}: {
  projectId: string;
  root: string;
  server: ServerStatus | null;
  config: DesignServerConfig | null;
  onStart: () => void;
  onSaveConfig: (config: DesignServerConfig) => void;
}) {
  const [subject, setSubject] = useState('');
  const state = server?.state ?? 'stopped';
  const running = state === 'running';
  const ask = () => {
    const text = subject.trim();
    if (!text) return;
    queueAsk({ projectId, folder: root, prompt: variantsPrompt(text), title: 'Variants' });
    setSubject('');
  };
  return (
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center p-6">
      <div
        data-canvas-ui
        className="pointer-events-auto flex w-full max-w-[440px] flex-col rounded-plate bg-panel text-[13px] shadow-[inset_0_0_0_1px_var(--color-border),0_12px_32px_rgb(0_0_0/0.12)]"
        onPointerDown={(e) => e.stopPropagation()}
      >
        <section className="flex flex-col gap-2 p-4">
          <h2 className="font-medium">{running ? 'The dev server is running' : 'Start the dev server'}</h2>
          <p className="text-muted">
            {running
              ? `Frames show its pages live${server?.upstream ? ` from ${server.upstream}` : ''}. Press F and click to add one.`
              : 'Frames show your app’s own pages, live: AVA runs its dev server in a terminal of this session.'}
          </p>
          {!running && (
            <div className="flex items-center gap-2">
              <div className="flex min-w-0 flex-1 rounded-control bg-plate-2 shadow-[inset_0_0_0_1px_var(--color-border)]">
                <CommandField config={config} onSave={onSaveConfig} className="w-full" />
              </div>
              <Button variant="primary" disabled={!config?.command || state === 'starting'} onClick={onStart}>
                <PlayIcon variant="fill" />
                {state === 'starting' ? 'Starting…' : 'Start'}
              </Button>
            </div>
          )}
        </section>
        <div className="h-px bg-border" />
        <section className="flex flex-col gap-2 p-4">
          <h2 className="font-medium">Ask an agent for 3 variants of…</h2>
          <div className="min-h-16 rounded-control bg-plate-2 px-2.5 py-1.5 shadow-[inset_0_0_0_1px_var(--color-border)] focus-within:shadow-[inset_0_0_0_1px_var(--color-accent)]">
            <MarkdownEditor
              label="What the variants are of"
              placeholder="the checkout page, on desktop and phone"
              value={subject}
              onChange={setSubject}
              onSubmit={ask}
            />
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] text-faint">Each variant becomes a real page, framed here.</span>
            <Button variant={running ? 'primary' : 'secondary'} disabled={!subject.trim()} onClick={ask}>
              <SparkleIcon />
              Ask
            </Button>
          </div>
        </section>
      </div>
    </div>
  );
}
