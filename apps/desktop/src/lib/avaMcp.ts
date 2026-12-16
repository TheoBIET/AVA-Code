import type { AvaMcpServer, Project } from './api';

/** AVA's servers in Settings' order, with their tools: what `ava_mcp.rs` lists, for the browser's sample backend. */
const SERVERS: Omit<AvaMcpServer, 'given' | 'reason'>[] = [
  {
    id: 'board',
    name: 'ava-board',
    url: 'http://127.0.0.1:9130/mcp/board',
    about: 'Tasks: list, create, move, comment and claim them.',
    addon: null,
    tools: [
      'list_projects',
      'list_tasks',
      'create_task',
      'update_task',
      'add_comment',
      'archive_task',
      'delete_task',
      'release_task',
      'claim_task',
    ],
  },
  {
    id: 'orchestrator',
    name: 'ava-orchestrator',
    url: 'http://127.0.0.1:9130/mcp/orchestrator',
    about: 'The team: members, bots, messages, handoffs and delegations.',
    addon: null,
    tools: [
      'delegate_task',
      'list_delegations',
      'cancel_delegation',
      'whoami',
      'list_team',
      'send_message',
      'get_messages',
      'list_bots',
      'save_bot',
      'add_to_team',
      'start_member',
      'stop_member',
      'update_member',
    ],
  },
  {
    id: 'ask',
    name: 'ava-ask',
    url: 'http://127.0.0.1:9130/mcp/ask',
    about: "Questions to the user, answered from AVA's inbox.",
    addon: null,
    tools: ['ask_user', 'ask_answer', 'ask_cancel'],
  },
  {
    id: 'memory',
    name: 'ava-memory',
    url: 'http://127.0.0.1:9130/mcp/memory',
    about: "The agents' shared vault: list, search, read and write notes.",
    addon: 'memory',
    tools: ['memory_list', 'memory_search', 'memory_read', 'memory_write'],
  },
  {
    id: 'design',
    name: 'ava-design',
    url: 'http://127.0.0.1:9130/mcp/design',
    about: 'The Design canvas: frames, sections, captures, comments and picks.',
    addon: 'design',
    tools: [
      'design_server_start',
      'design_server_status',
      'design_frames',
      'design_frame_add',
      'design_frame_update',
      'design_frame_remove',
      'design_section_add',
      'design_section_update',
      'design_section_remove',
      'design_capture',
      'design_comments',
      'design_comment_reply',
      'design_comment_resolve',
      'design_picks',
      'design_proof',
      'design_references',
    ],
  },
  {
    id: 'pages',
    name: 'ava-pages',
    url: 'http://127.0.0.1:9130/mcp/pages',
    about: "The project's Overview pages: list, read, write and delete them as YAML.",
    addon: null,
    tools: ['page_list', 'page_read', 'page_write', 'page_delete', 'page_kinds'],
  },
];

/**
 * Whether a project has an add-on, as `ava_mcp::has_addon` says: its chosen ones, or for a project from before add-ons
 * the views its sidebar listed (Design only once placed and shown).
 */
export function hasAddon(project: Pick<Project, 'addons' | 'tabLayout'>, id: string): boolean {
  if (project.addons) return project.addons.includes(id);
  const layout = project.tabLayout;
  if (layout?.order.includes(id)) return !layout.hidden.includes(id);
  return id !== 'design' && id !== 'docker';
}

/** AVA's servers and which ones a project's agents get; `null` for the lead's, which gets every one with tools. */
export function avaServersFor(project: Pick<Project, 'addons' | 'tabLayout'> | null): AvaMcpServer[] {
  return SERVERS.map((server) => {
    let reason: string | null = null;
    if (server.tools.length === 0) reason = 'No tools yet.';
    else if (server.addon && project && !hasAddon(project, server.addon))
      reason = `Add the ${server.addon === 'memory' ? 'Memory' : 'Design'} view to give it.`;
    return { ...server, tools: [...server.tools], given: reason === null, reason };
  });
}
