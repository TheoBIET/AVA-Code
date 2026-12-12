import { FileJson, Search } from 'lucide-react';
import { useState } from 'react';

import { api } from '@/lib/api';
import { COMMANDS, type Command, shortcutLabel } from '@/lib/commands';
import { keyLabel } from '@/lib/platform';

import { Keys, Section } from './SettingsParts';
import { Button, Input } from './ui';

const GROUPS: Command['group'][] = [
  'General',
  'Navigation',
  'Projects',
  'Views',
  'Files',
  'Editor',
  'Appearance',
  'Design',
];

/** Settings › Shortcuts: every command and its keys, as keybindings.json leaves them. */
export function ShortcutSettings() {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = COMMANDS.filter(
    (c) =>
      !c.hidden && (!q || `${c.label} ${c.group} ${c.keys.map(shortcutLabel).join(' ')}`.toLowerCase().includes(q)),
  );
  return (
    <Section
      title="Keyboard shortcuts"
      detail={keyLabel(
        'All commands, also in the ⌘K palette. To change a shortcut, edit keybindings.json. AVA applies it when you save.',
      )}
      action={
        <Button onClick={() => void api.openKeybindingsFile()}>
          <FileJson className="size-3.5" />
          Edit keybindings.json
        </Button>
      }
    >
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-faint" />
        <Input
          aria-label="Search shortcuts"
          placeholder="Search by command or key"
          className="w-full pl-8"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      {shown.length === 0 && <p className="text-muted">No command matches "{query}".</p>}
      <div className="columns-1 gap-6 lg:columns-2">
        {GROUPS.map((group) => {
          const commands = shown.filter((c) => c.group === group);
          if (commands.length === 0) return null;
          return (
            <div key={group} className="mb-6 break-inside-avoid">
              <h4 className="px-1 pb-1.5 text-[11px] font-medium text-faint">{group}</h4>
              <ul className="rounded-lg border border-border">
                {commands.map((c) => (
                  <li
                    key={c.id}
                    className="flex min-h-10 items-center gap-3 border-b border-border px-3.5 py-1.5 last:border-b-0"
                  >
                    <span className="min-w-0 flex-1 truncate">{c.label}</span>
                    {c.keys.length === 0 ? (
                      <span className="text-xs text-faint">None</span>
                    ) : (
                      <span className="flex shrink-0 items-center gap-1">
                        {c.keys.slice(0, 2).map((k) => (
                          <Keys key={k} keys={shortcutLabel(k)} />
                        ))}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </Section>
  );
}
