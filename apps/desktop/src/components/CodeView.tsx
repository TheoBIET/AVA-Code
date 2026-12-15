import { getChunks, getOriginalDoc, goToNextChunk, goToPreviousChunk } from '@codemirror/merge';
import { Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import {
  ArrowsLeftRightIcon,
  ChatsIcon,
  CircleNotchIcon,
  CodeIcon,
  DeviceMobileIcon,
  EyeIcon,
  FileMagnifyingGlassIcon,
  GitDiffIcon,
  GitMergeIcon,
  GlobeIcon,
  MagnifyingGlassIcon,
  PictureInPictureIcon,
  PlusIcon,
  PushPinIcon,
  PushPinSlashIcon,
  PuzzlePieceIcon,
  SparkleIcon,
  SquareSplitHorizontalIcon,
  SquareSplitVerticalIcon,
  SquaresFourIcon,
  TerminalWindowIcon,
  XIcon,
} from '@getnothing/icons';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import {
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';

import { CHAT_AGENTS, useAgentInterface } from '@/lib/agentInterface';
import { type AiChoice, ghostSource, useAiProviders, useAiSettings } from '@/lib/ai';
import {
  AGENT_NAMES,
  type AgentKind,
  type AiProviderId,
  type Bot,
  ENCODINGS,
  type FileContent,
  type LineChange,
  type Project,
  type ProjectSessions,
  api,
  errorMessage,
  logFailure,
} from '@/lib/api';
import {
  INLINE_BLAME_KEY,
  inlineBlameOn,
  MARKDOWN_VIEW_KEY,
  setSetting,
  useInlineBlame,
  useSettingValue,
} from '@/lib/appearance';
import { BRAND_COLORS, DockerIcon } from '@/lib/brandIcons';
import { browserHomePage } from '@/lib/browserNav';
import { peek } from '@/lib/cache';
import { addQuote, fenceLanguage, type Quote, quotedEditor, quoteMention, selectedLines } from '@/lib/chatQuote';
import { openCodeActions, runSourceAction } from '@/lib/codeActions';
import { runCommand, commandShortcut, useCommand } from '@/lib/commands';
import { parseConflicts, resolveAll } from '@/lib/conflicts';
import { goToConflict } from '@/lib/conflictView';
import { outsideText, useDebugPart } from '@/lib/debug';
import { type LintResult, setProblems } from '@/lib/diagnostics';
import { DICTATION_EVENT } from '@/lib/dictation';
import { SIDE_BY_SIDE_KEY } from '@/lib/diffLayout';
import { editorPath } from '@/lib/editorCommands';
import {
  DEFAULT_OPTIONS,
  WORD_WRAP_KEY,
  editorConfigOf,
  indentationOf,
  useEditorConfig,
  useEditorOptions,
} from '@/lib/editorOptions';
import { watchFolder } from '@/lib/folderWatch';
import { baseName, formatBytes } from '@/lib/format';
import type { GhostSource } from '@/lib/ghostText';
import { goToChange, gutterChanges, showBlameCard } from '@/lib/gitGutter';
import { COMMIT_AGENT_KEY, quickAgent, COMMIT_MODEL_KEY, quickModel } from '@/lib/gitmoji';
import { selectedChanges } from '@/lib/hunks';
import { languageName } from '@/lib/languages';
import { MAX_OPENED, firstLines, plainReason } from '@/lib/largeFile';
import {
  dismissInstall,
  installServer,
  installState,
  installsChanged,
  isDismissed,
  type LspSession,
  onInstalls,
  setLspOpener,
} from '@/lib/lsp';
import {
  browserGo,
  ideAtMention,
  ideDiagnostics,
  ideDiff,
  ideSelection,
  ideWorkspace,
  onIdeDiff,
  onIdeOpenFile,
  serveFile,
  simulatorOverview,
} from '@/lib/native';
import { native } from '@/lib/native';
import { notify } from '@/lib/notify';
import { keyLabel, modKey, FILE_MANAGER, MACHINE } from '@/lib/platform';
import {
  POPOUT_REQUEST,
  type PopoutRequest,
  type PopoutTab,
  isPopoutRequest,
  openPopout,
  popoutLabel,
} from '@/lib/popout';
import { reportActivity } from '@/lib/presence';
import { noteOpened } from '@/lib/recent';
import { claudeLaunch, resumeArgs } from '@/lib/resume';
import { CLAUDE_PERMISSIONS_KEY, CODEX_APPROVAL_KEY, agentArgs } from '@/lib/sessionAgent';
import { agentName } from '@/lib/shared';
import { useSnippets } from '@/lib/snippets';
import { focusedEditor, trackFileView } from '@/lib/symbols';
import { setEditing } from '@/lib/timeTracking';
import {
  dirty,
  type Editor,
  type EditorGroup,
  type EditorTab,
  FILE_DRAG,
  editsFile,
  isFile,
  isFilePath,
  MAX_GROUPS,
  type SplitDirection,
} from '@/lib/useEditor';
import { useMemberBot } from '@/lib/workforce';
import { setEditTarget } from '@/lib/workspaceEdit';

import { AgentMark } from './AgentMark';
import { AvaPet } from './ava/AvaPet';
import { type AgentTarget, BrowserPane } from './BrowserPane';
import { ChatPane, chatProcess, stopChat } from './ChatPane';
import { CodeEditor } from './CodeEditor';
import { CompareBody } from './CompareBody';
import { ComparePicker } from './ComparePicker';
import { DebugConsole } from './DebugConsole';
import { DockerDashboard } from './DockerMonitor';
import { FileIcon } from './FileExplorer';
import { ChangesBody, MergeBody } from './GitViews';
import { MarkdownPreview } from './MarkdownPreview';
import { type MenuItem, useOverlay } from './Overlay';
import { proposalReview } from './ProposalReview';
import { ProviderIcon } from './ProviderIcon';
import { SimulatorPane } from './SimulatorPane';
import { SkeletonCode } from './Skeleton';
import { StatusBarSlot } from './statusbar/StatusBar';
import { SubagentsPanel } from './SubagentsPanel';
import { type TabOption, Tabs } from './Tabs';
import {
  TerminalPane,
  clearFocusedTerminal,
  findInFocusedTerminal,
  stopTerminal,
  terminalProcess,
} from './TerminalPane';
import { type PanelState, TerminalPanel } from './TerminalPanel';
import { Button } from './ui';

/**
 * The Code tab, VS Code-like: the files opened from the explorer in tabs (a preview tab in italics gives way to the
 * next one until you edit it or double-click), a path above the text, line and column below. ⌘S saves, ⌘W closes,
 * ⌃Tab moves between files.
 */
export function CodeView({
  project,
  editor,
  visible,
  panel,
  onPanel,
  tools,
}: {
  project: Project;
  editor: Editor;
  visible: boolean;
  /** The bottom panel's terminals (⌃`), kept by the project's view. */
  panel: PanelState;
  onPanel: (update: (state: PanelState) => PanelState) => void;
  /** The project's view buttons (the right panel's toggle, its menu): the tab strip's top right end has them. */
  tools: ReactNode;
}) {
  const { tabs, active, buffers } = editor;
  const botOf = useMemberBot(project);
  const [cursor, setCursor] = useState<{ line: number; column: number } | null>(null);
  const openChangesOf = useCallback((path: string) => editor.openChanges(path, false), [editor]);
  useCommand(['clearTerminal', 'findInTerminal'], (id) => {
    if (id === 'clearTerminal') clearFocusedTerminal();
    else findInFocusedTerminal();
  });
  // Back and forward (⌃- / ⌃⇧-): the files shown before, and where the cursor was in them.
  const history = useRef<{ back: Place[]; forward: Place[]; travelling: boolean; shown: Place | null }>({
    back: [],
    forward: [],
    travelling: false,
    shown: null,
  });
  // Ctrl+K: the instruction box, under the selection.
  const [asking, setAsking] = useState<{
    group: string;
    path: string;
    view: EditorView;
    from: number;
    to: number;
    top: number;
    left: number;
  } | null>(null);
  const { openMenu, choose } = useOverlay();

  // Claude Code's IDE link: the folder and open files, the selection, and the files it asks to open.
  const root = project.workspace ?? project.path;
  useSnippets(project.id, project.name, root, visible);
  // A `file:line` ⌘-clicked in a terminal: opened when it is in the project.
  const openFromTerminal = useCallback(
    (path: string, line: number, chat?: string) => {
      if (!root) return;
      const parts: string[] = [];
      for (const part of (path.startsWith('/') ? path : `${root}/${path}`).split('/')) {
        if (part === '..') parts.pop();
        else if (part && part !== '.') parts.push(part);
      }
      const absolute = `/${parts.join('/')}`;
      if (absolute.startsWith(`${root}/`)) editor.open(absolute.slice(root.length + 1), { pin: true, line });
      // A file a chat's agent opened outside the folder: read only, if the chat's transcript has it.
      else if (chat && path.startsWith('/')) editor.openOutside(absolute, chat);
    },
    [root, editor],
  );
  useEffect(() => {
    if (!visible || !root) return;
    ideWorkspace(
      [root],
      tabs
        .filter((t) => isFilePath(t.path))
        .map((t) => ({
          uri: `file://${encodeURI(`${root}/${t.path}`)}`,
          isActive: t.path === active,
          label: baseName(t.path),
          languageId: '',
          isDirty: dirty(buffers.get(t.path)),
        })),
    );
  }, [visible, root, tabs, active, buffers]);
  // Go to definition in another file: it opens here, when it is the project's.
  const [servers, setServers] = useState<Map<string, LspSession>>(new Map());
  const [indents, setIndents] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!visible || !root) return undefined;
    setLspOpener((path, line) => {
      if (!path.startsWith(`${root}/`)) return false;
      editor.open(path.slice(root.length + 1), { pin: true, line: line ?? undefined });
      return true;
    });
    return () => setLspOpener(null);
  }, [visible, root, editor]);
  // A server's edit of other files (a quick fix, organize imports): open tabs change in place, unsaved work kept;
  // the rest on disk.
  useEffect(() => {
    if (!visible || !root) return undefined;
    const relative = (path: string) => (path.startsWith(`${root}/`) ? path.slice(root.length + 1) : null);
    setEditTarget({
      text: (path) => {
        const rel = relative(path);
        return rel === null ? null : editor.textOf(rel);
      },
      setText: (path, text) => {
        const rel = relative(path);
        if (rel !== null) editor.edit(rel, text);
      },
      apply: (operations) => api.lspApplyEdit(project.id, operations),
    });
    return () => setEditTarget(null);
  }, [visible, root, editor, project.id]);
  useEffect(() => {
    if (!visible || !root) return undefined;
    return onIdeOpenFile((path) => {
      if (path.startsWith(`${root}/`)) editor.open(path.slice(root.length + 1), { pin: true });
    });
  }, [visible, root, editor]);
  // Claude Code's proposed changes: a diff tab, answered from it; a diff of this project only.
  useEffect(() => {
    if (!root) return undefined;
    return onIdeDiff(
      ({ tab, path, contents }) => {
        if (!path.startsWith(`${root}/`)) return;
        editor.openDiff(tab, path.slice(root.length + 1), contents);
      },
      (tab) => editor.close(`diff:${tab}`),
    );
  }, [root, editor]);
  // Ghost text and Ctrl+K from the AI providers of Settings → AI.
  const ai = useAiSettings();
  const copilotCompletes = ai.completion?.provider === 'github-copilot';
  // Copilot's server takes seconds to start: started with the Code tab, not at the first suggestion.
  useEffect(() => {
    if (visible && copilotCompletes) void api.aiWarmUp().catch(logFailure('Couldn’t warm up the completions'));
  }, [visible, copilotCompletes]);
  // On save, as VS Code's settings say.
  const formatOnSave = useSettingValue('editor.formatOnSave') === true;
  const wordWrap = useSettingValue(WORD_WRAP_KEY) === 'on';
  const trimSetting = useSettingValue('files.trimTrailingWhitespace') === true;
  const finalSetting = useSettingValue('files.insertFinalNewline') === true;
  const [formatError, setFormatError] = useState<string | null>(null);

  /** The file's text formatted by the project's formatter, put in the editor; null when it could not. */
  async function format(path: string): Promise<string | null> {
    const text = editor.textOf(path);
    if (text === null) return null;
    setFormatError(null);
    try {
      const formatted = await api.formatFile(project.id, path, text);
      if (formatted.text !== text) editor.edit(path, formatted.text);
      return formatted.text;
    } catch (e) {
      setFormatError(errorMessage(e));
      return null;
    }
  }

  /** The text to save: formatted, trailing spaces trimmed, a final newline, as settings.json asks. */
  async function prepared(path: string): Promise<string | undefined> {
    let text = editor.textOf(path);
    if (text === null) return undefined;
    if (formatOnSave && !plainReason(text)) text = (await format(path)) ?? text;
    // .editorconfig over settings.json, as its extension does in VS Code.
    const config = await editorConfigOf(project.id, path);
    const trimTrailing = config?.trimTrailingWhitespace ?? trimSetting;
    const finalNewline = config?.insertFinalNewline ?? finalSetting;
    if (trimTrailing) text = text.replace(/[ \t]+$/gm, '');
    if (finalNewline && text.length > 0 && !text.endsWith('\n')) text += '\n';
    return text;
  }
  const selectionTimer = useRef<number | undefined>(undefined);
  // The last selection, for ⌥⌘K: its file and lines (from 0), none when it is empty.
  const lastSelection = useRef<{ filePath: string; lines: [number, number] | null } | null>(null);
  function reportSelection(view: EditorView, path: string) {
    if (!root || !path) return;
    const { from, to } = view.state.selection.main;
    const last = view.state.doc.lineAt(to);
    lastSelection.current = {
      filePath: `${root}/${path}`,
      // A selection ending at a line's start does not take that line, as in VS Code.
      lines:
        from === to ? null : [view.state.doc.lineAt(from).number - 1, last.number - 1 - (to === last.from ? 1 : 0)],
    };
    window.clearTimeout(selectionTimer.current);
    selectionTimer.current = window.setTimeout(() => {
      const { from, to } = view.state.selection.main;
      const at = (pos: number) => {
        const line = view.state.doc.lineAt(pos);
        return { line: line.number - 1, character: pos - line.from };
      };
      const filePath = `${root}/${path}`;
      ideSelection({
        text: view.state.sliceDoc(from, to),
        filePath,
        fileUrl: `file://${encodeURI(filePath)}`,
        selection: { start: at(from), end: at(to), isEmpty: from === to },
      });
    }, 150);
  }

  async function close(path: string, at?: number) {
    // Closing a diff rejects it: Claude Code stops waiting.
    if (path.startsWith('diff:')) ideDiff(path.slice(5), null);
    // A working tree diff edits its file: the same question as closing the file.
    const tab = tabs.find((t) => t.path === path);
    const file = (tab && editsFile(tab)) ?? path;
    // A file another group, or another tab, still shows loses nothing.
    const elsewhere =
      editor.groups.some((g, i) => i !== (at ?? editor.focus) && g.paths.includes(path)) ||
      (file !== path && tabs.some((t) => t.path === file));
    if (!elsewhere && dirty(buffers.get(file))) {
      const choice = await choose({
        title: `Save the changes to ${baseName(file)}?`,
        body: 'Your changes will be lost if you don’t save them.',
        choices: [
          { id: 'discard', label: 'Don’t save' },
          { id: 'save', label: 'Save' },
        ],
      });
      if (choice === null) return;
      if (choice === 'save' && !(await editor.save(file))) return;
      if (choice === 'discard') editor.discard(file);
    }
    editor.close(path, at);
  }

  const savedMdMode = useSettingValue(MARKDOWN_VIEW_KEY);
  const mdMode: MarkdownMode = savedMdMode === 'code' || savedMdMode === 'preview' ? savedMdMode : 'split';
  function showMarkdown(mode: MarkdownMode) {
    void setSetting(MARKDOWN_VIEW_KEY, mode);
  }
  const fileActive = active !== null && isFilePath(active);
  useEffect(() => {
    const h = history.current;
    const here = active && isFilePath(active) ? active : null;
    if (here) noteOpened(project.id, here);
    if (h.shown && here && h.shown.path !== here && !h.travelling) {
      h.back = [...h.back, h.shown].slice(-50);
      h.forward = [];
    }
    h.travelling = false;
    if (here) h.shown = { path: here, line: h.shown?.path === here ? h.shown.line : 1 };
  }, [active, project.id]);
  useEffect(() => {
    const h = history.current;
    if (cursor && h.shown) h.shown = { ...h.shown, line: cursor.line };
  }, [cursor]);
  function travel(step: 'back' | 'forward') {
    const h = history.current;
    const from = step === 'back' ? h.back : h.forward;
    let to = from.pop();
    // A file closed since is skipped.
    while (to && !isFilePath(to.path)) to = from.pop();
    if (!to) return;
    if (h.shown) (step === 'back' ? h.forward : h.back).push(h.shown);
    h.travelling = true;
    h.shown = to;
    editor.open(to.path, { pin: true, line: to.line });
  }
  const markdown = fileActive && isMarkdown(active);
  const sideBySide = useSettingValue(SIDE_BY_SIDE_KEY) !== false;
  const compared = tabs.find((t) => t.path === active && t.kind === 'compare')?.file;
  // "Compare the open file with…": the file waiting for the other one.
  const [comparing, setComparing] = useState<string | null>(null);

  useCommand(
    [
      'save',
      'saveAll',
      'formatDocument',
      'toggleWordWrap',
      'reopenClosedEditor',
      'navigateBack',
      'navigateForward',
      'openChanges',
      'closeAllEditors',
      'pinEditor',
      'revertFile',
      'closeEditor',
      'nextEditor',
      'previousEditor',
      'markdownPreview',
      'splitRight',
      'splitDown',
      'sendToClaude',
      'addToChat',
      'quickFix',
      'organizeImports',
      'fixAll',
      'nextConflict',
      'previousConflict',
      'acceptAllCurrent',
      'acceptAllIncoming',
      'openMergeEditor',
      'toggleDiffSideBySide',
      'compareFileWith',
      'nextChange',
      'previousChange',
      'stageSelectedRanges',
      'blameLine',
      'toggleInlineBlame',
    ],
    (id) => {
      if (!visible) return;
      if (id === 'nextChange' || id === 'previousChange') {
        const view = focusedEditor();
        const step = id === 'nextChange' ? 1 : -1;
        // A file: its changes against the index; a diff tab: its chunks.
        const moved =
          view &&
          (goToChange(view, step) ||
            (getChunks(view.state) !== null && (step === 1 ? goToNextChunk : goToPreviousChunk)(view)));
        if (view && !moved) notify.info('No changes', 'This file matches what is staged.');
        return;
      }
      if (id === 'toggleInlineBlame') {
        void setSetting(INLINE_BLAME_KEY, !inlineBlameOn());
        return;
      }
      if (id === 'toggleDiffSideBySide') {
        void setSetting(SIDE_BY_SIDE_KEY, !sideBySide);
        return;
      }
      if (id === 'compareFileWith') {
        if (active && fileActive) setComparing(active);
        return;
      }
      if (id === 'openMergeEditor' && active && fileActive) {
        editor.openMerge(active);
        return;
      }
      if (id === 'stageSelectedRanges' && active && fileActive) {
        const view = focusedEditor();
        const changes = view ? gutterChanges(view.state) : null;
        if (!view || !changes) return;
        const doc = view.state.doc;
        const picked = selectedChanges(
          changes,
          view.state.selection.ranges.map((r) => ({
            from: doc.lineAt(r.from).number - 1,
            to: Math.max(doc.lineAt(r.from).number, doc.lineAt(r.to).number),
          })),
        );
        if (picked.length === 0) {
          notify.info('Nothing to stage here', 'The selected lines have no changes against what is staged.');
          return;
        }
        void api
          .scmStageChanges(project.id, active, picked, doc.toString(), false)
          .catch((error: unknown) => notify.error('Couldn’t stage the lines', error));
        return;
      }
      if (id === 'blameLine' && active && fileActive) {
        const view = focusedEditor();
        if (!view) return;
        if (dirty(buffers.get(active))) {
          notify.info('Save the file first', 'Blame reads the lines of the file as saved.');
          return;
        }
        const file = active;
        const line = view.state.doc.lineAt(view.state.selection.main.head).number;
        void api.scmBlame(project.id, file, line).then(
          (blame) => showBlameCard(view, blame, (b) => editor.openCommit(file, { hash: b.commit, subject: b.summary })),
          (error: unknown) => notify.error('Couldn’t read who changed the line', error),
        );
        return;
      }
      if (id === 'nextConflict' || id === 'previousConflict') {
        const view = focusedEditor();
        if (view && fileActive && !goToConflict(view, id === 'nextConflict' ? 1 : -1)) {
          notify.info('No merge conflicts', 'This file has no conflict markers left.');
        }
        return;
      }
      if ((id === 'acceptAllCurrent' || id === 'acceptAllIncoming') && active && fileActive) {
        const text = editor.textOf(active);
        if (text !== null) editor.edit(active, resolveAll(text, id === 'acceptAllCurrent' ? 'current' : 'incoming'));
        return;
      }
      if (id === 'quickFix' || id === 'organizeImports' || id === 'fixAll') {
        const view = focusedEditor();
        if (!view || !fileActive) return;
        if (id === 'quickFix') {
          openCodeActions(view);
          return;
        }
        const [kind, label] =
          id === 'organizeImports'
            ? ['source.organizeImports', 'imports to organize']
            : ['source.fixAll', 'problems to fix'];
        void runSourceAction(view, kind).then(
          (ran) => !ran && notify.info(`No ${label}`, 'The language server has nothing to do in this file.'),
          (error: unknown) => notify.error('Couldn’t run the action', error),
        );
        return;
      }
      if (id === 'addToChat') {
        addToChat();
        return;
      }
      if (id === 'sendToClaude' && active && fileActive) {
        const filePath = `${root}/${active}`;
        const lines = lastSelection.current?.filePath === filePath ? lastSelection.current.lines : null;
        void ideAtMention(filePath, lines?.[0] ?? null, lines?.[1] ?? null);
      }
      if (id === 'saveAll') void editor.saveAll();
      if (id === 'formatDocument' && active && fileActive) void format(active);
      if (id === 'reopenClosedEditor') editor.reopen();
      if (id === 'navigateBack') travel('back');
      if (id === 'openChanges' && active && fileActive) editor.openChanges(active, false);
      if (id === 'navigateForward') travel('forward');
      if (id === 'closeAllEditors') editor.closeWhere(editor.focus, () => true);
      if (id === 'pinEditor' && active) editor.togglePinned(active);
      if (id === 'toggleWordWrap') void setSetting(WORD_WRAP_KEY, wordWrap ? 'off' : 'on');
      if (id === 'revertFile' && active && fileActive) editor.revert(active);
      if (id === 'markdownPreview' && markdown) showMarkdown(mdMode === 'preview' ? 'code' : 'preview');
      if (id === 'save' && active && fileActive) void saveAndReload(active);
      if (id === 'save' && active?.startsWith('changes:')) void saveAndReload(active.slice(8));
      if (id === 'save' && active?.startsWith('merge:')) void saveAndReload(active.slice(6));
      if (id === 'save' && compared) void saveAndReload(compared);
      if (id === 'closeEditor' && active) void close(active);
      if (id === 'nextEditor') editor.cycle(1);
      if (id === 'previousEditor') editor.cycle(-1);
      if (id === 'splitRight') editor.split('columns');
      if (id === 'splitDown') editor.split('rows');
    },
  );

  // A page AVA serves reloads when one of its files is saved.
  async function saveAndReload(path: string) {
    // Changed on disk while edited here (by an agent, often): which version stays.
    if (buffers.get(path)?.conflict) {
      const choice = await choose({
        title: `${baseName(path)} changed on disk`,
        body: 'It was changed outside the editor while you edited it here.',
        choices: [
          { id: 'theirs', label: 'Take the disk’s version' },
          { id: 'mine', label: 'Keep mine' },
        ],
      });
      if (choice === null) return;
      if (choice === 'theirs') {
        editor.revert(path);
        return;
      }
      await editor.save(path, true, await prepared(path));
    } else {
      await editor.save(path, false, await prepared(path));
    }
    for (const tab of tabs) {
      if (tab.kind === 'browser' && tab.url && /^http:\/\/127\.0\.0\.1:\d+\//.test(tab.url)) {
        void browserGo(tab.path, 'reload').catch(logFailure('Couldn’t reload the page'));
      }
    }
  }

  // The agents installed on this Mac, for the + menu; read again when the window regains focus (an install in Terminal).
  const [installedAgents, setInstalledAgents] = useState<AgentKind[]>([]);
  useEffect(() => {
    const load = () =>
      api.agentsOverview().then(
        (o) => setInstalledAgents(o.agents.filter((a) => a.path !== null).map((a) => a.kind)),
        () => {},
      );
    void load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, []);
  // Offer a simulator once Xcode or the Android SDK answers: asked once for the app, as it runs two commands.
  const [hasSimulators, setHasSimulators] = useState(false);
  useEffect(() => {
    simulatorProbe ??= simulatorOverview().then(
      (o) => o.available,
      () => false,
    );
    void simulatorProbe.then(setHasSimulators);
  }, []);
  // The project's own agent settings win over the user's, as for the session agent (ProjectView's startAgent).
  const own = (key: string, user: unknown) =>
    project.settings && key in project.settings ? project.settings[key] : user;
  const claudeMode = own(CLAUDE_PERMISSIONS_KEY, useSettingValue(CLAUDE_PERMISSIONS_KEY));
  const codexMode = own(CODEX_APPROVAL_KEY, useSettingValue(CODEX_APPROVAL_KEY));

  const interfaceOf = useAgentInterface();
  /** An agent in a new chat or terminal tab (as its interface setting says) of the focused group, in the current folder. */
  function openAgent(kind: AgentKind) {
    const name = (root ?? '').split('/').pop() ?? '';
    if (interfaceOf(kind) === 'chat') {
      editor.openChat(`${AGENT_NAMES[kind]} · ${name}`, kind, root ?? null);
      return;
    }
    const args = agentArgs(kind, kind === 'claude' ? claudeMode : codexMode);
    const launch = kind === 'claude' ? claudeLaunch(args) : { args, conversation: null };
    editor.openTerminal(launch.args, `${AGENT_NAMES[kind]} · ${name}`, null, kind, root ?? null, launch.conversation);
  }

  /**
   * The same conversation in the other interface: the running process ends first (3 s at most), so a conversation
   * never runs twice. A Codex terminal learns its conversation from Codex's own files.
   */
  async function switchInterface(tab: EditorTab, to: 'chat' | 'terminal') {
    if (!tab.agent || !CHAT_AGENTS.includes(tab.agent as AgentKind)) return;
    const kind = tab.agent as AgentKind;
    let conversation = tab.conversation ?? null;
    if (!conversation && kind === 'codex' && tab.started) {
      conversation = await api
        .codexConversation(tab.workspace ?? root ?? '', tab.started)
        .catch(logFailure('Couldn’t find the Codex conversation', null));
    }
    if (!conversation) return;
    await Promise.race([
      tab.kind === 'chat' ? stopChat(tab.path.slice('chat:'.length)) : stopTerminal(tab.path),
      new Promise((resolve) => window.setTimeout(resolve, 3000)),
    ]);
    const mode = kind === 'claude' ? claudeMode : codexMode;
    editor.setInterface(tab.path, to, conversation, resumeArgs(kind, mode, '', conversation).args);
  }

  // The agent tab used last (a chat, or an agent's terminal): "Add to chat" goes there.
  const focusedTab = editor.groups[editor.focus]?.active ?? null;
  const lastAgentTab = useRef<string | null>(null);
  useEffect(() => {
    const tab = tabs.find((t) => t.path === focusedTab);
    if (tab && (tab.kind === 'chat' || tab.kind === 'terminal') && tab.agent) lastAgentTab.current = tab.path;
  }, [focusedTab, tabs]);

  /**
   * "Add to chat" (⌥⌘L, the editor's menu): the selected lines, whole, to the agent used last among the tabs on
   * screen. A chat gets a chip in its composer; an agent's terminal an `@path#L12-30` mention (Claude Code's, through
   * its IDE link, when it is linked); with no agent open, a new chat starts with the quote.
   */
  function addToChat() {
    if (!visible) return;
    const view = quotedEditor();
    const file = view && editorPath(view);
    if (!view || !file) {
      notify.info('Nothing to add', 'Select lines in a file first, then add them to the chat.');
      return;
    }
    const doc = view.state.doc;
    const { from, to } = view.state.selection.main;
    const [first, last] = selectedLines(from, to, (pos) => doc.lineAt(pos));
    const absolute = file.startsWith('/') ? file : `${root ?? ''}/${file}`;
    const path = root && absolute.startsWith(`${root}/`) ? absolute.slice(root.length + 1) : absolute;
    const quote: Quote = {
      path,
      from: first,
      to: last,
      language: fenceLanguage(path),
      code: doc.sliceString(doc.line(first).from, doc.line(last).to),
    };
    const shown = new Set(editor.groups.flatMap((g) => g.paths));
    const agents = tabs.filter((t) => (t.kind === 'chat' || t.kind === 'terminal') && t.agent && shown.has(t.path));
    const onScreen = new Set(editor.groups.map((g) => g.active));
    const target =
      agents.find((t) => t.path === lastAgentTab.current) ??
      agents.find((t) => onScreen.has(t.path)) ??
      agents.find((t) => t.kind === 'chat') ??
      agents[0];
    if (!target) {
      const kind = installedAgents.find((k) => CHAT_AGENTS.includes(k)) ?? null;
      if (!kind) {
        notify.info('No agent to talk to', 'Install Claude Code or Codex, then add the lines again.');
        return;
      }
      const name = (root ?? '').split('/').pop() ?? '';
      const chat = editor.openChat(`${AGENT_NAMES[kind]} · ${name}`, kind, root ?? null);
      addQuote(chat.slice('chat:'.length), quote);
      return;
    }
    editor.setActive(target.path);
    if (target.kind === 'chat') {
      addQuote(target.path.slice('chat:'.length), quote);
      return;
    }
    const mention = `${quoteMention(quote)} `;
    const typeIt = () => {
      const pane = document.querySelector(`[data-tab-pane="${CSS.escape(target.path)}"]`);
      const host = pane?.querySelector('.xterm')?.parentElement;
      host?.dispatchEvent(new CustomEvent(DICTATION_EVENT, { detail: mention }));
      pane?.querySelector<HTMLElement>('.xterm-helper-textarea')?.focus();
    };
    if (target.agent !== 'claude') {
      typeIt();
      return;
    }
    // Claude Code linked to AVA takes it as VS Code's ⌥⌘K would (lines from 0); else it is typed at its prompt.
    void ideAtMention(absolute, first - 1, last - 1).then((told) => {
      if (told === 0) typeIt();
    });
  }
  /**
   * A session's agents (its terminals and chats) or one terminal or chat in a window of their own, attached to the same
   * processes; their tabs here show where they went. False when there is nothing to show there.
   */
  function popOut(request: PopoutRequest): boolean {
    const live = (tab: EditorTab): PopoutTab | null => {
      if (tab.kind !== 'terminal' && tab.kind !== 'chat') return null;
      const process = tab.kind === 'chat' ? chatProcess(tab.path.slice('chat:'.length)) : terminalProcess(tab.path);
      // In the app a pane attaches to a running process; the preview plays its recording again.
      if (native && process === null) return null;
      return {
        path: tab.path,
        kind: tab.kind,
        title: tab.title ?? (tab.kind === 'chat' ? 'Chat' : 'Terminal'),
        agent: tab.agent ?? null,
        workspace: tab.workspace ?? project.path ?? null,
        process,
        conversation: tab.conversation ?? null,
        member: tab.member ?? null,
      };
    };
    const sessions = peek<ProjectSessions>(`sessions:${project.id}`)?.sessions ?? [];
    if (request.tab) {
      const tab = tabs.find((t) => t.path === request.tab);
      const shown = tab ? live(tab) : null;
      if (!tab || !shown) return false;
      const session = sessions.find((s) => s.path === shown.workspace) ?? null;
      void openPopout({
        label: popoutLabel('tab', tab.path),
        title: shown.title,
        projectId: project.id,
        session: session?.path ?? null,
        branch: session?.branch ?? null,
        agent: shown.agent,
        tabs: [shown],
      });
      return true;
    }
    const folder = request.session ?? root ?? null;
    if (!folder) return false;
    const shown = tabs
      .filter((t) => t.agent && (t.workspace ?? project.path) === folder)
      .map(live)
      .filter((t): t is PopoutTab => t !== null);
    if (!shown.length) return false;
    const session = sessions.find((s) => s.path === folder) ?? null;
    void openPopout({
      label: popoutLabel('session', folder),
      title: session?.name ?? (folder === project.path ? project.name : baseName(folder)),
      projectId: project.id,
      session: session?.path ?? null,
      branch: session?.branch ?? null,
      agent: session?.agent ?? shown[0]?.agent ?? null,
      tabs: shown,
    });
    return true;
  }
  const popOutRef = useRef(popOut);
  popOutRef.current = popOut;
  useEffect(() => {
    const onRequest = (e: Event) => {
      if (!(e instanceof CustomEvent) || !isPopoutRequest(e.detail) || e.detail.projectId !== project.id) return;
      if (popOutRef.current(e.detail)) e.preventDefault();
    };
    window.addEventListener(POPOUT_REQUEST, onRequest);
    return () => window.removeEventListener(POPOUT_REQUEST, onRequest);
  }, [project.id]);
  // ⌘⇧N: the focused agent tab's session in a window, else the current session's agents.
  useCommand('popOutSession', () => {
    const shown = tabs.find((t) => t.path === active);
    const folder = shown?.agent ? (shown.workspace ?? project.path ?? null) : (root ?? null);
    if (!popOut({ projectId: project.id, session: folder })) {
      notify.info(
        'Nothing to open in a window',
        'Start an agent in this session: its terminal or chat can then have a window of its own.',
      );
    }
  });

  /** What a new tab can be: the + menu, and the launcher of an empty group. */
  function newTabItems(): MenuItem[] {
    return [
      {
        label: 'New terminal',
        icon: TerminalWindowIcon,
        shortcut: commandShortcut('newTerminal'),
        onSelect: () => editor.openTerminal(),
      },
      {
        label: 'New browser tab',
        icon: GlobeIcon,
        shortcut: commandShortcut('newBrowser'),
        onSelect: () => editor.openBrowser(browserHomePage(), 'New tab'),
      },
      ...(hasSimulators
        ? [{ label: 'New simulator', icon: DeviceMobileIcon, onSelect: () => editor.openSimulator() }]
        : []),
      ...(installedAgents.length > 0 ? ['separator' as const] : []),
      ...installedAgents.map((kind) => ({
        label: AGENT_NAMES[kind],
        mark: <ProviderIcon kind={kind} className="size-4" />,
        onSelect: () => openAgent(kind),
      })),
    ];
  }

  function addMenu(event: MouseEvent, at: number) {
    editor.focusGroup(at);
    openMenu(event, newTabItems());
  }

  function splitMenu(event: MouseEvent, at: number) {
    editor.focusGroup(at);
    const full = editor.groups.length >= MAX_GROUPS;
    openMenu(event, [
      {
        label: 'Split right',
        icon: SquareSplitHorizontalIcon,
        shortcut: commandShortcut('splitRight'),
        disabled: full,
        onSelect: () => editor.split('columns'),
      },
      {
        label: 'Split down',
        icon: SquareSplitVerticalIcon,
        shortcut: commandShortcut('splitDown'),
        disabled: full,
        onSelect: () => editor.split('rows'),
      },
      { label: 'Grid of four', icon: SquaresFourIcon, disabled: full, onSelect: () => editor.split('grid') },
      ...(editor.groups.length > 1
        ? ['separator' as const, { label: 'Close this group', icon: XIcon, onSelect: () => void closeGroup(at) }]
        : []),
    ]);
  }

  async function closeGroup(at: number) {
    const group = editor.groups[at];
    if (!group) return;
    const elsewhere = new Set(editor.groups.filter((_, i) => i !== at).flatMap((g) => g.paths));
    const unsaved = group.paths.filter((p) => !elsewhere.has(p) && dirty(buffers.get(p)));
    if (unsaved.length > 0) {
      const choice = await choose({
        title: `Save the changes to ${unsaved.length === 1 ? baseName(unsaved[0] ?? '') : `${unsaved.length} files`}?`,
        body: 'Your changes will be lost if you don’t save them.',
        choices: [
          { id: 'discard', label: 'Don’t save' },
          { id: 'save', label: unsaved.length === 1 ? 'Save' : 'Save all' },
        ],
      });
      if (choice === null) return;
      if (choice === 'save') {
        const saved = await Promise.all(unsaved.map((p) => editor.save(p)));
        if (!saved.every(Boolean)) return;
      }
      if (choice === 'discard') for (const p of unsaved) editor.discard(p);
    }
    editor.closeGroup(at);
  }

  /** A tab's menu, as VS Code's: close, pin, copy and reveal, move to another group. */
  function tabMenu(path: string, at: number): MenuItem[] {
    const tab = tabs.find((t) => t.path === path);
    const others = editor.groups.flatMap((_, i) =>
      i === at ? [] : [{ label: `Move to group ${i + 1}`, onSelect: () => editor.move(path, at, i) }],
    );
    const splitting =
      editor.groups.length < MAX_GROUPS && tab && isFile(tab)
        ? [
            {
              label: 'Open to the side',
              icon: SquareSplitHorizontalIcon,
              onSelect: () => {
                editor.activate(at, path);
                editor.split('columns');
              },
            },
          ]
        : [];
    const moves = [...splitting, ...others];
    const moving = moves.length > 0 ? ['separator' as const, ...moves] : [];
    const index = editor.groups[at]?.paths.indexOf(path) ?? -1;
    const closing = [
      { label: 'Close others', onSelect: () => editor.closeOthers(path, at) },
      { label: 'Close to the right', onSelect: () => editor.closeWhere(at, (_, i) => i > index) },
      { label: 'Close saved', onSelect: () => editor.closeWhere(at, (p) => !dirty(buffers.get(p))) },
      { label: 'Close all', onSelect: () => editor.closeWhere(at, () => true) },
    ];
    const pinning = {
      label: tab?.pinned ? 'Unpin' : 'Pin',
      icon: tab?.pinned ? PushPinSlashIcon : PushPinIcon,
      onSelect: () => editor.togglePinned(path),
    };
    if (tab && !isFilePath(path)) {
      const switching =
        (tab.kind === 'chat' || tab.kind === 'terminal') && tab.agent && CHAT_AGENTS.includes(tab.agent as AgentKind)
          ? [
              {
                label: tab.kind === 'chat' ? 'Open as terminal' : 'Open as chat',
                icon: tab.kind === 'chat' ? TerminalWindowIcon : ChatsIcon,
                disabled: !tab.conversation && !(tab.agent === 'codex' && tab.started),
                hint:
                  !tab.conversation && !(tab.agent === 'codex' && tab.started)
                    ? "AVA doesn't know this conversation yet"
                    : undefined,
                onSelect: () => void switchInterface(tab, tab.kind === 'chat' ? 'terminal' : 'chat'),
              },
              'separator' as const,
            ]
          : [];
      const windowed =
        tab.kind === 'chat' || tab.kind === 'terminal'
          ? [
              {
                label: 'Open in new window',
                icon: PictureInPictureIcon,
                onSelect: () => {
                  if (!popOut({ projectId: project.id, tab: path }))
                    notify.info('Nothing to open in a window', 'This tab has no running process yet.');
                },
              },
              ...(tab.agent
                ? [
                    {
                      label: 'Open its session in new window',
                      shortcut: commandShortcut('popOutSession'),
                      onSelect: () =>
                        void popOut({ projectId: project.id, session: tab.workspace ?? project.path ?? null }),
                    },
                  ]
                : []),
              'separator' as const,
            ]
          : [];
      return [
        ...switching,
        ...windowed,
        { label: 'Close', onSelect: () => editor.close(path, at) },
        ...closing,
        pinning,
        ...(tab.kind === 'browser'
          ? [
              'separator' as const,
              { label: 'Reload', onSelect: () => void browserGo(path, 'reload') },
              { label: 'Copy address', onSelect: () => void navigator.clipboard.writeText(tab.url ?? '') },
            ]
          : []),
        ...moving,
      ];
    }
    const full = `${project.path ?? ''}/${path}`;
    return [
      { label: 'Close', onSelect: () => void close(path, at) },
      ...closing,
      'separator',
      pinning,
      { label: 'Keep open', disabled: !tab?.preview, onSelect: () => editor.pin(path) },
      { label: 'Copy relative path', onSelect: () => void navigator.clipboard.writeText(path) },
      { label: 'Copy path', onSelect: () => void navigator.clipboard.writeText(full) },
      'separator',
      { label: `Show in ${FILE_MANAGER}`, disabled: !project.path, onSelect: () => void revealItemInDir(full) },
      ...moving,
    ];
  }

  const buffer = active ? buffers.get(active) : undefined;
  // The open file's merge conflicts, counted in the status bar.
  const bufferText = buffer?.text ?? null;
  const heavy = useMemo(() => plainReason(bufferText) !== null, [bufferText]);
  const conflictCount = useMemo(
    () => (bufferText && !heavy ? parseConflicts(bufferText).length : 0),
    [bufferText, heavy],
  );
  const measured = useMemo(() => measure(bufferText), [bufferText]);
  const saved = buffer?.saved;
  const [lint, setLint] = useState<{ path: string; result: LintResult; running: boolean } | null>(null);

  // The linters run on the file as saved: when it opens and after each save. Fast ones first, then the types.
  useEffect(() => {
    if (!active || saved === null || saved === undefined || !project.path || heavy) return;
    // An object, so the check after each await reads its value then.
    const run = { cancelled: false };
    const live = () => !run.cancelled;
    setLint((l) => (l?.path === active ? { ...l, running: true } : { path: active, result: EMPTY, running: true }));
    void (async () => {
      try {
        const fast = await api.lintFile(project.id, active, false);
        if (!live()) return;
        setLint({ path: active, result: fast, running: true });
        const full = await api.lintFile(project.id, active, true);
        if (live()) setLint({ path: active, result: full, running: false });
      } catch {
        if (live()) setLint((l) => (l ? { ...l, running: false } : l));
      }
    })();
    return () => {
      run.cancelled = true;
    };
  }, [active, saved, project.id, project.path, heavy]);

  // The time card says which files and languages the time went to.
  useEffect(() => {
    if (!visible || !active || !fileActive) return undefined;
    setEditing({ file: active, language: languageName(active) });
    return () => setEditing(null);
  }, [visible, active, fileActive]);

  // Claude Code's getDiagnostics reads the linters' problems too.
  useEffect(() => {
    if (!root || !lint || lint.running) return;
    ideDiagnostics(
      `file://${encodeURI(`${root}/${lint.path}`)}`,
      'lint',
      lint.result.diagnostics.map((d) => ({
        message: d.message,
        severity: ({ error: 'Error', warning: 'Warning', info: 'Information' } as const)[d.severity],
        range: {
          start: { line: d.line - 1, character: d.column - 1 },
          end: { line: d.endLine - 1, character: d.endColumn - 1 },
        },
        source: d.source,
      })),
    );
  }, [lint, root]);

  // The status bar shows the problems of the file on screen.
  useEffect(() => {
    // Nothing to say for a file no linter reads, a Markdown file say.
    if (!visible || !active || lint?.path !== active || (!lint.running && lint.result.linters.length === 0)) {
      setProblems(null);
      return;
    }
    const list = lint.result.diagnostics;
    setProblems({
      path: active,
      linters: lint.result.linters,
      errors: list.filter((d) => d.severity === 'error').length,
      warnings: list.filter((d) => d.severity === 'warning').length,
      running: lint.running,
    });
  }, [visible, active, lint]);
  useEffect(() => () => setProblems(null), []);

  // Discord's presence: the tab on screen.
  const activeTab = tabs.find((t) => t.path === active);
  useEffect(() => {
    if (!visible || !activeTab) {
      reportActivity({
        file: null,
        line: null,
        column: null,
        language: null,
        lines: null,
        size: null,
        terminal: null,
        browser: false,
      });
      return;
    }
    reportActivity({
      file: fileActive ? active : null,
      language: fileActive ? languageName(active) : null,
      line: fileActive ? (cursor?.line ?? 1) : null,
      column: fileActive ? (cursor?.column ?? 1) : null,
      editing: fileActive && dirty(buffers.get(active)),
      ...(fileActive ? measured : measure(null)),
      terminal: activeTab.kind === 'terminal' ? { agent: activeTab.agent ? agentLabel(activeTab.agent) : null } : null,
      browser: activeTab.kind === 'browser',
    });
  }, [visible, activeTab, fileActive, active, cursor, buffers, measured]);
  useEffect(() => () => reportActivity({ file: null, terminal: null, browser: false }), []);

  // The groups in one grid: a row for each group's tabs, a row for what it shows. Terminals and pages are children of
  // the grid itself, placed over their group, so moving them to another group never restarts them.
  const { groups, focus, direction } = editor;
  const shapeKey = groups.length === 2 ? `2-${direction}` : String(groups.length);
  const [sizes, setSizes] = useSizes(project.id, shapeKey);
  const grid = gridOf(groups.length, direction, sizes);
  const box = useRef<HTMLDivElement>(null);
  const many = groups.length > 1;
  // The group at the top right carries the project's buttons, where the title bar had them.
  const corner = groups.findIndex((_, i) => {
    const cell = grid.cell(i);
    return cell.top === 1 && cell.column === shapeOf(groups.length, direction).columns;
  });
  const groupOf = (path: string) => {
    const at = groups.findIndex((g) => g.active === path);
    return at >= 0 ? at : groups.findIndex((g) => g.paths.includes(path));
  };
  // The session's agents in terminals, where notes on a browser page go; the ones on screen first.
  const agentTargets: AgentTarget[] = tabs
    .filter((t) => t.kind === 'terminal' && t.agent)
    .map((t) => ({
      tab: t.path,
      name: agentName(t.agent ?? ''),
      hint: t.title,
      shown: groups.some((g) => g.active === t.path),
    }))
    .sort((a, b) => Number(b.shown) - Number(a.shown))
    .map(({ tab, name, hint }) => ({ tab, name, hint }));
  // A tab dragged over a group: dropped in the middle it moves there; at the right or bottom edge it opens a new
  // group beside it, as in VS Code. Capture phase, so the editor (CodeMirror takes text drops) never sees it.
  const [dropping, setDropping] = useState<{ at: number; zone: DropZone } | null>(null);
  const zoneOf = (e: DragEvent, body: boolean): DropZone => {
    if (!body || groups.length >= MAX_GROUPS) return 'center';
    const rect = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - rect.left) / rect.width;
    const y = (e.clientY - rect.top) / rect.height;
    // The nearest edge within a quarter of the group, else the whole group.
    const [zone, distance] = (
      [
        ['left', x],
        ['right', 1 - x],
        ['top', y],
        ['bottom', 1 - y],
      ] as const
    ).reduce((best, edge) => (edge[1] < best[1] ? edge : best));
    return distance < 0.25 ? zone : 'center';
  };
  const dragged = (e: DragEvent) => e.dataTransfer.types.includes(TAB_DRAG) || e.dataTransfer.types.includes(FILE_DRAG);
  /** Dropped on a tab of a strip: the tab it goes before (null: last), by which half of the tab it fell on. */
  const beforeTab = (e: DragEvent, at: number): string | null => {
    const tab = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-path]') : null;
    const path = tab?.dataset.path;
    if (!tab || !path) return null;
    const rect = tab.getBoundingClientRect();
    if (e.clientX < rect.left + rect.width / 2) return path;
    const paths = groups[at]?.paths ?? [];
    return paths[paths.indexOf(path) + 1] ?? null;
  };
  const dropProps = (at: number, body = true) => ({
    onDragOverCapture: (e: DragEvent) => {
      if (!dragged(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = e.dataTransfer.types.includes(FILE_DRAG) ? 'copy' : 'move';
      const zone = zoneOf(e, body);
      setDropping((d) => (d?.at === at && d.zone === zone ? d : { at, zone }));
    },
    onDragLeave: (e: DragEvent) => {
      if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
      setDropping((d) => (d?.at === at ? null : d));
    },
    onDropCapture: (e: DragEvent) => {
      // Where it fell, read again: the hint's state may lag behind the last move.
      const zone = zoneOf(e, body);
      setDropping(null);
      const how = zone === 'left' || zone === 'right' ? 'columns' : 'rows';
      const first = zone === 'left' || zone === 'top';
      // A file from the explorer: opened in this group, or in a new one at that edge.
      const file = e.dataTransfer.getData(FILE_DRAG);
      if (file) {
        e.preventDefault();
        e.stopPropagation();
        editor.focusGroup(at);
        editor.open(file, { pin: true });
        if (zone !== 'center') editor.splitWith(file, at, at, how, first);
        return;
      }
      const data = e.dataTransfer.getData(TAB_DRAG);
      if (!data) return;
      e.preventDefault();
      e.stopPropagation();
      const [from, path] = [Number(data.slice(0, data.indexOf(':'))), data.slice(data.indexOf(':') + 1)];
      if (zone === 'center') editor.move(path, from, at, body ? null : beforeTab(e, at));
      else editor.splitWith(path, from, at, how, first);
    },
  });
  const dropHint = (at: number) => (dropping?.at === at ? <DropHint zone={dropping.zone} /> : null);

  return (
    <div className={`min-h-0 flex-1 flex-col pr-2 pb-0.5 ${visible ? 'flex animate-enter' : 'hidden'}`}>
      {/* Each group sits on its own plate, 8 px of ground between them (DESIGN.md › Materials). */}
      <div
        ref={box}
        className="relative grid min-h-0 flex-1 gap-x-2"
        style={{ gridTemplateColumns: grid.columns, gridTemplateRows: grid.rows }}
      >
        {/* The lines between groups: drag one to share the room differently, double-click to even it out. */}
        {grid.splits.map((split) => (
          <SplitHandle
            key={`${split.axis}-${split.index}`}
            split={split}
            box={box}
            sizes={sizes[split.axis]}
            onSizes={(next) => setSizes((s) => ({ ...s, [split.axis]: next }))}
          />
        ))}
        {groups.map((group, at) => {
          const cell = grid.cell(at);
          const plate = { gridColumn: cell.column, gridRow: `${cell.top} / span 2` };
          // A group under another starts a gap lower: the rows' own gap would also part its tabs from its body.
          const lower = cell.top > 1 ? 'mt-2' : '';
          const shown = tabs.find((t) => t.path === group.active);
          const file = group.active !== null && isFilePath(group.active) ? group.active : null;
          const focused = at === focus;
          return [
            <div
              key={`plate-${group.id}`}
              aria-hidden="true"
              style={plate}
              className={`rounded-plate bg-panel ${lower}`}
            />,
            <div
              key={`rim-${group.id}`}
              aria-hidden="true"
              style={plate}
              className={`pointer-events-none z-[5] rounded-plate ${lower} ${
                focused && many
                  ? 'shadow-[inset_0_0_0_1px_var(--color-border-strong)]'
                  : 'shadow-[inset_0_0_0_1px_var(--color-border)]'
              }`}
            />,
            (group.paths.length > 0 || many || at === corner) && (
              <GroupStrip
                key={`strip-${group.id}`}
                style={{ gridColumn: cell.column, gridRow: cell.top }}
                className={lower}
                group={group}
                at={at}
                focused={focused && many}
                tabs={tabs}
                buffers={buffers}
                botOf={botOf}
                onActivate={(path) => editor.activate(at, path)}
                onPin={(path) => editor.pin(path)}
                onUnpin={(path) => editor.togglePinned(path)}
                onClose={(path) => void close(path, at)}
                menu={(path) => tabMenu(path, at)}
                onAdd={(e) => addMenu(e, at)}
                onSplit={(e) => splitMenu(e, at)}
                onCloseGroup={many ? () => void closeGroup(at) : undefined}
                top={cell.top === 1}
                tools={at === corner && visible ? tools : null}
                drop={dropProps(at, false)}
                dropping={dropping?.at === at}
              />
            ),
            <div
              key={`body-${group.id}`}
              style={{ gridColumn: cell.column, gridRow: cell.top + 1 }}
              onMouseDownCapture={() => editor.focusGroup(at)}
              onFocusCapture={() => editor.focusGroup(at)}
              {...dropProps(at)}
              className={`relative min-h-0 min-w-0 flex-col overflow-hidden rounded-b-plate ${
                shown?.kind === 'terminal' ||
                shown?.kind === 'chat' ||
                shown?.kind === 'browser' ||
                shown?.kind === 'simulator'
                  ? 'hidden'
                  : 'flex'
              }`}
            >
              {dropHint(at)}
              {!group.active && <Empty canOpen={project.path !== null} items={newTabItems()} />}
              {shown?.kind === 'changes' && (
                <ChangesBody
                  key={shown.path}
                  projectId={project.id}
                  tab={shown}
                  text={shown.staged || shown.commit ? null : (buffers.get(shown.file ?? '')?.text ?? null)}
                  onEdit={(text) => editor.edit(shown.file ?? '', text)}
                  onOpenFile={() => editor.open(shown.file ?? '', { pin: true })}
                />
              )}
              {shown?.kind === 'merge' && (
                <MergeBody
                  key={shown.path}
                  projectId={project.id}
                  tab={shown}
                  text={buffers.get(shown.file ?? '')?.text ?? null}
                  onEdit={(text) => editor.edit(shown.file ?? '', text)}
                  onSave={async () => {
                    const target = shown.file ?? '';
                    if (!dirty(buffers.get(target))) return true;
                    return editor.save(target, false, await prepared(target));
                  }}
                  onOpenFile={() => editor.open(shown.file ?? '', { pin: true })}
                />
              )}
              {shown?.kind === 'compare' && (
                <CompareBody
                  key={shown.path}
                  projectId={project.id}
                  tab={shown}
                  left={buffers.get(shown.against ?? '')}
                  right={buffers.get(shown.file ?? '')}
                  onEdit={(text) => editor.edit(shown.file ?? '', text)}
                  onOpenFile={(path) => editor.open(path, { pin: true })}
                />
              )}
              {shown?.kind === 'outside' && <OutsideBody key={shown.path} tab={shown} />}
              {shown?.kind === 'diff' && (
                <DiffBody
                  key={`${shown.path}:${shown.proposed?.length ?? 0}`}
                  projectId={project.id}
                  tab={shown}
                  onAnswer={(contents) => {
                    ideDiff(shown.path.slice(5), contents);
                    editor.close(shown.path);
                  }}
                />
              )}
              {shown?.kind === 'docker' && visible && (
                <DockerDashboard
                  projectId={project.id}
                  opener={{
                    onTerminal: (command, title) => editor.openTerminal(command, title),
                    onBrowser: (url) => editor.openBrowser(url),
                  }}
                />
              )}
              {file !== null && (
                <FileBody
                  proposal={tabs.find((t) => t.kind === 'diff' && t.file === file)}
                  onAnswerProposal={(tab, contents) => {
                    ideDiff(tab.path.slice(5), contents);
                    editor.close(tab.path);
                  }}
                  onIndent={(label) => setIndents((m) => (m.get(file) === label ? m : new Map(m).set(file, label)))}
                  onOpenChanges={openChangesOf}
                  onLsp={(session) =>
                    setServers((m) => (m.get(file)?.kind === session.kind ? m : new Map(m).set(file, session)))
                  }
                  projectId={project.id}
                  path={file}
                  buffer={buffers.get(file)}
                  mode={isMarkdown(file) ? mdMode : 'code'}
                  onMode={showMarkdown}
                  focused={focused}
                  reveal={focused ? editor.reveal : null}
                  diagnostics={lint?.path === file ? lint.result.diagnostics : undefined}
                  complete={ghostSource(ai, project.id, file)}
                  onChange={(text) => editor.edit(file, text)}
                  onTyping={(read) => editor.editLater(file, read)}
                  onSettle={editor.settle}
                  onCursor={(line, column) => focused && setCursor({ line, column })}
                  onSelect={(view) => reportSelection(view, file)}
                  onOpenFile={(path) => editor.open(path, { pin: true })}
                  onInlineEdit={(view) => {
                    const { from, to } = view.state.selection.main;
                    const point = view.coordsAtPos(to) ?? view.coordsAtPos(from);
                    const box = view.dom.getBoundingClientRect();
                    setAsking({
                      group: group.id,
                      path: file,
                      view,
                      from,
                      to,
                      top: (point?.bottom ?? box.top) - box.top + 6 + 28,
                      left: Math.max(8, Math.min((point?.left ?? box.left) - box.left, box.width - 420)),
                    });
                  }}
                />
              )}
              {asking?.group === group.id && (
                <InlineEdit
                  projectId={project.id}
                  path={asking.path}
                  request={asking}
                  onClose={() => {
                    asking.view.focus();
                    setAsking(null);
                  }}
                />
              )}
            </div>,
          ];
        })}
        {tabs.map((tab) => {
          if (tab.kind !== 'terminal' && tab.kind !== 'chat' && tab.kind !== 'browser' && tab.kind !== 'simulator')
            return null;
          const at = groupOf(tab.path);
          const cell = grid.cell(Math.max(0, at));
          const shown = visible && at >= 0 && groups[at]?.active === tab.path;
          let pane: ReactNode;
          if (tab.kind === 'chat' && tab.agent && CHAT_AGENTS.includes(tab.agent as AgentKind)) {
            pane = (
              <ChatPane
                key={`${tab.path}:${tab.kind}`}
                projectId={project.id}
                project={project}
                chatId={tab.path.slice('chat:'.length)}
                agent={tab.agent as AgentKind}
                workspace={tab.workspace ?? project.path ?? null}
                conversation={tab.conversation ?? null}
                resume={tab.resume ?? false}
                prompt={tab.prompt ?? null}
                notice={tab.notice ?? null}
                mode={String((tab.agent === 'claude' ? claudeMode : codexMode) ?? '') || null}
                visible={shown}
                onConversation={(id) => editor.setConversation(tab.path, id)}
                onOpenFile={(file) => openFromTerminal(file, 1, tab.path.slice('chat:'.length))}
                onSwitch={() => void switchInterface(tab, 'terminal')}
              />
            );
          } else if (tab.kind === 'terminal') {
            pane = (
              <TerminalPane
                tab={tab.path}
                projectId={project.id}
                command={tab.command ?? null}
                dir={tab.dir ?? null}
                agent={tab.agent ?? null}
                member={tab.member ?? null}
                account={tab.account ?? null}
                designServer={tab.designServer ?? false}
                workspace={tab.workspace ?? project.path ?? null}
                visible={shown}
                onTitle={(title) => editor.describe(tab.path, { title })}
                onOpenFile={openFromTerminal}
                onOpenUrl={(url) => editor.openBrowser(url)}
              />
            );
          } else if (tab.kind === 'simulator') {
            pane = <SimulatorPane visible={shown} />;
          } else {
            pane = (
              <BrowserPane
                label={tab.path}
                url={tab.url ?? 'about:blank'}
                visible={shown}
                onDescribe={(info) => editor.describe(tab.path, info)}
                onNewTab={(url) => editor.openBrowser(url)}
                agents={agentTargets}
                focused={at === editor.focus}
              />
            );
          }
          return (
            <div
              key={tab.path}
              data-tab-pane={tab.path}
              style={{ gridColumn: cell.column, gridRow: cell.top + 1 }}
              onMouseDownCapture={() => editor.focusGroup(at)}
              onFocusCapture={() => editor.focusGroup(at)}
              {...(at >= 0 ? dropProps(at) : {})}
              className={`relative min-h-0 min-w-0 flex-col overflow-hidden rounded-b-plate ${shown ? 'flex' : 'hidden'}`}
            >
              {at >= 0 && dropHint(at)}
              {shown &&
                (tab.kind === 'terminal' || tab.kind === 'chat') &&
                tab.agent &&
                CHAT_AGENTS.includes(tab.agent as AgentKind) && (
                  <SubagentsPanel folder={tab.workspace ?? project.path ?? null} tab={tab.path} />
                )}
              {pane}
            </div>
          );
        })}
      </div>

      {comparing && (
        <ComparePicker
          project={project}
          file={comparing}
          onPick={(other) => editor.openCompare(comparing, other)}
          onClose={() => setComparing(null)}
        />
      )}

      {/* The file's state joins the window's quiet status line, as in the editors people know. */}
      {visible && active && buffer?.text !== null && buffer && (
        <StatusBarSlot>
          <span className="flex min-w-0 items-center gap-3 overflow-hidden px-1.5 whitespace-nowrap tabular-nums">
            {/* Saved is the quiet default; only unsaved changes say so. */}
            {dirty(buffer) && <span>Unsaved changes</span>}
            {editor.error && <span className="text-danger">{editor.error}</span>}
            {formatError && (
              <button
                type="button"
                className="truncate text-danger"
                title={formatError}
                onClick={() => setFormatError(null)}
              >
                {formatError}
              </button>
            )}
            {conflictCount > 0 && (
              <button
                type="button"
                title="Go to the next merge conflict (⌥F7)"
                onClick={() => runCommand('nextConflict')}
                className="text-warning hover:underline"
              >
                {conflictCount === 1 ? '1 merge conflict' : `${conflictCount} merge conflicts`}
              </button>
            )}
            {many && <span>Group {focus + 1}</span>}
            {cursor && <span>{`Ln ${cursor.line}, Col ${cursor.column}`}</span>}
            {indents.get(active) && (
              <span title="Indentation: .editorconfig, else the file's, else settings.json">{indents.get(active)}</span>
            )}
            {/* The finer details wait for a wide window: the line stays one line. */}
            <span className="hidden items-center gap-3 min-[1280px]:flex">
              <ServerStatus session={servers.get(active)} />
              {buffer.encoding && (
                <StatusSelect
                  label="Encoding, applied at the next save"
                  value={buffer.encoding}
                  options={ENCODINGS.map((e) => ({ value: e.id, label: e.label }))}
                  onChange={(encoding) => {
                    const picked = ENCODINGS.find((e) => e.id === encoding);
                    if (picked) editor.reformat(active, { encoding: picked.id });
                  }}
                />
              )}
              {buffer.eol && (
                <StatusSelect
                  label="Line endings, applied at the next save"
                  value={buffer.eol}
                  options={[
                    { value: 'lf', label: 'LF' },
                    { value: 'crlf', label: 'CRLF' },
                  ]}
                  onChange={(eol) => editor.reformat(active, { eol: eol === 'crlf' ? 'crlf' : 'lf' })}
                />
              )}
            </span>
            <span>{languageName(active)}</span>
          </span>
        </StatusBarSlot>
      )}
      <DebugConsole visible={visible} />
      <TerminalPanel
        projectId={project.id}
        dir={null}
        state={panel}
        visible={visible}
        onState={onPanel}
        onOpenFile={openFromTerminal}
        onOpenUrl={(url) => editor.openBrowser(url)}
      />
    </div>
  );
}

const TAB_DRAG = 'application/x-ava-tab';

type DropZone = 'center' | 'left' | 'right' | 'top' | 'bottom';

/** Where a dragged tab or file would land: the whole group, or a new group at one of its edges. */
function DropHint({ zone }: { zone: DropZone }) {
  const place = {
    center: 'inset-1',
    left: 'inset-y-1 left-1 right-1/2',
    right: 'inset-y-1 right-1 left-1/2',
    top: 'inset-x-1 top-1 bottom-1/2',
    bottom: 'inset-x-1 bottom-1 top-1/2',
  }[zone];
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute z-20 rounded-md border border-accent/50 bg-accent/10 transition-[inset] duration-100 ${place}`}
    />
  );
}

/** The grid for n groups: two side by side or stacked, three side by side, four in a square. */
type Sizes = { columns: number[]; rows: number[] };
type Split = { axis: keyof Sizes; index: number; at: number };

/** How many columns and rows each shape has. */
function shapeOf(count: number, direction: SplitDirection): { columns: number; rows: number } {
  if (count === 4) return { columns: 2, rows: 2 };
  if (count === 2 && direction === 'rows') return { columns: 1, rows: 2 };
  return { columns: count, rows: 1 };
}

/** The grid for n groups, each column and row its share of the room. */
function gridOf(count: number, direction: SplitDirection, sizes: Sizes) {
  const shape = shapeOf(count, direction);
  const share = (list: number[], n: number) => Array.from({ length: n }, (_, i) => list[i] ?? 1);
  const columns = share(sizes.columns, shape.columns);
  const rows = share(sizes.rows, shape.rows);
  const splits: Split[] = [];
  const cumulative = (list: number[], axis: keyof Sizes) => {
    const total = list.reduce((a, b) => a + b, 0);
    let sum = 0;
    for (let i = 0; i < list.length - 1; i++) {
      sum += list[i] ?? 1;
      splits.push({ axis, index: i, at: sum / total });
    }
  };
  cumulative(columns, 'columns');
  cumulative(rows, 'rows');
  // A square of four, a stack of two, or side by side.
  let cell = (i: number) => ({ column: i + 1, top: 1 });
  if (shape.rows === 2) cell = (i: number) => ({ column: 1, top: i * 2 + 1 });
  if (shape.rows === 2 && shape.columns === 2)
    cell = (i: number) => ({ column: (i % 2) + 1, top: Math.floor(i / 2) * 2 + 1 });
  return {
    columns: columns.map((f) => `minmax(0, ${f}fr)`).join(' '),
    rows: rows.map((f) => `auto minmax(0, ${f}fr)`).join(' '),
    cell,
    splits,
  };
}

/** The shares of the room, per project and shape, remembered. */
function useSizes(projectId: string, shape: string) {
  const key = `ava.editorSizes.${projectId}.${shape}`;
  const read = (): Sizes => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (typeof value === 'object' && value !== null && 'columns' in value && 'rows' in value) {
        const numbers = (list: unknown) =>
          Array.isArray(list) ? list.filter((n): n is number => typeof n === 'number' && n > 0) : [];
        return { columns: numbers(value.columns), rows: numbers(value.rows) };
      }
    } catch {
      // Even shares.
    }
    return { columns: [], rows: [] };
  };
  const [state, setState] = useState<{ key: string; sizes: Sizes }>(() => ({ key, sizes: read() }));
  const sizes = state.key === key ? state.sizes : read();
  const set = (change: (sizes: Sizes) => Sizes) => {
    const next = change(sizes);
    localStorage.setItem(key, JSON.stringify(next));
    setState({ key, sizes: next });
  };
  return [sizes, set] as const;
}

/** A group's tab strip, and the ground between two groups' plates, in pixels. */
const STRIP = 38;
const GAP = 8;

/** A line between two groups, dragged to resize them. */
function SplitHandle({
  split,
  box,
  sizes,
  onSizes,
}: {
  split: Split;
  box: RefObject<HTMLDivElement | null>;
  sizes: number[];
  onSizes: (sizes: number[]) => void;
}) {
  const vertical = split.axis === 'columns';
  // The line sits in the gap between two plates. Rows have a tab strip above each (the lower one a gap lower): the
  // line sits after the first strip and its share of the rest.
  const style: CSSProperties = vertical
    ? { left: `calc((100% - ${GAP}px) * ${split.at} + ${GAP / 2 - 3}px)`, top: 0, bottom: 0, width: 6 }
    : {
        top: `calc(${STRIP}px + (100% - ${2 * STRIP + GAP}px) * ${split.at} + ${GAP / 2 - 3}px)`,
        left: 0,
        right: 0,
        height: 6,
      };
  function drag(event: PointerEvent<HTMLDivElement>) {
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const n = Math.max(sizes.length, split.index + 2);
    const base = Array.from({ length: n }, (_, i) => sizes[i] ?? 1);
    const total = base.reduce((a, b) => a + b, 0);
    const before = base.slice(0, split.index).reduce((a, b) => a + b, 0);
    const pair = (base[split.index] ?? 1) + (base[split.index + 1] ?? 1);
    const move = (e: globalThis.PointerEvent) => {
      const at = vertical
        ? (e.clientX - rect.left - GAP / 2) / (rect.width - GAP)
        : (e.clientY - rect.top - STRIP - GAP / 2) / (rect.height - 2 * STRIP - GAP);
      const first = Math.min(pair * 0.85, Math.max(pair * 0.15, at * total - before));
      const next = [...base];
      next[split.index] = first;
      next[split.index + 1] = pair - first;
      onSizes(next);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', stop);
      document.body.style.cursor = '';
    };
    document.body.style.cursor = vertical ? 'col-resize' : 'row-resize';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', stop);
  }
  return (
    <div
      role="separator"
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      onPointerDown={drag}
      onDoubleClick={() => onSizes([])}
      style={style}
      className={`group/split absolute z-10 ${vertical ? 'cursor-col-resize' : 'cursor-row-resize'}`}
    >
      <span
        className={`absolute bg-accent opacity-0 transition-opacity duration-100 group-hover/split:opacity-100 ${
          vertical ? 'inset-y-0 left-[2.5px] w-px' : 'inset-x-0 top-[2.5px] h-px'
        }`}
      />
    </div>
  );
}

function isMarkdown(path: string): boolean {
  return /\.(md|mdx|markdown)$/i.test(path);
}

/** A group's tabs: drag one to another group to move it there. */
function GroupStrip({
  style,
  className,
  group,
  at,
  focused,
  tabs,
  buffers,
  botOf,
  onActivate,
  onPin,
  onUnpin,
  onClose,
  menu,
  onAdd,
  onSplit,
  onCloseGroup,
  top,
  tools,
  drop,
  dropping,
}: {
  style: CSSProperties;
  className: string;
  group: EditorGroup;
  at: number;
  focused: boolean;
  tabs: EditorTab[];
  buffers: Editor['buffers'];
  /** The bot a team member runs as: an agent's tab shows its face. */
  botOf: (memberId: string | null | undefined) => Bot | null;
  onActivate: (path: string) => void;
  onPin: (path: string) => void;
  onUnpin: (path: string) => void;
  onClose: (path: string) => void;
  /** A tab's menu: on a right click, the context-menu key or Shift+F10. */
  menu: (path: string) => MenuItem[];
  onAdd: (event: MouseEvent) => void;
  onSplit: (event: MouseEvent) => void;
  onCloseGroup?: () => void;
  /** In the top row, where the title bar was: its empty part drags the window. */
  top: boolean;
  /** The project's buttons, at the right end. */
  tools: ReactNode;
  drop: {
    onDragOverCapture: (e: DragEvent) => void;
    onDragLeave: (e: DragEvent) => void;
    onDropCapture: (e: DragEvent) => void;
  };
  dropping: boolean;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const { openMenu, menuKey } = useOverlay();
  // The active tab stays in sight.
  useEffect(() => {
    if (!group.active) return;
    strip.current?.querySelector(`[data-path="${CSS.escape(group.active)}"]`)?.scrollIntoView({ inline: 'nearest' });
  }, [group.active]);
  // Tauri drags the window only from an element that carries the attribute itself: tabs and buttons stay clickable.
  const drag = top ? { 'data-tauri-drag-region': true } : {};
  return (
    <div
      style={style}
      {...drop}
      {...drag}
      className={`flex h-[38px] min-w-0 items-center rounded-t-plate shadow-[inset_0_-1px_0_var(--color-border)] ${className} ${dropping ? 'bg-accent/10' : ''}`}
    >
      {/* The + follows the last tab; when the tabs overflow it stays at the strip's end, over them. */}
      <div
        ref={strip}
        {...drag}
        className="flex min-w-0 flex-1 [scrollbar-width:none] items-center overflow-x-auto pl-1.5"
      >
        <div
          role="tablist"
          aria-label={`Open files, group ${at + 1}`}
          {...drag}
          className="flex shrink-0 items-center gap-0.5"
        >
          {group.paths.map((path) => {
            const tab = tabs.find((t) => t.path === path);
            if (!tab) return null;
            const selected = path === group.active;
            const changed = dirty(buffers.get(path));
            return (
              <div
                key={path}
                data-path={path}
                role="tab"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                title={tabTitle(tab)}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(TAB_DRAG, `${at}:${path}`);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onClick={() => onActivate(path)}
                onDoubleClick={() => onPin(path)}
                onAuxClick={(e) => e.button === 1 && onClose(path)}
                onContextMenu={(e) => openMenu(e, menu(path))}
                onKeyDown={(e) => menuKey(e, () => menu(path))}
                className={`group relative flex h-7 max-w-60 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] pr-1 pl-2.5 text-[12.5px] transition-colors duration-[120ms] ${
                  selected
                    ? `text-foreground ${focused || !onCloseGroup ? 'bg-active' : 'bg-hover'}`
                    : 'text-muted hover:bg-hover hover:text-foreground'
                }`}
              >
                <TabIcon tab={tab} botOf={botOf} />
                <span
                  className={`truncate ${tab.preview ? 'italic' : ''} ${buffers.get(path)?.deleted ? 'text-danger line-through' : ''}`}
                >
                  {tabLabel(tab)}
                </span>
                {tab.pinned && !changed ? (
                  <button
                    type="button"
                    aria-label={`Unpin ${tabLabel(tab)}`}
                    title="Pinned: click to unpin"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUnpin(path);
                    }}
                    className="grid size-5 shrink-0 place-items-center rounded-chip text-muted hover:bg-active hover:text-foreground"
                  >
                    <PushPinIcon className="size-3.5" />
                  </button>
                ) : (
                  <button
                    type="button"
                    aria-label={`Close ${tabLabel(tab)}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onClose(path);
                    }}
                    className={`grid size-5 shrink-0 place-items-center rounded-chip text-muted hover:bg-active hover:text-foreground ${
                      changed || selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    {changed ? <span className="size-1.5 rounded-full bg-foreground/60 group-hover:hidden" /> : null}
                    <XIcon className={`size-3.5 ${changed ? 'hidden group-hover:block' : ''}`} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <div className="sticky right-0 flex shrink-0 bg-[linear-gradient(to_right,transparent,var(--color-panel)_6px)] pr-1 pl-1.5">
          <button
            type="button"
            aria-label="New tab"
            title="New tab: terminal, agent, browser…"
            onClick={onAdd}
            className="grid size-7 place-items-center rounded-control text-muted hover:bg-hover hover:text-foreground"
          >
            <PlusIcon className="size-4" />
          </button>
        </div>
      </div>
      <div {...drag} className="flex shrink-0 items-center gap-0.5 pr-1.5">
        <button
          type="button"
          aria-label="Split the editor"
          title="Split the editor"
          onClick={onSplit}
          className="grid size-7 place-items-center rounded-control text-muted hover:bg-hover hover:text-foreground"
        >
          <SquareSplitHorizontalIcon className="size-4" />
        </button>
        {onCloseGroup && (
          <button
            type="button"
            aria-label={`Close group ${at + 1}`}
            title="Close this group"
            onClick={onCloseGroup}
            className="grid size-7 place-items-center rounded-control text-muted hover:bg-hover hover:text-foreground"
          >
            <XIcon className="size-4" />
          </button>
        )}
        {tools && (
          <>
            <span aria-hidden className="mx-1 h-4 w-px bg-border" />
            {tools}
          </>
        )}
      </div>
    </div>
  );
}

/** A file in a group: its path, then the text, the Markdown preview, or why it does not open. */
function FileBody({
  path,
  buffer,
  mode,
  onMode,
  focused,
  reveal,
  diagnostics,
  complete,
  onChange,
  onTyping,
  onSettle,
  onCursor,
  onSelect,
  onOpenFile,
  onInlineEdit,
  projectId,
  onLsp,
  onOpenChanges,
  onIndent,
  proposal,
  onAnswerProposal,
}: {
  /** An agent's proposed edit of this file, waiting for an answer: reviewed here as in its diff tab. */
  proposal: EditorTab | undefined;
  onAnswerProposal: (tab: EditorTab, contents: string | null) => void;
  projectId: string;
  /** The file's indentation, as the status bar writes it: "Spaces: 2", "Tab size: 4". */
  onIndent: (label: string) => void;
  onLsp: (session: LspSession) => void;
  onOpenChanges: (path: string) => void;
  path: string;
  buffer: Editor['buffers'] extends Map<string, infer B> ? B | undefined : never;
  mode: MarkdownMode;
  onMode: (mode: MarkdownMode) => void;
  focused: boolean;
  reveal: Editor['reveal'];
  diagnostics: LintResult['diagnostics'] | undefined;
  complete: GhostSource | undefined;
  onChange: (text: string) => void;
  /** A large file's edit: its text, when it is wanted; and the moment to take it (the editor lost the focus, or goes). */
  onTyping: (read: () => string) => void;
  onSettle: (path: string) => void;
  onCursor: (line: number, column: number) => void;
  onSelect: (view: EditorView) => void;
  onOpenFile: (path: string) => void;
  onInlineEdit: (view: EditorView) => void;
}) {
  // Decided when the file opens: a file growing past the limit keeps its colours, and its undo history.
  const opened = useRef<{ path: string; plain: string | null } | null>(null);
  if (opened.current?.path !== path) opened.current = null;
  if (!opened.current && buffer && buffer.text !== null) opened.current = { path, plain: plainReason(buffer.text) };
  const plain = opened.current?.plain ?? null;
  const gitGutterOn = useSettingValue('scm.diffDecorations') !== 'none' && plain === null;
  const blameOn = useInlineBlame() && plain === null;
  useEffect(() => () => onSettle(path), [path, onSettle]);
  const onLeave = useMemo(() => [EditorView.domEventHandlers({ blur: () => onSettle(path) })], [path, onSettle]);
  // The staged text, read again when git's state moves (staging, a commit) or the window comes back.
  const [base, setBase] = useState<string | null>(null);
  const [baseRead, setBaseRead] = useState(0);
  useEffect(() => {
    if (!gitGutterOn) return undefined;
    let live = true;
    void api.scmBase(projectId, path).then(
      (text) => live && setBase(text),
      () => live && setBase(null),
    );
    return () => {
      live = false;
    };
  }, [projectId, path, baseRead, gitGutterOn]);
  useEffect(() => watchFolder(projectId, (change) => change.git && setBaseRead((n) => n + 1)), [projectId]);
  useEffect(() => {
    const onFocus = () => setBaseRead((n) => n + 1);
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);
  const saved = !dirty(buffer);
  const git = useMemo(
    () => ({
      base: gitGutterOn ? base : null,
      // Lines of the file as saved: no blame while it has unsaved changes.
      blame: blameOn && saved ? (line: number) => api.scmBlame(projectId, path, line) : null,
      onChanges: () => onOpenChanges(path),
      // One change of the editor's text into the index; the gutter reads the staged text again after.
      stage: (change: LineChange, text: string) =>
        api.scmStageChanges(projectId, path, [change], text, false).then(
          () => setBaseRead((n) => n + 1),
          (error: unknown) => {
            notify.error('Couldn’t stage the change', error);
          },
        ),
    }),
    [gitGutterOn, base, blameOn, saved, projectId, path, onOpenChanges],
  );
  const options = useEditorOptions();
  const editorConfig = useEditorConfig(projectId, path);
  const savedText = buffer?.saved ?? null;
  const indentLabel = useMemo(() => {
    if (savedText === null) return null;
    const indent = indentationOf(options, editorConfig, Text.of(firstLines(savedText, 2000)));
    return indent.tabs ? `Tab size: ${indent.size || options.tabSize}` : `Spaces: ${indent.size}`;
  }, [savedText, options, editorConfig]);
  useEffect(() => {
    if (indentLabel) onIndent(indentLabel);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- onIndent is a new function each render
  }, [indentLabel]);
  const parts = path.split('/');
  // A large Markdown file is not rendered.
  const shownMode = plain ? 'code' : mode;
  // The file's language server, for the notice offering to install a missing one.
  const [server, setServer] = useState<LspSession | null>(null);
  const onServer = useCallback(
    (session: LspSession) => {
      setServer(session);
      onLsp(session);
    },
    [onLsp],
  );
  // The proposal under review, answered as a whole from the path's row.
  const proposalView = useRef<EditorView | null>(null);
  // This file's editor, for the explorer's Outline.
  const fileViewRef = useRef<EditorView | null>(null);
  const reviewing = proposal !== undefined && buffer !== undefined && buffer.text !== null;
  const answerAll = (how: 'accept' | 'reject') => {
    const view = proposalView.current;
    if (!proposal || !view || !buffer || buffer.text === null) return;
    const text = how === 'accept' ? view.state.doc.toString() : getOriginalDoc(view.state).toString();
    onAnswerProposal(proposal, text === buffer.text ? null : text);
  };
  return (
    <>
      <nav
        aria-label="Path"
        className="flex h-8 shrink-0 items-center gap-1.5 overflow-hidden px-4 font-mono text-[11.5px] whitespace-nowrap text-faint"
      >
        {parts.map((part, i) => (
          <span key={`${i}-${part}`} className="flex items-center gap-1.5">
            {i > 0 && <span aria-hidden="true">›</span>}
            <span className={i === parts.length - 1 ? 'font-medium text-muted' : ''}>{part}</span>
          </span>
        ))}
        {plain && (
          <span
            className="ml-auto shrink-0 font-sans"
            title="Colours, the language server, AI suggestions, git marks and linters are off, so it stays quick to edit."
          >
            {plain} · plain text
          </span>
        )}
        {isMarkdown(path) && !plain && (
          <Tabs
            label="Markdown view"
            value={mode}
            options={MARKDOWN_MODES}
            onChange={onMode}
            compact
            className="ml-auto scale-90"
          />
        )}
        {reviewing && (
          <span className="ml-auto flex items-center gap-1 font-sans">
            <Button variant="ghost" className="h-6 px-2 text-xs" onClick={() => answerAll('reject')}>
              Reject all
            </Button>
            <Button variant="ghost" className="h-6 px-2 text-xs" onClick={() => answerAll('accept')}>
              Accept all
            </Button>
          </span>
        )}
      </nav>
      {server?.kind === 'missing' && buffer?.text != null && <ServerNotice session={server} />}
      {buffer?.loading && <SkeletonCode label={`Opening ${baseName(path)}`} />}
      {buffer?.error && <p className="px-4 py-3 text-danger">{buffer.error}</p>}
      {buffer && (buffer.binary || buffer.tooLarge) && isImage(path) && (
        <ImagePreview projectId={projectId} path={path} />
      )}
      {buffer && (buffer.binary || buffer.tooLarge) && !isImage(path) && (
        <div className="grid flex-1 place-items-center text-center text-muted">
          <p className="max-w-sm">
            {buffer.binary
              ? `${baseName(path)} is a binary file: open it with its own app from the explorer’s menu.`
              : `${baseName(path)} is too large to open here (over ${formatBytes(MAX_OPENED)}).`}
          </p>
        </div>
      )}
      {buffer && buffer.text !== null && (
        <div className="flex min-h-0 flex-1">
          {/* Kept while the preview shows, so its history and cursor stay. */}
          {reviewing && (
            <ProposalBody
              key={`${proposal.path}:${proposal.proposed?.length ?? 0}`}
              path={path}
              original={buffer.text}
              proposed={proposal.proposed ?? ''}
              onReady={(view) => (proposalView.current = view)}
              onAnswer={(contents) => onAnswerProposal(proposal, contents)}
            />
          )}
          <div
            className={`min-h-0 min-w-0 flex-1 flex-col ${shownMode === 'preview' || reviewing ? 'hidden' : 'flex'}`}
          >
            <CodeEditor
              key={path}
              path={path}
              text={buffer.text}
              plain={plain !== null}
              reveal={focused ? reveal : null}
              diagnostics={plain ? undefined : diagnostics}
              onChange={onChange}
              onTyping={onTyping}
              onCursor={onCursor}
              onSelect={onSelect}
              complete={complete}
              onInlineEdit={onInlineEdit}
              lsp={plain ? undefined : projectId}
              onLsp={onServer}
              options={plain ? { ...options, indentGuides: false } : options}
              extensions={onLeave}
              editorConfig={editorConfig}
              git={git}
              onReady={(view) => {
                trackFileView(path, view, fileViewRef.current);
                fileViewRef.current = view;
              }}
            />
          </div>
          {shownMode !== 'code' && !reviewing && (
            <div
              className={`flex min-h-0 min-w-0 flex-1 flex-col ${shownMode === 'split' ? 'border-l border-border' : ''}`}
            >
              <MarkdownPreview projectId={projectId} text={buffer.text} path={path} onOpenFile={onOpenFile} />
            </div>
          )}
        </div>
      )}
    </>
  );
}

/**
 * An agent's proposal for a file, in the file's own tab: the proposal over the file as it is, a bar under each change to
 * accept or reject it. The diff tab shows the same proposal; whichever answers first closes both.
 */
function ProposalBody({
  path,
  original,
  proposed,
  onReady,
  onAnswer,
}: {
  path: string;
  original: string;
  proposed: string;
  onReady: (view: EditorView | null) => void;
  onAnswer: (contents: string | null) => void;
}) {
  const options = useEditorOptions();
  const answer = useRef(onAnswer);
  answer.current = onAnswer;
  // Made once, with the file as it was when the proposal came.
  const [extensions] = useState(() => [
    proposalReview({ agent: 'Claude Code', original, onSettled: (contents) => answer.current(contents) }),
  ]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <CodeEditor
        path={path}
        text={proposed}
        original={original}
        controls="none"
        reveal={null}
        onChange={() => {}}
        onCursor={() => {}}
        onReady={onReady}
        options={options}
        extensions={extensions}
      />
    </div>
  );
}

/**
 * A group with nothing open: what the + menu offers (the same items), with going to a file and searching first.
 * Arrow keys move between the rows.
 */
function Empty({ canOpen, items }: { canOpen: boolean; items: MenuItem[] }) {
  const files: MenuItem[] = canOpen
    ? [
        {
          label: 'Go to file',
          icon: FileMagnifyingGlassIcon,
          shortcut: commandShortcut('quickOpen'),
          onSelect: () => runCommand('quickOpen'),
        },
        {
          label: 'Search in files',
          icon: MagnifyingGlassIcon,
          shortcut: commandShortcut('search'),
          onSelect: () => runCommand('search'),
        },
        'separator',
      ]
    : [];
  function move(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled')];
    const at = rows.findIndex((row) => row === document.activeElement);
    const next = rows[(at + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length];
    next?.focus();
    event.preventDefault();
  }
  return (
    <div className="grid flex-1 place-items-center overflow-y-auto p-6">
      <div className="flex w-full max-w-[340px] flex-col gap-4">
        <AvaPet size={56} state="sleeping" interactive className="mx-1.5" />
        <p className="px-2.5 text-muted">
          {canOpen
            ? 'Open a file from the explorer, or start something here.'
            : 'Choose the project’s folder to open its files here.'}
        </p>
        {/* oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- the arrows only move focus between its buttons. */}
        <div role="group" aria-label="Open" onKeyDown={move} className="flex flex-col">
          {[...files, ...items].map((item, i) =>
            item === 'separator' ? (
              <hr key={`separator-${i}`} aria-hidden className="mx-2.5 my-1.5 h-px border-0 bg-border" />
            ) : (
              <button
                key={item.label}
                type="button"
                disabled={item.disabled}
                onClick={item.onSelect}
                className="flex h-8 press items-center gap-2.5 rounded-control px-2.5 text-left text-muted transition-colors duration-[120ms] hover:bg-hover hover:text-foreground focus-visible:bg-hover focus-visible:text-foreground disabled:opacity-50"
              >
                {item.mark ?? (item.icon && <item.icon className="size-4 shrink-0" strokeWidth={1.75} />)}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.shortcut && (
                  <span className="shrink-0 text-xs tracking-wider text-faint">{keyLabel(item.shortcut)}</span>
                )}
              </button>
            ),
          )}
        </div>
      </div>
    </div>
  );
}

/** A file's lines and bytes, for Discord's {total_lines} and {file_size}. */
function measure(text: string | null | undefined): { lines: number | null; size: number | null } {
  if (text === undefined || text === null) return { lines: null, size: null };
  let lines = 1;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lines += 1;
  // Counting the bytes of a large file means writing it all again: its characters are close enough.
  return { lines, size: text.length > 4_000_000 ? text.length : new TextEncoder().encode(text).length };
}

const EMPTY: LintResult = { linters: [], diagnostics: [] };

type MarkdownMode = 'code' | 'split' | 'preview';

const MARKDOWN_MODES: TabOption<MarkdownMode>[] = [
  { id: 'code', label: 'Code', icon: CodeIcon },
  { id: 'split', label: 'Side by side', icon: SquareSplitHorizontalIcon },
  { id: 'preview', label: 'Preview', icon: EyeIcon },
];

let simulatorProbe: Promise<boolean> | null = null;

function tabLabel(tab: EditorTab): string {
  if (tab.kind === 'docker') return 'Docker';
  if (tab.kind === 'simulator') return 'Simulator';
  if (tab.kind === 'terminal' || tab.kind === 'chat') return tab.title || (tab.kind === 'chat' ? 'Chat' : 'Terminal');
  if (tab.kind === 'browser') return tab.title || tab.url || 'New tab';
  if (tab.kind === 'diff' || tab.kind === 'merge' || tab.kind === 'compare' || (tab.kind === 'changes' && tab.commit)) {
    return tab.title || baseName(tab.file ?? tab.path);
  }
  return baseName(tab.path);
}

function tabTitle(tab: EditorTab): string {
  if (tab.kind === 'browser') return `${tab.title ?? ''}\n${tab.url ?? ''}`.trim();
  if (tab.kind === 'terminal') return tab.command?.join(' ') ?? tab.title ?? 'Terminal';
  if (tab.kind === 'compare') return `${tab.against ?? ''} ↔ ${tab.file ?? ''}`;
  if (tab.kind === 'outside') return `${tab.file ?? ''}\nOutside the project’s folder, read only`;
  return tab.path;
}

function TabIcon({ tab, botOf }: { tab: EditorTab; botOf: (memberId: string | null | undefined) => Bot | null }) {
  // An agent's tab shows who works there: its provider's logo, or its bot's face.
  const agent = Object.values(AGENT_KINDS).find((kind) => kind === tab.agent) ?? null;
  const bot = tab.kind === 'terminal' || tab.kind === 'chat' ? botOf(tab.member) : null;
  if (agent || bot) return <AgentMark kind={agent} bot={bot} size={16} />;
  if (tab.kind === 'terminal') return <TerminalWindowIcon className="size-4 shrink-0 text-muted" />;
  if (tab.kind === 'chat') return <ChatsIcon className="size-4 shrink-0 text-muted" />;
  if (tab.kind === 'simulator') return <DeviceMobileIcon className="size-4 shrink-0 text-muted" />;
  if (tab.kind === 'docker') return <DockerIcon className="size-4 shrink-0" style={{ color: BRAND_COLORS.docker }} />;
  if (tab.kind === 'browser') return <GlobeIcon className="size-4 shrink-0 text-muted" />;
  if (tab.kind === 'diff') return <GitDiffIcon className="size-4 shrink-0 text-accent" />;
  if (tab.kind === 'changes') return <GitDiffIcon className="size-4 shrink-0 text-muted" />;
  if (tab.kind === 'compare') return <ArrowsLeftRightIcon className="size-4 shrink-0 text-muted" />;
  if (tab.kind === 'merge') return <GitMergeIcon className="size-4 shrink-0 text-muted" />;
  return <FileIcon name={baseName(tab.path)} className="size-4" />;
}

/** Every agent AVA knows, to tell one from a tab's string. */
const AGENT_KINDS: Record<AgentKind, AgentKind> = {
  claude: 'claude',
  codex: 'codex',
  cursor: 'cursor',
  antigravity: 'antigravity',
  kilo: 'kilo',
};

function agentLabel(kind: string): string {
  return Object.entries(AGENT_NAMES).find(([id]) => id === kind)?.[1] ?? kind;
}

const DIFF_LINE = {
  '+': 'bg-success/10 text-foreground',
  '-': 'bg-danger/10 text-muted line-through',
  ' ': 'text-muted',
} as const;

/** The lines of `before` and `after`, marked removed (-), added (+) or kept, around their common start and end. */
function lineDiff(before: string, after: string): { kind: ' ' | '-' | '+'; text: string }[] {
  const a = before.replace(/\n$/, '').split('\n');
  const b = after.replace(/\n$/, '').split('\n');
  if (before === '') return b.map((text) => ({ kind: '+', text }));
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  return [
    ...a.slice(0, start).map((text) => ({ kind: ' ' as const, text })),
    ...a.slice(start, a.length - end).map((text) => ({ kind: '-' as const, text })),
    ...b.slice(start, b.length - end).map((text) => ({ kind: '+' as const, text })),
    ...a.slice(a.length - end).map((text) => ({ kind: ' ' as const, text })),
  ];
}

/**
 * Ctrl+K's box: what to change. The provider of Settings → AI writes the code, shown as it comes, then as a diff
 * against the selection: accepted, it replaces the selection (or goes in at the cursor) as one undoable change;
 * rejected, nothing changes; or written again.
 */
function InlineEdit({
  projectId,
  path,
  request,
  onClose,
}: {
  projectId: string;
  path: string;
  request: { view: EditorView; from: number; to: number; top: number; left: number };
  onClose: () => void;
}) {
  const ai = useAiSettings();
  const all = useAiProviders();
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState(false);
  const [written, setWritten] = useState('');
  const [proposal, setProposal] = useState<string | null>(null);
  const [via, setVia] = useState<AiChoice | null>(null);
  const [error, setError] = useState<string | null>(null);
  const commitAgent = quickAgent(useSettingValue(COMMIT_AGENT_KEY));
  const commitModel = useSettingValue(COMMIT_MODEL_KEY);
  const run = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  // Disabled while the provider writes, the field gets the keys back after: ↵ accepts, ⌘↵ writes again.
  useEffect(() => {
    if (!busy) input.current?.focus();
  }, [busy]);
  const selection = request.view.state.sliceDoc(request.from, request.to);
  const defaultName = all?.find((p) => p.id === ai.provider)?.name ?? ai.provider;

  function modelFor(provider: AiProviderId): string | null {
    if (provider === commitAgent) return quickModel(commitAgent, commitModel);
    return provider === 'claude' ? 'haiku' : null;
  }

  async function write() {
    const { view, from, to } = request;
    const doc = view.state.doc.toString();
    const mine = ++run.current;
    setBusy(true);
    setError(null);
    setProposal(null);
    let lastError: unknown = null;
    for (const choice of ai.edit) {
      setVia(choice);
      setWritten('');
      try {
        const code = await api.inlineEdit(
          projectId,
          choice.provider,
          modelFor(choice.provider),
          path,
          doc.slice(0, from),
          doc.slice(from, to),
          doc.slice(to),
          instruction,
          (text) => mine === run.current && setWritten((w) => w + text),
        );
        if (mine !== run.current) return;
        setProposal(code);
        setBusy(false);
        return;
      } catch (e) {
        lastError = e;
      }
    }
    if (mine !== run.current) return;
    setError(errorMessage(lastError));
    setBusy(false);
  }

  function accept() {
    if (proposal === null) return;
    const { view, from, to } = request;
    // Applied only if the text it was written for is still there.
    if (view.state.sliceDoc(from, to) !== selection) {
      setError('The code changed meanwhile: write it again.');
      return;
    }
    view.dispatch({
      changes: { from, to, insert: proposal },
      selection: { anchor: from, head: from + proposal.length },
      userEvent: 'input.inlineEdit',
    });
    onClose();
  }

  function close() {
    run.current++;
    onClose();
  }

  const unavailable =
    ai.edit.length === 0
      ? `${defaultName} cannot edit inline${ai.provider === 'ollama' ? '' : ' here'}: pick another provider in Settings › AI completion.`
      : null;
  const shown = proposal ?? written;

  return (
    <div
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        close();
      }}
      className="absolute z-20 flex w-[520px] max-w-[calc(100%-16px)] animate-pop flex-col rounded-lg border border-border-strong bg-panel p-1.5 shadow-[0_8px_24px_rgb(0_0_0/0.25)] outline-none"
      style={{ top: request.top, left: request.left }}
    >
      <div className="flex items-center gap-2 px-1.5">
        <SparkleIcon className={`size-3.5 shrink-0 ${busy ? 'animate-pulse text-accent' : 'text-muted'}`} />
        <input
          ref={input}
          autoFocus
          aria-label="What to change"
          placeholder={request.from === request.to ? 'Write code here…' : 'Change the selection…'}
          value={instruction}
          disabled={busy || unavailable !== null}
          onChange={(e) => setInstruction(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Tab' && proposal !== null) {
              e.preventDefault();
              accept();
            } else if (e.key === 'Enter' && instruction.trim()) {
              e.preventDefault();
              if (proposal !== null && !modKey(e)) accept();
              else void write();
            }
          }}
          className="h-7 flex-1 bg-transparent text-[13px] outline-none placeholder:text-faint"
        />
        <span className="shrink-0 text-[11px] text-faint">
          {busy && `${via?.name ?? defaultName}…`}
          {!busy && proposal === null && (via?.name ?? ai.edit[0]?.name ?? '')}
        </span>
      </div>
      {unavailable && <p className="px-1.5 pt-1 text-xs text-muted">{unavailable}</p>}
      {(busy || proposal !== null) && shown && (
        <pre className="mt-1.5 max-h-72 overflow-auto rounded-md border border-border bg-window py-1 font-mono text-[12px] leading-5">
          {(proposal !== null
            ? lineDiff(selection, proposal)
            : shown.split('\n').map((text) => ({ kind: '+' as const, text }))
          ).map((line, i) => (
            <div key={i} className={`px-2 whitespace-pre ${DIFF_LINE[line.kind]}`}>
              {line.text || ' '}
            </div>
          ))}
        </pre>
      )}
      {proposal !== null && (
        <div className="flex items-center gap-1.5 px-1 pt-1.5">
          <span className="text-[11px] text-faint">
            {via?.fallback ? `By ${via.name}, the fallback` : `By ${via?.name ?? defaultName}`}
          </span>
          <div className="ml-auto flex items-center gap-1.5">
            <Button variant="ghost" onClick={close}>
              Reject <span className="text-faint">Esc</span>
            </Button>
            <Button variant="ghost" onClick={() => void write()}>
              Regenerate <span className="text-faint">{keyLabel('⌘↵')}</span>
            </Button>
            <Button variant="primary" onClick={accept}>
              Accept <span className="opacity-70">↵</span>
            </Button>
          </div>
        </div>
      )}
      {error && <p className="px-1.5 pt-1 text-xs text-danger">{error}</p>}
    </div>
  );
}

/** Claude Code's proposed changes to a file, against the file as it is; edit them, then accept or reject. */
function DiffBody({
  projectId,
  tab,
  onAnswer,
}: {
  projectId: string;
  tab: EditorTab;
  onAnswer: (contents: string | null) => void;
}) {
  const file = tab.file ?? '';
  const [original, setOriginal] = useState<string | null>(null);
  const [text, setText] = useState(tab.proposed ?? '');
  useEffect(() => {
    // A new file has no text before.
    void api.readFile(projectId, file).then(
      (read) => setOriginal(read.text ?? ''),
      () => setOriginal(''),
    );
  }, [projectId, file]);
  return (
    <>
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-accent/5 px-3 text-[13px]">
        <GitDiffIcon className="size-4 shrink-0 text-accent" />
        <span className="min-w-0 truncate">
          <span className="text-muted">Claude Code proposes changes to </span>
          <span className="font-medium">{file}</span>
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <Button variant="ghost" onClick={() => onAnswer(null)}>
            Reject
          </Button>
          <Button variant="primary" onClick={() => onAnswer(text)}>
            Accept
          </Button>
        </div>
      </div>
      {original === null ? (
        <SkeletonCode label={`Opening ${baseName(file)}`} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <CodeEditor
            path={file}
            text={tab.proposed ?? ''}
            original={original}
            reveal={null}
            onChange={setText}
            onCursor={() => {}}
          />
        </div>
      )}
    </>
  );
}

/**
 * A file outside the project's folder that a chat's agent read or wrote, read only under its full path: the backend
 * opens it only if the chat's transcript has it. Without a chat, a source of the program being debugged (a library's,
 * Node's own), shown at the frame's line.
 */
function OutsideBody({ tab }: { tab: EditorTab }) {
  const file = tab.file ?? '';
  const [content, setContent] = useState<Pick<FileContent, 'text' | 'binary'> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const frame = useDebugPart((s) => (!tab.chat && s.outside?.file === file ? s.outside : null));
  useEffect(() => {
    let live = true;
    const reading: Promise<Pick<FileContent, 'text' | 'binary'>> = tab.chat
      ? api.chatFile(tab.chat, file)
      : outsideText(file).then((text) => ({ text, binary: false }));
    void reading.then(
      (read) => live && setContent(read),
      (e: unknown) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [tab.chat, file]);
  const plain = useMemo(() => plainReason(content?.text), [content]);
  let body: ReactNode;
  if (error) body = <p className="px-4 py-3 text-danger">{error}</p>;
  else if (content === null) body = <SkeletonCode label={`Opening ${baseName(file)}`} />;
  else if (content.text === null)
    body = (
      <div className="grid flex-1 place-items-center text-center text-muted">
        <p className="max-w-sm">
          {content.binary
            ? `${baseName(file)} is a binary file.`
            : `${baseName(file)} is too large to open here (over ${formatBytes(MAX_OPENED)}).`}
        </p>
      </div>
    );
  else
    body = (
      <div className="flex min-h-0 flex-1 flex-col">
        <CodeEditor
          path={file}
          text={content.text}
          plain={plain !== null}
          readOnly
          reveal={frame}
          onChange={() => {}}
          onCursor={() => {}}
          {...(plain ? { options: { ...DEFAULT_OPTIONS, indentGuides: false } } : {})}
        />
      </div>
    );
  return (
    <>
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border px-3 text-[13px]">
        <FileIcon name={baseName(file)} className="size-4" />
        {/* Truncated from the left, so the file's name stays; its own direction kept. */}
        <span className="min-w-0 truncate font-mono text-[12px]" dir="rtl" title={file}>
          <bdi>{file}</bdi>
        </span>
        <span className="ml-auto shrink-0 text-muted">
          {plain && `${plain} · plain text · `}Outside the project’s folder · read only
        </span>
      </div>
      {body}
    </>
  );
}

/** A place in a file, for back and forward. */
type Place = { path: string; line: number };

const isImage = (path: string) => /\.(png|jpe?g|gif|webp|avif|bmp|ico|tiff?)$/i.test(path);

/** An image file, shown as it is, on a checkerboard so transparent pixels show. */
function ImagePreview({ projectId, path }: { projectId: string; path: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => {
    let live = true;
    void serveFile(projectId, path).then((served) => live && setUrl(served));
    return () => {
      live = false;
    };
  }, [projectId, path]);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid min-h-0 flex-1 place-items-center overflow-auto bg-[conic-gradient(var(--color-hover)_25%,transparent_0_50%,var(--color-hover)_0_75%,transparent_0)] bg-[length:16px_16px] p-6">
        {url && (
          <img
            src={url}
            alt={baseName(path)}
            onLoad={(e) => setSize({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
            className="max-h-full max-w-full object-contain shadow-sm"
          />
        )}
      </div>
      {size && (
        <p className="shrink-0 border-t border-border px-3 py-1 text-[11px] text-muted tabular-nums">
          {size.width} × {size.height}
        </p>
      )}
    </div>
  );
}

/** Where the install of a language's server is, and whether its notice was put away: follows every step. */
function useInstall(language: string | null) {
  useSyncExternalStore(onInstalls, installsChanged);
  const install = language ? installState(language) : undefined;
  return {
    state: install?.state ?? null,
    message: install?.message ?? '',
    dismissed: language ? isDismissed(language) : false,
  };
}

/**
 * A file whose language server is missing: a quiet line over the code offering to install it into AVA's own folder,
 * never a modal. Its progress and failures show in place; "Not now" puts it away until AVA restarts.
 */
function ServerNotice({ session }: { session: Extract<LspSession, { kind: 'missing' }> }) {
  const install = useInstall(session.language);
  if (install.state === 'done' || (install.dismissed && install.state !== 'running')) return null;
  const blocked = session.plan.blocked;
  return (
    <div
      role="status"
      className="flex h-8 shrink-0 items-center gap-2 border-y border-border bg-plate-2 px-4 text-xs text-muted"
    >
      {install.state === 'running' ? (
        <CircleNotchIcon className="size-3.5 shrink-0 animate-spin text-accent-text motion-reduce:animate-none" />
      ) : (
        <PuzzlePieceIcon className={`size-3.5 shrink-0 ${install.state === 'failed' ? 'text-danger' : 'text-faint'}`} />
      )}
      <span className={`min-w-0 flex-1 truncate ${install.state === 'failed' ? 'text-danger' : ''}`}>
        {noticeText(session, install)}
      </span>
      {install.state !== 'running' && !blocked && (
        <Button
          className="h-6 px-2 text-xs"
          title={`Installs into AVA’s own folder, not globally (${session.plan.how})`}
          onClick={() => void installServer(session.language, session.name)}
        >
          {install.state === 'failed' ? 'Retry' : 'Install'}
        </Button>
      )}
      {install.state !== 'running' && (
        <Button
          variant="ghost"
          className="h-6 px-2 text-xs"
          title={`Turn it off for good in settings.json: "languageServers.${session.language}": false`}
          onClick={() => dismissInstall(session.language)}
        >
          Not now
        </Button>
      )}
    </div>
  );
}

function noticeText(
  session: Extract<LspSession, { kind: 'missing' }>,
  install: { state: string | null; message: string },
) {
  if (install.state === 'running') return install.message;
  if (install.state === 'failed') return `Couldn’t install ${session.name}: ${install.message}`;
  if (session.plan.blocked) return `No ${session.label} language server. ${session.plan.blocked}`;
  return `No ${session.label} language server: install ${session.name} for completions, problems and quick fixes.`;
}

/** The file's language server in the status bar: its name, its install as it runs, or a button that installs it. */
function ServerStatus({ session }: { session: LspSession | undefined }) {
  const install = useInstall(session?.kind === 'missing' ? session.language : null);
  if (session?.kind === 'ready') {
    return (
      <span title="The language server: hover, F12 to go to the definition, ⇧F12 for references, F2 to rename, ⌘. for quick fixes">
        {session.name}
      </span>
    );
  }
  if (session?.kind === 'off') {
    return <span title={`Turned off in settings.json (languageServers)`}>{session.label}: no server</span>;
  }
  if (session?.kind !== 'missing') return null;
  if (install.state === 'running') {
    return (
      <span className="flex items-center gap-1.5" title={install.message}>
        <CircleNotchIcon className="size-3 animate-spin motion-reduce:animate-none" />
        Installing {session.name}
      </span>
    );
  }
  if (session.plan.blocked) return <span title={session.plan.blocked}>No {session.name}</span>;
  return (
    <button
      type="button"
      title={`No ${session.name} on this ${MACHINE}: installs it into AVA’s own folder (${session.plan.how})`}
      onClick={() => void installServer(session.language, session.name)}
      className={`hover:underline ${install.state === 'failed' ? 'text-danger' : 'text-accent-text'}`}
    >
      {install.state === 'failed' ? `Retry installing ${session.name}` : `Install ${session.name}`}
    </button>
  );
}

/** A setting of the open file in the status bar: its value as text, a menu to change it. */
function StatusSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
}) {
  return (
    <select
      aria-label={label}
      title={label}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="[field-sizing:content] cursor-pointer appearance-none rounded-chip bg-transparent px-1 hover:bg-hover hover:text-foreground"
    >
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
