import { FolderIcon, HouseIcon } from '@getnothing/icons';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { CHAT_AGENTS } from '@/lib/agentInterface';
import { AGENT_NAMES, type AgentKind, type HomeChat as Conversation, api } from '@/lib/api';
import { keep, peek } from '@/lib/cache';
import { playHomeChat, sampleHomeHistory } from '@/lib/demoHomeChat';
import { baseName, formatAgo } from '@/lib/format';
import { native } from '@/lib/native';
import { notify } from '@/lib/notify';
import { useAgents } from '@/lib/useAgents';

import { AgentMark } from './AgentMark';
import { ChatPane, stopChat } from './ChatPane';
import { useOverlay } from './Overlay';
import { SessionGrid, SessionTile } from './SessionGrid';
import { SidebarSlot } from './SidebarSlot';
import { Select } from './ui';

/** The conversation open last, to come back to. */
const OPEN_KEY = 'ava.home.chat';
/** The agent and account a new conversation starts with: the last ones picked. */
const AGENT_KEY = 'ava.home.chat.agent';
const ACCOUNT_KEY = 'ava.home.chat.account';
const TITLE_LENGTH = 60;

/** The agent a new conversation starts with: the last one picked. */
function lastAgent(): AgentKind {
  const saved = localStorage.getItem(AGENT_KEY);
  return CHAT_AGENTS.find((k) => k === saved) ?? 'claude';
}

function newConversation(agent: AgentKind, account: string | null): Conversation {
  const now = Date.now();
  return {
    id: `home-${crypto.randomUUID()}`,
    agent,
    account,
    folder: null,
    conversation: null,
    title: '',
    createdAt: now,
    updatedAt: now,
  };
}

function titleOf(text: string): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line;
}

/**
 * Home's chat: the lead, the user's own agent (Claude Code, Codex, OpenCode, Kilo, Cursor or Antigravity: their account,
 * their model, an internal one through OpenCode) across every project, with
 * the boards and the memory. It hands out work, starts members and answers for the whole week. The chat is the
 * projects' chat (`ChatPane`) without a project; its conversations are listed in the sidebar and resumed where they
 * stopped. A new one picks its agent, account and folder before the first message.
 */
export function HomeChat() {
  const { overview } = useAgents();
  const { confirm } = useOverlay();
  const [chats, setChats] = useState<Conversation[] | null>(() => peek('home.chats'));
  const [openId, setOpenId] = useState<string | null>(() => localStorage.getItem(OPEN_KEY));
  const [draft, setDraft] = useState<Conversation>(() =>
    newConversation(lastAgent(), localStorage.getItem(ACCOUNT_KEY)),
  );
  // Which agents are installed: a new conversation offers those.
  const installed = useMemo(
    () => CHAT_AGENTS.filter((kind) => overview?.agents.some((a) => a.kind === kind && a.path) ?? true),
    [overview],
  );

  const load = useCallback(() => {
    api.homeChats().then(
      (list) => setChats(keep('home.chats', list)),
      () => setChats((c) => c ?? []),
    );
  }, []);
  useEffect(load, [load]);

  const saved = chats?.find((c) => c.id === openId) ?? null;
  const chat = saved ?? draft;
  const isDraft = saved === null;
  // A draft on an agent that is not installed moves to one that is.
  const firstInstalled = installed[0];
  if (isDraft && firstInstalled && !installed.includes(draft.agent)) {
    setDraft({ ...draft, agent: firstInstalled, account: null });
  }

  function open(id: string | null) {
    setOpenId(id);
    if (id) localStorage.setItem(OPEN_KEY, id);
    else localStorage.removeItem(OPEN_KEY);
  }

  function save(next: Conversation) {
    setChats((list) => [next, ...(list ?? []).filter((c) => c.id !== next.id)]);
    api.homeChatSave(next).then(
      (list) => setChats(keep('home.chats', list)),
      (e: unknown) => notify.error('Couldn’t keep the conversation', e, { id: 'home-chat-save' }),
    );
  }

  function startNew() {
    setDraft(newConversation(draft.agent, draft.account));
    open(null);
  }

  function changeDraft(change: Partial<Conversation>) {
    const next = { ...draft, ...change };
    if (change.agent) localStorage.setItem(AGENT_KEY, change.agent);
    if (change.account !== undefined) {
      if (change.account) localStorage.setItem(ACCOUNT_KEY, change.account);
      else localStorage.removeItem(ACCOUNT_KEY);
    }
    // Another agent or place is another conversation: the chat starts again.
    setDraft({ ...next, id: `home-${crypto.randomUUID()}`, conversation: null });
  }

  async function remove(target: Conversation) {
    const sure = await confirm({
      title: `Delete “${target.title || 'Untitled'}”?`,
      body: `AVA forgets the conversation. ${AGENT_NAMES[target.agent]} keeps its own log of it.`,
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!sure) return;
    await stopChat(target.id);
    if (target.id === openId) startNew();
    setChats((list) => (list ?? []).filter((c) => c.id !== target.id));
    api.homeChatDelete(target.id).then(
      (list) => setChats(keep('home.chats', list)),
      (e: unknown) => notify.error('Couldn’t delete the conversation', e),
    );
  }

  const onConversation = (id: string) => {
    if (isDraft) setDraft((d) => (d.id === chat.id ? { ...d, conversation: id } : d));
    else if (saved.conversation !== id) save({ ...saved, conversation: id });
  };

  const onSent = (text: string) => {
    const now = Date.now();
    if (isDraft) {
      save({ ...draft, title: titleOf(text) || 'Untitled', updatedAt: now });
      open(draft.id);
    } else {
      save({ ...saved, updatedAt: now });
    }
  };

  const accounts = overview?.agents.find((a) => a.kind === chat.agent)?.accounts ?? [];

  return (
    <div className="flex min-h-0 flex-1 animate-enter">
      <SidebarSlot>
        <SessionGrid
          title="Conversations"
          label="Conversations with your agent"
          layoutKey="ava.home.chat.layout"
          // Every conversation wears the same agent mark: the grid's marks alone would not tell them apart.
          defaultLayout="list"
          count={chats?.length ?? 0}
          loading={chats === null}
          onNew={startNew}
          newLabel="New conversation"
        >
          {(chats ?? []).map((c) => (
            <SessionTile
              key={c.id}
              selected={c.id === chat.id}
              onSelect={() => open(c.id)}
              mark={(size) => (
                <AgentMark
                  kind={c.agent}
                  size={size}
                  ring={c.id === chat.id ? 'var(--ava-selected)' : 'var(--ava-glass-ring)'}
                />
              )}
              name={c.title || 'Untitled'}
              detail={[AGENT_NAMES[c.agent], formatAgo(c.updatedAt / 1000)].join(' · ')}
              title={[c.title || 'Untitled', AGENT_NAMES[c.agent], c.folder ?? 'Home folder'].join(' · ')}
              menu={() => [
                { label: 'Open', onSelect: () => open(c.id) },
                'separator',
                {
                  label: 'Copy conversation id',
                  disabled: !c.conversation,
                  onSelect: () => void navigator.clipboard.writeText(c.conversation ?? ''),
                },
                { label: 'Delete conversation…', danger: true, onSelect: () => void remove(c) },
              ]}
            />
          ))}
        </SessionGrid>
      </SidebarSlot>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {installed.length === 0 ? (
          <div className="grid flex-1 place-items-center">
            <p className="max-w-sm text-center text-muted">
              Home’s chat runs your own agent: Claude Code, Codex, OpenCode, Kilo, Cursor or Antigravity. Install one,
              then sign it in from Settings, Agents.
            </p>
          </div>
        ) : (
          <>
            {isDraft && (
              <NewChatBar
                chat={draft}
                agents={installed}
                accounts={accounts.map((a) => ({ id: a.id, label: a.email ?? a.label, active: a.active }))}
                onChange={changeDraft}
              />
            )}
            <ChatPane
              key={chat.id}
              projectId=""
              chatId={chat.id}
              agent={chat.agent}
              account={chat.account}
              workspace={chat.folder}
              conversation={chat.conversation}
              resume={false}
              prompt={null}
              notice={null}
              mode={null}
              visible
              home
              title={chat.title || 'New conversation'}
              demoPlay={native ? null : { history: sampleHomeHistory(chat.id), play: playHomeChat }}
              onConversation={onConversation}
              onSent={onSent}
              onOpenFile={() => {}}
            />
          </>
        )}
      </div>
    </div>
  );
}

/** A new conversation's agent, account and folder, chosen before its first message. */
function NewChatBar({
  chat,
  agents,
  accounts,
  onChange,
}: {
  chat: Conversation;
  agents: AgentKind[];
  accounts: { id: string; label: string; active: boolean }[];
  onChange: (change: Partial<Conversation>) => void;
}) {
  async function pickFolder() {
    const folder = await api.pickFolder(chat.folder).catch(() => null);
    if (folder) onChange({ folder });
  }
  return (
    <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3 text-[13px]">
      <span className="text-muted">New conversation with</span>
      <div role="radiogroup" aria-label="Agent" className="flex min-w-0 items-center gap-1 overflow-x-auto">
        {agents.map((kind) => (
          <button
            key={kind}
            type="button"
            role="radio"
            aria-checked={chat.agent === kind}
            onClick={() => chat.agent !== kind && onChange({ agent: kind, account: null })}
            className={`flex h-7 press items-center gap-1.5 rounded-control px-2 ${
              chat.agent === kind ? 'selected font-medium' : 'text-muted hover:bg-hover hover:text-foreground'
            }`}
          >
            <AgentMark kind={kind} size={16} />
            {AGENT_NAMES[kind]}
          </button>
        ))}
      </div>
      {accounts.length > 1 && (
        <Select
          aria-label="Account"
          value={chat.account ?? ''}
          onChange={(e) => onChange({ account: e.target.value || null })}
        >
          <option value="">The active account</option>
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </Select>
      )}
      <span className="flex-1" />
      <button
        type="button"
        onClick={() => void pickFolder()}
        title={chat.folder ?? 'It works in your home folder: choose another'}
        className="flex h-7 press items-center gap-1.5 rounded-control px-2 text-muted hover:bg-hover hover:text-foreground"
      >
        {chat.folder ? <FolderIcon className="size-4" /> : <HouseIcon className="size-4" />}
        {chat.folder ? baseName(chat.folder) : 'Home folder'}
      </button>
      {chat.folder && (
        <button
          type="button"
          onClick={() => onChange({ folder: null })}
          className="h-7 press rounded-control px-2 text-muted hover:bg-hover hover:text-foreground"
        >
          Use the home folder
        </button>
      )}
    </div>
  );
}
