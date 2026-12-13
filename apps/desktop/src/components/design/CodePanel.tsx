import { CheckIcon, CopyIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { api } from '@/lib/api';
import type { CodeFormat } from '@/lib/design/types';

import { Tabs } from '../Tabs';
import { Button } from '../ui';

const FORMATS = [
  { id: 'react' as const, label: 'React' },
  { id: 'html' as const, label: 'HTML' },
];

function reason(e: unknown): string {
  if (typeof e === 'string') return e;
  return e instanceof Error ? e.message : String(e);
}

/** The code of the selected layer (React with Tailwind, or HTML), read again 300 ms after the design last changed. */
export function CodePanel({
  projectId,
  file,
  node,
  revision,
}: {
  projectId: string;
  file: string;
  /** The selected layer; null when none is. */
  node: string | null;
  revision: number;
}) {
  const [format, setFormat] = useState<CodeFormat>('react');
  const [code, setCode] = useState<{ key: string; text: string } | { key: string; error: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const key = `${projectId}\n${file}\n${node}\n${format}`;

  useEffect(() => {
    if (node === null) return;
    let live = true;
    const timer = setTimeout(() => {
      api.designCode(projectId, file, node, format).then(
        (text) => live && setCode({ key, text }),
        (e) => live && setCode({ key, error: reason(e) }),
      );
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [projectId, file, node, format, revision, key]);

  if (node === null) return <p className="p-3 text-[13px] text-muted">Select a layer</p>;
  const shown = code?.key === key ? code : null;
  const text = shown && 'text' in shown ? shown.text : '';
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 p-3">
      <div className="flex items-center justify-between gap-2">
        <Tabs label="Code format" value={format} options={FORMATS} onChange={setFormat} />
        <Button
          disabled={!text}
          onClick={() => {
            void navigator.clipboard.writeText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      {shown && 'error' in shown ? (
        <p className="text-[13px] text-danger">{shown.error}</p>
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto rounded-control bg-hover p-2 font-mono text-xs leading-5 whitespace-pre text-foreground select-text">
          {text}
        </pre>
      )}
    </div>
  );
}
