import { ChatIcon, GitBranchIcon, TerminalWindowIcon } from '@getnothing/icons';
import { useEffect, useState } from 'react';

import { SWITCH_AGENTS } from '@/lib/agentInterface';
import { type AgentKind, type Project, api } from '@/lib/api';
import { native } from '@/lib/native';
import { isMac } from '@/lib/platform';
import { bindPopoutPage, type PopoutSpec, tellTitle } from '@/lib/popout';

import { AgentMark } from './AgentMark';
import { ChatPane } from './ChatPane';
import { SubagentsPanel } from './SubagentsPanel';
import { type TabOption, Tabs } from './Tabs';
import { TerminalPane } from './TerminalPane';
import { Toaster } from './Toaster';
import { Button } from './ui';
import { WINDOW_CONTROLS_WIDTH, drawsWindowControls } from './WindowControls';

function isSpec(value: unknown): value is PopoutSpec {
  return typeof value === 'object' && value !== null && 'tabs' in value && 'projectId' in value;
}

/** Closes this window: its panes go back to the main one. */
function close(label: string) {
  if (native) void api.popoutClose(label);
  else window.close();
}

/**
 * A pop-out window's whole page (`?window=popout&id=…`): a session's terminals and chats (a tab each, as the main window
 * has them now) or one of them, without the sidebar, attached to the processes the main window opened. Its subagents fold open above them.
 * Closing it, ⌘W or Bring back hands the panes back to the main window; the agents never stop.
 */
export function PopoutWindow({ label }: { label: string }) {
  const [spec, setSpec] = useState<PopoutSpec | null | undefined>(undefined);
  const [project, setProject] = useState<Project | null>(null);
  const [active, setActive] = useState<string | null>(null);

  useEffect(() => {
    const load = () =>
      api.popoutSpec(label).then(
        (found) => setSpec(isSpec(found) ? found : null),
        () => setSpec(null),
      );
    void load();
    // The main window's tabs changed, or it was opened again: it may show more now, or less.
    return bindPopoutPage(label, () => void load());
  }, [label]);

  useEffect(() => {
    if (!spec) return;
    document.title = spec.title;
    setActive((shown) => (shown && spec.tabs.some((t) => t.path === shown) ? shown : (spec.tabs[0]?.path ?? null)));
  }, [spec]);
  const projectId = spec?.projectId;
  useEffect(() => {
    if (!projectId) return;
    api.listProjects().then(
      (projects) => setProject(projects.find((p) => p.id === projectId) ?? null),
      () => {},
    );
  }, [projectId]);

  // ⌘W closes the window, as everywhere on the Mac.
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'w') {
        e.preventDefault();
        close(label);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [label]);

  if (spec === undefined) return <div className="h-screen bg-window" data-tauri-drag-region />;
  if (spec === null || spec.tabs.length === 0) {
    return (
      <div className="grid h-screen place-items-center bg-window p-6 text-center" data-tauri-drag-region>
        <div className="flex flex-col items-center gap-3">
          <p className="text-muted">This window has nothing to show any more.</p>
          <Button onClick={() => close(label)}>Close the window</Button>
        </div>
      </div>
    );
  }

  const options: TabOption<string>[] = spec.tabs.map((t) => ({
    id: t.path,
    label: t.title,
    icon: t.kind === 'chat' ? ChatIcon : TerminalWindowIcon,
  }));
  const folder = spec.session ?? spec.tabs[0]?.workspace ?? null;
  const subagentsShown = spec.tabs.some((t) => t.agent && SWITCH_AGENTS.includes(t.agent as AgentKind));

  return (
    <div className="flex h-screen flex-col bg-window text-ui text-foreground">
      <header
        data-tauri-drag-region
        style={drawsWindowControls ? { paddingRight: WINDOW_CONTROLS_WIDTH + 8 } : undefined}
        className={`flex h-12 shrink-0 items-center gap-2.5 pr-3 select-none ${native && isMac ? 'pl-[84px]' : 'pl-3'}`}
      >
        <AgentMark kind={(spec.agent as AgentKind | null) ?? null} size={22} ring="var(--ava-window)" />
        <span className="truncate font-semibold" data-tauri-drag-region>
          {spec.title}
        </span>
        {spec.branch && (
          <span className="hidden h-[22px] min-w-0 items-center gap-1.5 rounded-chip px-[7px] text-xs text-muted shadow-[inset_0_0_0_1px_var(--color-border-strong)] sm:inline-flex">
            <GitBranchIcon className="size-3.5 shrink-0" />
            <span className="truncate font-mono text-[11.5px]">{spec.branch}</span>
          </span>
        )}
        {project && <span className="hidden truncate text-faint md:inline">{project.name}</span>}
        <span className="flex-1" data-tauri-drag-region />
        {options.length > 1 && active && (
          <Tabs label="Panes" value={active} options={options} onChange={setActive} compact />
        )}
        <Button onClick={() => close(label)} title="Close this window: the panes go back to the main window">
          Bring back
        </Button>
      </header>
      <main className="mx-2 mb-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-plate bg-panel shadow-[inset_0_0_0_1px_var(--color-border)]">
        {subagentsShown && <SubagentsPanel folder={folder} />}
        {spec.tabs.map((tab) => {
          const shown = tab.path === active;
          return (
            // Another process is another pane: it attaches to that one.
            <div
              key={`${tab.path}:${tab.process}`}
              className={`relative min-h-0 flex-1 flex-col ${shown ? 'flex' : 'hidden'}`}
            >
              {tab.kind === 'chat' && tab.agent ? (
                <ChatPane
                  projectId={spec.projectId}
                  project={project}
                  chatId={tab.path.slice('chat:'.length)}
                  agent={tab.agent as AgentKind}
                  workspace={tab.workspace}
                  conversation={tab.conversation}
                  resume
                  prompt={null}
                  notice={null}
                  mode={null}
                  visible={shown}
                  attach={tab.process}
                  popOut={false}
                  onConversation={() => {}}
                  onOpenFile={() => {}}
                />
              ) : (
                <TerminalPane
                  projectId={spec.projectId}
                  command={null}
                  agent={tab.agent}
                  member={tab.member}
                  dir={null}
                  workspace={tab.workspace}
                  visible={shown}
                  attach={tab.process}
                  onTitle={(title) => tellTitle(tab.path, title)}
                />
              )}
            </div>
          );
        })}
      </main>
      <Toaster />
    </div>
  );
}
