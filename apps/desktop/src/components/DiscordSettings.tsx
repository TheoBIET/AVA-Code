import { useEffect, useState } from 'react';

import { api } from '@/lib/api';
import { loadSettings, useSettingsFile } from '@/lib/appearance';
import { MACHINE } from '@/lib/platform';
import { PRESENCE_DEFAULTS } from '@/lib/presence';

import { Card, Row, Section, Toggle } from './SettingsParts';
import { Input } from './ui';

const TEMPLATES: { title: string; details: string; state: string }[] = [
  { title: 'Editing a file', details: 'discord.details.editing', state: 'discord.state.editing' },
  { title: 'Reading a file', details: 'discord.details.viewing', state: 'discord.state.viewing' },
  { title: 'In a terminal', details: 'discord.details.terminal', state: 'discord.state.terminal' },
  { title: 'With an agent', details: 'discord.details.terminal', state: 'discord.state.agent' },
  { title: 'On a project', details: 'discord.details.project', state: 'discord.state.project' },
  { title: 'On the home page', details: 'discord.details.home', state: 'discord.state.home' },
  { title: 'Idle', details: 'discord.details.idle', state: 'discord.state.idle' },
];

const PLACEHOLDERS =
  '{project} {session} {branch} {file} {file_name} {file_extension} {folder} {language} {lang} {Lang} {LANG} {a_lang} {language_icon} {line} {column} {total_lines} {file_size} {problems} {problems_count} {problems_pluralize} {errors} {warnings} {view} {agent} {app} {git_owner} {git_repo} {git_host} {git_href} {empty}. vscord’s {current_line}, {current_column}, {line_count}, {workspace_folder}, {relative_file_path}, {folder_and_file} work too.';

const IGNORES: { key: string; label: string; detail: string; placeholder: string }[] = [
  {
    key: 'discord.ignore.projects',
    label: 'Projects',
    detail: 'By name.',
    placeholder: 'Halden Store',
  },
  {
    key: 'discord.ignore.repositories',
    label: 'Repositories',
    detail: 'As owner/name, or the name alone.',
    placeholder: 'my-company/secret-repo',
  },
  {
    key: 'discord.ignore.files',
    label: 'Files',
    detail: 'Patterns like *.env or secrets/**. Nothing shows while one of these files is open.',
    placeholder: '.env*, secrets/**',
  },
  {
    key: 'discord.ignore.gitHosts',
    label: 'Git hosts',
    detail: 'Projects whose repository is hosted there.',
    placeholder: 'gitlab.company.com',
  },
  {
    key: 'discord.ignore.organizations',
    label: 'Organizations',
    detail: 'Projects whose repository belongs to them.',
    placeholder: 'my-company',
  },
];

/**
 * Discord Rich Presence, with the settings of vscord: on or off, privacy, elapsed time, idle, problems, buttons and
 * every line's template. All in settings.json under `discord.*`.
 */
export function DiscordSettings() {
  const file = useSettingsFile();
  const values = file?.values ?? {};
  const value = (key: string): unknown => {
    const v = values[key];
    const fallback = PRESENCE_DEFAULTS[key];
    return typeof v === typeof fallback ? v : fallback;
  };
  const set = (key: string, next: unknown) =>
    void api.setSetting(key, next === PRESENCE_DEFAULTS[key] ? null : next).then(loadSettings);
  const toggle = (key: string, label: string, detail?: string) => (
    <Row label={label} detail={detail}>
      <Toggle label={label} on={value(key) === true} onChange={(on) => set(key, on)} />
    </Row>
  );
  const enabled = value('discord.enabled') === true;

  return (
    <>
      <Section
        title="Discord status"
        detail={`Shows what you're working on in your Discord profile, like the vscord extension does for VS Code. The Discord app must be open on this ${MACHINE}.`}
      >
        <Card>
          {toggle('discord.enabled', 'Show my activity on Discord')}
          {enabled && (
            <>
              {toggle('discord.privacyMode', 'Hide names', 'Shows "a project" and "a file" instead of the real names.')}
              {toggle('discord.showElapsedTime', 'Show time spent')}
              {toggle('discord.resetElapsedTimePerProject', 'Reset the timer for each project')}
              {toggle('discord.resetElapsedTimePerFile', 'Reset the timer for each file')}
              {toggle('discord.problems.enabled', "Show the file's errors and warnings")}
              {toggle('discord.idle.enabled', "Show when I'm away")}
              <Row label="Away after" detail="Minutes without a key press or click in AVA.">
                <Input
                  type="number"
                  min={1}
                  max={120}
                  value={Math.round(Number(value('discord.idle.timeout')) / 60)}
                  onChange={(e) => set('discord.idle.timeout', Math.max(1, Number(e.target.value)) * 60)}
                  className="w-20 text-right"
                />
                <span className="text-muted">min</span>
              </Row>
              {toggle('discord.idle.clear', 'Hide my activity while away')}
              {toggle('discord.idle.resetElapsedTime', 'Reset the timer when I come back')}
              {toggle('discord.details.enabled', 'Show the first line')}
              {toggle('discord.state.enabled', 'Show the second line')}
              {toggle(
                'discord.swapImages',
                'Swap the images',
                "Puts the language's icon small, on top of AVA's, instead of the other way round.",
              )}
              {toggle(
                'discord.buttons.repository',
                'Repository button',
                "Adds a button to the project's GitHub or GitLab repository. Anyone who sees your profile can open it.",
              )}
            </>
          )}
        </Card>
      </Section>

      {enabled && (
        <Section
          title="Status text"
          detail={
            <>
              The two lines under AVA Code on your profile, for each situation. Placeholders:{' '}
              <code className="font-mono text-xs">{PLACEHOLDERS}</code>
            </>
          }
        >
          <div className="flex flex-col gap-3">
            {TEMPLATES.map((t) => (
              <div key={t.title} className="grid grid-cols-[9rem_1fr] items-center gap-x-3 gap-y-1.5">
                <span className="row-span-2 text-[13px] text-muted">{t.title}</span>
                <Template
                  value={String(value(t.details))}
                  onSave={(v) => set(t.details, v)}
                  label={`${t.title}, first line`}
                />
                <Template
                  value={String(value(t.state))}
                  onSave={(v) => set(t.state, v)}
                  label={`${t.title}, second line`}
                />
              </div>
            ))}
          </div>
        </Section>
      )}

      {enabled && (
        <Section title="Hide for" detail="Discord shows nothing while you work on these. Separate several with commas.">
          <Card>
            {IGNORES.map((rule) => {
              const current = value(rule.key);
              const list = Array.isArray(current) ? current.filter((v) => typeof v === 'string') : [];
              return (
                <Row key={rule.key} label={rule.label} detail={rule.detail}>
                  <Template
                    value={list.join(', ')}
                    placeholder={rule.placeholder}
                    onSave={(v) =>
                      set(
                        rule.key,
                        v
                          .split(',')
                          .map((item) => item.trim())
                          .filter(Boolean),
                      )
                    }
                    label={`Hide for these ${rule.label.toLowerCase()}`}
                  />
                </Row>
              );
            })}
          </Card>
        </Section>
      )}
      {enabled && (
        <Section title="Custom button and application">
          <div className="grid grid-cols-[9rem_1fr] items-center gap-3">
            <span className="text-[13px] text-muted">Button label</span>
            <Template
              value={String(value('discord.buttons.custom.label'))}
              onSave={(v) => set('discord.buttons.custom.label', v)}
              label="Button label"
            />
            <span className="text-[13px] text-muted">Button link</span>
            <Template
              value={String(value('discord.buttons.custom.url'))}
              onSave={(v) => set('discord.buttons.custom.url', v)}
              label="Button link"
            />
            <span className="text-[13px] text-muted">Application ID</span>
            <Template
              value={String(value('discord.appId'))}
              onSave={(v) => set('discord.appId', v)}
              label="Discord application ID"
            />
          </div>
        </Section>
      )}
    </>
  );
}

/** A text setting, saved when the field is left or on Enter. */
function Template({
  value,
  onSave,
  label,
  placeholder,
}: {
  value: string;
  onSave: (value: string) => void;
  label: string;
  placeholder?: string;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <Input
      aria-label={label}
      placeholder={placeholder}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text !== value && onSave(text)}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      spellCheck={false}
      className="font-mono text-xs"
    />
  );
}
