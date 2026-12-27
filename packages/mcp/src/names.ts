/**
 * The tools of Claudio's own MCP server, by name. A file of its own, with no import, so the core can
 * build an allow list from it without loading the server: a test checks the catalogue in tools.ts
 * against this list, which keeps the two the same.
 */
export const CLAUDIO_MCP_SERVER = 'claudio';

export const CLAUDIO_MCP_READ_TOOL_NAMES = [
  'list_projects',
  'get_overview',
  'get_board',
  'get_work_item',
  'list_milestones',
  'list_orchestrations',
  'get_orchestration',
  'get_orchestration_plan',
  'list_orchestration_templates',
  'get_orchestration_template',
  'list_assistant_proposals',
  'get_team',
  'list_agents',
  'list_flow_runs',
  'get_journal',
  'memory_search',
  'memory_get',
  'list_documents',
  'read_document',
  'list_chats',
  'get_chat',
  'get_usage',
  'list_providers',
  'list_accounts',
  'list_schedules',
  'get_schedule_runs',
  'preview_schedule',
  'run_query',
  'own_read',
  'mesh_claims',
  'mesh_inbox',
  'mesh_channel',
  'mesh_presence',
] as const;

export type ClaudioMcpReadToolName = (typeof CLAUDIO_MCP_READ_TOOL_NAMES)[number];

/** The names as the CLI sees them, which is what `--allowedTools` takes */
export const CLAUDIO_MCP_READ_TOOLS: readonly string[] = CLAUDIO_MCP_READ_TOOL_NAMES.map((name) => `mcp__${CLAUDIO_MCP_SERVER}__${name}`);

/**
 * The tools that change something. Each calls only routes a chat's own token may call (`work`,
 * docs/plans/regression-fixes-2026-10-29.md, C1): no delete, no setting, no account, no security.
 * None is in `--allowedTools` where Claudio's server is the person's (`claudio`): each call reaches the
 * person as a permission prompt in the chat, and a call nobody confirms never reaches the API. The
 * exceptions are {@link CLAUDIO_MCP_PRE_ALLOWED_WRITE_NAMES}, only for the `mesh` toolset, and
 * {@link CLAUDIO_MCP_OWN_PRE_ALLOWED_WRITE_NAMES}, only for the `own` toolset.
 * The `own_*` writes come before the `mesh_*` ones: the private space between the person's own devices
 * is the default way to coordinate (docs/plans/my-devices-channel.md §6.2), so it is listed first.
 */
export const CLAUDIO_MCP_WRITE_TOOL_NAMES = [
  'create_work_item',
  'update_work_item',
  'check_criterion',
  'move_work_item',
  'comment_work_item',
  'retry_flow_run',
  'plan_orchestration',
  'launch_orchestration',
  'stop_orchestration',
  'resume_orchestration',
  'retry_orchestration_task',
  'retry_orchestration_task_clean',
  'rerun_orchestration_task',
  'skip_orchestration_task',
  'message_orchestration_task',
  'verify_orchestration',
  'retry_orchestration_review',
  'relaunch_orchestration',
  'launch_orchestration_template',
  'start_chat',
  'send_chat_message',
  'hint_chat',
  'message_chat_subagent',
  'interrupt_chat',
  'stop_chat',
  'resume_chat',
  'fork_chat',
  'accept_assistant_proposal',
  'discard_assistant_proposal',
  'create_schedule',
  'update_schedule',
  'run_schedule',
  'delete_schedule',
  'own_post',
  'own_send',
  'own_claim',
  'own_release',
  'mesh_claim',
  'mesh_release',
  'mesh_send',
  'mesh_post',
] as const;

export type ClaudioMcpWriteToolName = (typeof CLAUDIO_MCP_WRITE_TOOL_NAMES)[number];

/**
 * The writes that call the person's own orchestration routes (`person`): deleting a graph,
 * integrating it, its pull request, accepting its review gate, the spend pass, the Supervisor's
 * proposals, pruning worktrees, saving its workflow and changing the templates. A chat's token
 * reaches them only while the person has switched Claudio's server on for that chat, which makes it
 * the owner on every `/orchestrations*` route (D12 of docs/plans/claudio-servers.md); the API reads
 * the switch at every call and refuses every other chat, the assistant and the workers included. So
 * they are kept out of the assistant's guide (`CAPABILITIES`), which promises only what it can do.
 * They are writes like the others: never allowed ahead of time, each confirmed by the person.
 */
export const CLAUDIO_MCP_OWNER_TOOL_NAMES = [
  'delete_orchestration',
  'integrate_orchestration',
  'open_orchestration_pull_request',
  'accept_orchestration_review',
  'grant_orchestration_spend_pass',
  'send_supervisor_proposal',
  'dismiss_supervisor_proposal',
  'prune_orchestration_worktrees',
  'save_orchestration_workflow',
  'create_orchestration_template',
  'update_orchestration_template',
  'delete_orchestration_template',
] as const;

export type ClaudioMcpOwnerToolName = (typeof CLAUDIO_MCP_OWNER_TOOL_NAMES)[number];

export type ClaudioMcpToolName = ClaudioMcpReadToolName | ClaudioMcpWriteToolName | ClaudioMcpOwnerToolName;

/**
 * Which tools a server process offers, from `CLAUDIO_MCP_TOOLSETS` (comma separated): `claudio` is the
 * assistant's reads and writes, the `own_*` tools left out; the `mesh*` toolsets are only the coordination of a shared project, and
 * the `own*` toolsets only the private space between the person's own devices
 * (docs/my-devices-channel.md), what an orchestration worker or a flow run is given
 * (docs/mesh-coordination.md#workers-and-flow-runs), at the level the core's table decides
 * (`MESH_TOOLSET_TABLE` and its `own_*` column `OWN_TOOLSET_TABLE`, packages/core/src/coordination/toolset.ts):
 *
 * - `mesh`: the six coordination tools, its two writes allowed ahead of time (a run whose shell already
 *   runs any command unasked, so they widen nothing);
 * - `mesh-ask`: the same six, its writes asking the person as the run's permission mode does;
 * - `mesh-read`: the four reads alone;
 * - `own`, `own-ask`, `own-read`: the same three levels over the five `own_*` tools, where the mesh
 *   column puts them (`own_read` where the mesh reads go, the four writes, and ahead of time, only where
 *   the mesh writes are).
 *
 * Unset, it is `claudio`.
 */
export const CLAUDIO_MCP_TOOLSETS_ENV = 'CLAUDIO_MCP_TOOLSETS';
export const CLAUDIO_MCP_TOOLSET_NAMES = ['claudio', 'mesh', 'mesh-ask', 'mesh-read', 'own', 'own-ask', 'own-read'] as const;
export type ClaudioMcpToolset = (typeof CLAUDIO_MCP_TOOLSET_NAMES)[number];

/**
 * The toolsets an environment value names. Unset or empty is `claudio`, as before toolsets; unknown
 * names are dropped, so a value naming nothing known offers nothing rather than more.
 */
export function toolsetsFrom(value: string | undefined): ClaudioMcpToolset[] {
  if (!value?.trim()) return ['claudio'];
  const named = value
    .split(',')
    .map((part) => part.trim())
    .filter((part): part is ClaudioMcpToolset => (CLAUDIO_MCP_TOOLSET_NAMES as readonly string[]).includes(part));
  return [...new Set(named)];
}

/**
 * The coordination tools, in the catalogue's order: what an agent working beside others in a shared
 * project needs to talk to them (the channel, its inbox, a message) and to see who is there and who
 * works on what. Not `mesh_claim` nor `mesh_release`: Claudio takes and releases a worker's claims
 * itself, so an agent can neither forget one nor hoard one. Every one of them acts only for the chat
 * the server runs in (`CLAUDIO_CHAT_ID`), through routes its own token may already call.
 */
export const CLAUDIO_MCP_MESH_TOOL_NAMES = ['mesh_claims', 'mesh_inbox', 'mesh_channel', 'mesh_presence', 'mesh_send', 'mesh_post'] as const;

/** The coordination tools that only read: what `mesh-read` offers */
export const CLAUDIO_MCP_MESH_READ_TOOL_NAMES = ['mesh_claims', 'mesh_inbox', 'mesh_channel', 'mesh_presence'] as const;

/**
 * The private space between the person's own devices (docs/my-devices-channel.md), in the catalogue's
 * order: one read and four writes. They act for the person, not for a project, so a project role does
 * not apply; each acts only for the chat the server runs in (`CLAUDIO_CHAT_ID`).
 */
export const CLAUDIO_MCP_OWN_TOOL_NAMES = ['own_read', 'own_post', 'own_send', 'own_claim', 'own_release'] as const;

/** The private space's only read: what `own-read` offers */
export const CLAUDIO_MCP_OWN_READ_TOOL_NAMES = ['own_read'] as const;

/**
 * The only writes ever allowed ahead of time: `mesh_send` and `mesh_post` by the `mesh` toolset, and the
 * four `own_*` writes by the `own` toolset. A test holds every pre-allowed list to the reads plus these.
 */
export const CLAUDIO_MCP_PRE_ALLOWED_WRITE_NAMES = ['mesh_send', 'mesh_post'] as const;

/** The `own_*` writes the `own` toolset allows ahead of time, where the table gives the mesh writes too */
export const CLAUDIO_MCP_OWN_PRE_ALLOWED_WRITE_NAMES = ['own_post', 'own_send', 'own_claim', 'own_release'] as const;

const cli = (name: string): string => `mcp__${CLAUDIO_MCP_SERVER}__${name}`;

/** All six coordination tools as the CLI names them */
export const CLAUDIO_MCP_MESH_TOOLS: readonly string[] = CLAUDIO_MCP_MESH_TOOL_NAMES.map(cli);

/** The four coordination reads as the CLI names them */
export const CLAUDIO_MCP_MESH_READ_TOOLS: readonly string[] = CLAUDIO_MCP_MESH_READ_TOOL_NAMES.map(cli);

/** The five `own_*` tools as the CLI names them */
export const CLAUDIO_MCP_OWN_TOOLS: readonly string[] = CLAUDIO_MCP_OWN_TOOL_NAMES.map(cli);

/** The tool names a toolset offers */
export function toolNamesOf(toolset: ClaudioMcpToolset): readonly string[] {
  if (toolset === 'mesh' || toolset === 'mesh-ask') return CLAUDIO_MCP_MESH_TOOL_NAMES;
  if (toolset === 'mesh-read') return CLAUDIO_MCP_MESH_READ_TOOL_NAMES;
  if (toolset === 'own' || toolset === 'own-ask') return CLAUDIO_MCP_OWN_TOOL_NAMES;
  if (toolset === 'own-read') return CLAUDIO_MCP_OWN_READ_TOOL_NAMES;
  // The `own_*` tools come only with an `own*` toolset: the core adds `own-ask` to `claudio` where the
  // chat's repository has a scope and the person has another device, so a chat that would only ever be
  // answered `404 my-devices.no-scope` or `409 my-devices.alone` is never offered them
  const own: readonly string[] = CLAUDIO_MCP_OWN_TOOL_NAMES;
  return [...CLAUDIO_MCP_READ_TOOL_NAMES, ...CLAUDIO_MCP_WRITE_TOOL_NAMES, ...CLAUDIO_MCP_OWNER_TOOL_NAMES].filter((name) => !own.includes(name));
}

/** The writes a toolset allows ahead of time: only `mesh` and `own` allow any */
function preAllowedWritesOf(toolset: ClaudioMcpToolset): readonly string[] {
  if (toolset === 'mesh') return CLAUDIO_MCP_PRE_ALLOWED_WRITE_NAMES;
  if (toolset === 'own') return CLAUDIO_MCP_OWN_PRE_ALLOWED_WRITE_NAMES;
  return [];
}

/**
 * The tools allowed ahead of time (`--allowedTools`) for a process with these toolsets: every read it
 * offers, the two coordination writes only under `mesh`, and the four `own_*` writes only under `own`.
 * Every other write asks.
 */
export function allowedToolsFor(toolsets: readonly ClaudioMcpToolset[]): string[] {
  const reads: readonly string[] = CLAUDIO_MCP_READ_TOOL_NAMES;
  const allowed = toolsets.flatMap((toolset) => toolNamesOf(toolset).filter((name) => reads.includes(name) || preAllowedWritesOf(toolset).includes(name)));
  return [...new Set(allowed)].map(cli);
}

/**
 * Every write as the CLI names it, the owner's orchestration writes included: none is ever "always
 * allowed", and none is pre-allowed but {@link CLAUDIO_MCP_PRE_ALLOWED_WRITE_NAMES} under `mesh` and
 * {@link CLAUDIO_MCP_OWN_PRE_ALLOWED_WRITE_NAMES} under `own`
 */
export const CLAUDIO_MCP_WRITE_TOOLS: readonly string[] = [...CLAUDIO_MCP_WRITE_TOOL_NAMES, ...CLAUDIO_MCP_OWNER_TOOL_NAMES].map(cli);

/** Whether the CLI's name for a tool is one of Claudio's write tools */
export const isClaudioMcpWriteTool = (toolName: string): boolean => CLAUDIO_MCP_WRITE_TOOLS.includes(toolName);
