import { PlusIcon, XIcon } from '@getnothing/icons';
import { useState } from 'react';

import { own } from '@/lib/design/own';
import type { Change, Mode, RepoTokens, Tokens } from '@/lib/design/types';

import { IconButton, Input } from '../ui';
import { TextField } from './props/Fields';

/** What a token's swatch shows: its value when it reads as a colour, else nothing. */
function Swatch({ value }: { value: string | undefined }) {
  return (
    <span
      aria-hidden="true"
      className="size-4 shrink-0 rounded-[4px] border border-border-strong"
      style={{ background: value && !value.includes('var(') ? value : 'transparent' }}
    />
  );
}

/**
 * The design's tokens, light and dark side by side. The repository's own (its CSS files, listed on top) are read-only;
 * the design file's are editable: name, both values, add, delete. "Theme files" picks which CSS files the repository's
 * theme is read from.
 */
export function TokensPanel({
  tokens,
  themeFiles,
  repo,
  readOnly,
  apply,
}: {
  tokens: Tokens;
  themeFiles: string[];
  repo: RepoTokens | null;
  readOnly: boolean;
  apply: (label: string, changes: Change[]) => Promise<boolean>;
}) {
  const [filter, setFilter] = useState('');
  const [editingFiles, setEditingFiles] = useState(false);
  const [newName, setNewName] = useState('');
  const [newFile, setNewFile] = useState('');

  const inRepo = (name: string) => !!repo && (name in repo.light || name in repo.dark);
  const repoNames = repo ? [...new Set([...Object.keys(repo.light), ...Object.keys(repo.dark)])].sort() : [];
  const fileNames = [...new Set([...Object.keys(tokens.light), ...Object.keys(tokens.dark)])]
    .filter((n) => !inRepo(n))
    .sort();
  const matches = (n: string) => n.toLowerCase().includes(filter.trim().toLowerCase());
  const setToken = (mode: Mode, name: string, value: string | null): Change => ({ op: 'setToken', mode, name, value });

  const addToken = () => {
    const name = newName.trim().replace(/^--/, '');
    if (!name) return;
    setNewName('');
    void apply('Add a token', [setToken('light', name, '#000000')]);
  };
  const setFiles = (files: string[]) => void apply('Change theme files', [{ op: 'setThemeFiles', files }]);
  const addFile = () => {
    const f = newFile.trim();
    if (!f || themeFiles.includes(f)) return;
    setNewFile('');
    setFiles([...themeFiles, f]);
  };

  return (
    <div className="flex flex-col">
      <section className="flex flex-col gap-1.5 border-b border-border px-3 py-2.5">
        <div className="flex h-5 items-center justify-between">
          <h3 className="text-xs font-medium text-muted">Repository theme</h3>
          <button
            type="button"
            disabled={readOnly}
            onClick={() => setEditingFiles(!editingFiles)}
            className="text-xs text-accent-text disabled:opacity-40"
          >
            Theme files…
          </button>
        </div>
        {(repo?.files.length ?? 0) === 0 ? (
          <p className="text-xs text-faint">No theme file found in the repository.</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {repo?.files.map((f) => (
              <li key={f} className="truncate font-mono text-xs text-muted" title={f}>
                {f}
              </li>
            ))}
          </ul>
        )}
        {editingFiles && (
          <div className="flex flex-col gap-1 rounded-control bg-hover p-2">
            <p className="text-xs text-muted">CSS files, relative to the repository, to read the theme from.</p>
            {themeFiles.map((f) => (
              <div key={f} className="flex items-center gap-1">
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{f}</span>
                <IconButton label={`Remove ${f}`} size="sm" onClick={() => setFiles(themeFiles.filter((x) => x !== f))}>
                  <XIcon />
                </IconButton>
              </div>
            ))}
            <div className="flex items-center gap-1">
              <Input
                aria-label="Theme file"
                placeholder="src/styles/theme.css"
                value={newFile}
                onChange={(e) => setNewFile(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addFile()}
                className="h-7 min-w-0 flex-1 px-1.5 font-mono text-xs"
              />
              <IconButton label="Add the file" size="sm" onClick={addFile}>
                <PlusIcon />
              </IconButton>
            </div>
          </div>
        )}
      </section>
      <div className="px-3 pt-2.5">
        <Input
          aria-label="Filter tokens"
          placeholder="Filter tokens"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          className="h-7 w-full px-1.5"
        />
      </div>
      <section className="flex flex-col gap-1 px-3 py-2.5">
        {fileNames.filter(matches).map((name) => (
          <div key={name} className="flex flex-col gap-1 border-b border-border py-1.5">
            <div className="flex items-center gap-1">
              <TextField
                label={`Token name ${name}`}
                value={name}
                disabled={readOnly}
                mono
                onCommit={(next) => {
                  const to = next.trim().replace(/^--/, '');
                  if (!to || to === name) return;
                  void apply('Rename a token', [
                    ...(own(tokens.light, name) !== undefined
                      ? [setToken('light', to, own(tokens.light, name) ?? null)]
                      : []),
                    ...(own(tokens.dark, name) !== undefined
                      ? [setToken('dark', to, own(tokens.dark, name) ?? null)]
                      : []),
                    setToken('light', name, null),
                    setToken('dark', name, null),
                  ]);
                }}
              />
              <IconButton
                label={`Delete ${name}`}
                size="sm"
                disabled={readOnly}
                onClick={() =>
                  void apply('Delete a token', [setToken('light', name, null), setToken('dark', name, null)])
                }
              >
                <XIcon />
              </IconButton>
            </div>
            <div className="grid grid-cols-2 gap-1">
              {(['light', 'dark'] as const).map((mode) => (
                <div key={mode} className="flex min-w-0 items-center gap-1">
                  <Swatch value={own(tokens[mode], name) ?? own(tokens.light, name)} />
                  <TextField
                    label={`${name} ${mode}`}
                    value={own(tokens[mode], name) ?? ''}
                    placeholder={mode === 'dark' ? 'as light' : 'light'}
                    disabled={readOnly}
                    mono
                    onCommit={(v) => void apply('Change a token', [setToken(mode, name, v.trim() || null)])}
                  />
                </div>
              ))}
            </div>
          </div>
        ))}
        <div className="flex items-center gap-1 pt-1">
          <Input
            aria-label="New token name"
            placeholder="New token"
            disabled={readOnly}
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && addToken()}
            className="h-7 min-w-0 flex-1 px-1.5 font-mono text-xs"
          />
          <IconButton label="Add a token" size="sm" disabled={readOnly || !newName.trim()} onClick={addToken}>
            <PlusIcon />
          </IconButton>
        </div>
        {repoNames.filter(matches).length > 0 && (
          <>
            <h3 className="pt-2 text-xs font-medium text-muted">From the repository (read-only)</h3>
            {repoNames.filter(matches).map((name) => (
              <div key={name} className="flex flex-col gap-0.5 border-b border-border py-1 text-xs">
                <span className="truncate font-mono" title={name}>
                  {name}
                </span>
                <div className="grid grid-cols-2 gap-1">
                  {(['light', 'dark'] as const).map((mode) => (
                    <span key={mode} className="flex min-w-0 items-center gap-1 text-muted">
                      <Swatch value={own(repo?.[mode], name) ?? own(repo?.light, name)} />
                      <span className="truncate font-mono" title={own(repo?.[mode], name)}>
                        {own(repo?.[mode], name) ?? ''}
                      </span>
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </>
        )}
      </section>
    </div>
  );
}
