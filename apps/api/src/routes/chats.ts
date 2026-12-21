import { resolve } from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import type { Core } from '@claudio/core';
import { AccountSwitchRefusal, chatToMarkdown, DEFAULT_ORIGINS, exportFilename, parseChangeScope } from '@claudio/core';
import type {
  CancelCommandRequest,
  ChatInterruptRequest,
  ChatMcpToggle,
  ChatClaudioMcpToggle,
  ChatMessageRequest,
  CompactChatRequest,
  ContextDetail,
  CreateChatNoteRequest,
  ChatOrigin,
  ChatSettingsUpdate,
  ChatState,
  ExportFormat,
  ForkChatRequest,
  BridgeReport,
  HintRequest,
  NewChatRequest,
  PermissionDecision,
  PermissionMode,
  ResumeChatRequest,
  RunEvent,
  RunWorkflowRequest,
  SwitchChatAccountRequest,
  SubagentMessageRequest,
  SwitchChatAccountResponse,
  UsageBucket,
} from '@claudio/shared';
import { agentWords } from '../agent-words.ts';
import { claudioMcpChat } from '../security.ts';
import { sendToolMedia } from '../inline-media.ts';
import { openStream } from '../sse.ts';
import { spendGate } from './spend.ts';
import { diffOptions, pathOf, type DiffQuery, type ScopeQuery } from './orchestrations.ts';
import { NotFoundError } from '@claudio/shared';

const PERMISSION_MODES: readonly PermissionMode[] = ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'];
const ORIGINS: readonly ChatOrigin[] = ['claudio', 'external', 'orchestration', 'internal', 'api'];
const STATES: readonly ChatState[] = ['working', 'waiting', 'idle'];

/** Chats a list answers with when it names no limit, and the most one page holds: a client pages for more */
const CHATS_PAGE = 200;
const CHATS_PAGE_MAX = 1_000;

/** An optional non-negative integer query parameter. Shared, so no route invents its own paging. */
export function count(value: string | undefined, name: string): number | undefined {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error(`${name} must be a non-negative integer`);
  return n;
}

/** A comma-separated list of known values; anything else is a mistake worth saying so about. */
function listOf<T extends string>(value: string | undefined, known: readonly T[], name: string): T[] | undefined {
  if (value === undefined || value === '') return undefined;
  return value.split(',').map((item) => {
    const found = known.find((k) => k === item.trim());
    if (!found) throw new Error(`${name} must be one of ${known.join(', ')}`);
    return found;
  });
}

/** An optional calendar day, `YYYY-MM-DD`. */
function dayOf(value: string | undefined, name: string): string | undefined {
  if (value === undefined || value === '') return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value))) throw new Error(`${name} must be a day as YYYY-MM-DD`);
  return value;
}

/** A day range from `from` and `to`, both optional and both checked. */
function rangeOf(query: { from?: string; to?: string }): { from?: string; to?: string } {
  const from = dayOf(query.from, 'from');
  const to = dayOf(query.to, 'to');
  if (from && to && from > to) throw new Error('from must not be after to');
  return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/**
 * A new chat's body, checked for the fields that reach a path or the CLI's arguments as text: a
 * number or a list there crashed deep in the spawn, and the caller's mistake came back as a 500.
 */
function newChatBody(body: unknown): NewChatRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('the body must be a JSON object with a prompt');
  const fields = body as Record<string, unknown>;
  // Core says when neither a prompt nor an attachment was sent: a chat may open with a file alone
  for (const key of ['prompt', 'cwd', 'worktree', 'name', 'provider', 'workspaceId', 'agent'] as const) {
    if (fields[key] !== undefined && fields[key] !== null && typeof fields[key] !== 'string') throw new Error(`${key} must be text`);
  }
  const { attachments } = fields;
  if (attachments !== undefined && attachments !== null && (!Array.isArray(attachments) || attachments.some((a) => typeof a !== 'string'))) {
    throw new Error('attachments must be a list of upload ids');
  }
  return body as NewChatRequest;
}

export const chatRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  const { chats } = core;
  const known = async (id: string): Promise<void> => {
    if (!(await chats.get(id))) throw new NotFoundError('chat not found');
  };

  // A page at a time, newest activity first: `after` is the `updatedAt~id` of the last chat of the
  // previous page (also sent as `x-next-cursor`), and `x-total-count` says how many the filter matches
  app.get<{ Querystring: { project?: string; loose?: string; origin?: string; workers?: string; state?: string; assistant?: string; limit?: string; after?: string } }>(
    '/chats',
    async (req, reply) => {
      const { project, loose, origin, workers, state, assistant, limit, after } = req.query;
      if (workers !== undefined && workers !== '0' && workers !== '1') throw new Error('workers must be 0 or 1');
      if (assistant !== undefined && assistant !== '1') throw new Error('assistant must be 1');
      const [wanted] = listOf(state, STATES, 'state') ?? [];
      const page = await chats.page({
        origins: listOf(origin, ORIGINS, 'origin') ?? DEFAULT_ORIGINS,
        ...(loose === '1' ? { project: null } : project ? { project } : {}),
        ...(workers === '0' ? { workers: false } : {}),
        ...(wanted ? { state: wanted } : {}),
        ...(assistant === '1' ? { assistant: true } : {}),
        limit: Math.min(count(limit, 'limit') || CHATS_PAGE, CHATS_PAGE_MAX),
        ...(after ? { after } : {}),
      });
      void reply.header('x-total-count', String(page.total));
      if (page.next) void reply.header('x-next-cursor', page.next);
      return page.chats;
    },
  );

  app.get<{ Querystring: { from?: string; to?: string } }>('/usage', (req) => chats.usage(rangeOf(req.query)));

  app.get<{ Querystring: { bucket?: string; from?: string; to?: string } }>('/usage/series', (req) => {
    const bucket = req.query.bucket ?? 'day';
    if (bucket !== 'day' && bucket !== 'week') throw new Error('bucket must be day or week');
    return chats.usageSeries(bucket satisfies UsageBucket, rangeOf(req.query));
  });

  app.get<{ Querystring: { from?: string; to?: string } }>('/usage/breakdown', (req) => chats.usageBreakdown(rangeOf(req.query)));

  app.get<{ Params: { id: string }; Querystring: { format?: string } }>('/chats/:id/export', async (req, reply) => {
    const format = req.query.format ?? 'markdown';
    if (format !== 'markdown' && format !== 'json') throw new Error('format must be markdown or json');
    const exported = await chats.export(req.params.id);
    const kind: ExportFormat = format;
    void reply.header('content-disposition', `attachment; filename="${exportFilename(exported.chat, kind)}"`);
    if (kind === 'json') return exported;
    return reply.type('text/markdown; charset=utf-8').send(chatToMarkdown(exported.chat, exported.entries));
  });

  app.post<{ Body: NewChatRequest }>('/chats', { preHandler: spendGate(core) }, async (req, reply) => {
    const parsed = newChatBody(req.body);
    const body = parsed.prompt === undefined ? parsed : { ...parsed, prompt: agentWords(req, parsed.prompt) };
    // A model the provider does not list is refused before anything starts (`400 model-unknown`)
    if (typeof body.model === 'string') await chats.checkModel(body.provider, body.model);
    // An agent is a name checked against the folder's own: the file `--agents` reads is one Claudio writes, never a path of the body's
    if (typeof body.agent === 'string' && body.agent) {
      const { agentsFile: _path, ...rest } = body as NewChatRequest & { agentsFile?: unknown };
      const launch = await core.agents.launch(resolve(body.cwd ?? core.config.workspaceDir), body.agent);
      return reply.status(201).send(await chats.create({ ...rest, ...launch }));
    }
    return reply.status(201).send(await chats.create(body));
  });

  app.get<{ Params: { id: string }; Querystring: { sidechains?: string; limit?: string; before?: string } }>('/chats/:id', (req) =>
    chats.detail(req.params.id, {
      includeSidechains: req.query.sidechains === '1',
      ...(req.query.limit !== undefined ? { limit: Number(req.query.limit) } : {}),
      ...(req.query.before !== undefined ? { before: Number(req.query.before) } : {}),
    }),
  );

  // What the chat changed on disk: a worktree's git changes, and the files its own tool calls wrote
  app.get<{ Params: { id: string }; Querystring: ScopeQuery }>('/chats/:id/changes', (req) => core.changes.chatChanges(req.params.id, parseChangeScope(req.query)));

  app.get<{ Params: { id: string }; Querystring: DiffQuery }>('/chats/:id/changes/diff', (req) =>
    core.changes.chatDiff(req.params.id, pathOf(req.query.path), diffOptions(req.query)),
  );

  // Every edit of the transcript, each with its patch and the sentence written before it
  app.get<{ Params: { id: string } }>('/chats/:id/changes/steps', (req) => core.changes.chatSteps(req.params.id));

  app.get<{ Params: { id: string } }>('/chats/:id/checklist', (req) => core.changes.chatChecklist(req.params.id));

  app.get<{ Params: { id: string }; Querystring: { q?: string; sidechains?: string } }>('/chats/:id/search', (req) =>
    chats.search(req.params.id, req.query.q ?? '', { includeSidechains: req.query.sidechains === '1' }),
  );

  app.post<{ Params: { id: string }; Body: ResumeChatRequest }>('/chats/:id/resume', { preHandler: spendGate(core) }, async (req) => {
    // A confined API chat is continued with messages while it lives, and by `/v1`; its policy is not reopened here (D14)
    if (core.runtime.get(req.params.id)?.policy) throw Object.assign(new Error('a confined API chat cannot be resumed here: start a new chat'), { statusCode: 409 });
    const asked = req.body ?? ({} as ResumeChatRequest);
    const body = typeof asked.prompt === 'string' ? { ...asked, prompt: agentWords(req, asked.prompt) } : asked;
    // As for a start: a model the chat's provider does not list is refused before a process starts on it
    if (typeof body.model === 'string') await chats.checkModelOf(req.params.id, body.provider, body.model);
    return chats.resume(req.params.id, body);
  });

  app.post<{ Params: { id: string }; Body: ForkChatRequest }>('/chats/:id/fork', { preHandler: spendGate(core) }, async (req, reply) => {
    const given = req.body ?? ({} as ForkChatRequest);
    const asked = typeof given.prompt === 'string' ? { ...given, prompt: agentWords(req, given.prompt) } : given;
    // A fork keeps its source's Claudio MCP server, which makes it the owner on every orchestration
    // route (D12 of docs/plans/claudio-servers.md). A chat that is not such a chat itself (a worker of
    // a graph, a chat without the server) would mint one by forking the person's, with a prompt of its
    // own: its fork starts without the server, which only the person switches on
    const body = req.actor?.startsWith('chat:') && !claudioMcpChat(core, req.actor) ? { ...asked, claudioMcp: false } : asked;
    if (typeof body.model === 'string') await chats.checkModelOf(req.params.id, body.provider, body.model);
    return reply.status(201).send(await chats.fork(req.params.id, body));
  });

  // A person moves a chat to another account: at once when idle, after the turn when working
  app.post<{ Params: { id: string }; Body: SwitchChatAccountRequest }>('/chats/:id/account', async (req): Promise<SwitchChatAccountResponse> => {
    const asked = req.body as Partial<SwitchChatAccountRequest> | undefined;
    const accountId = asked?.accountId;
    if (typeof accountId !== 'string' || accountId.trim() === '') throw Object.assign(new Error('accountId is required'), { statusCode: 400 });
    if (asked?.once !== undefined && typeof asked.once !== 'boolean') throw Object.assign(new Error('once must be a boolean'), { statusCode: 400 });
    try {
      return await chats.switchAccount(req.params.id, accountId, req.actor ?? 'person', { once: asked?.once === true });
    } catch (err) {
      if (!(err instanceof AccountSwitchRefusal)) throw err;
      const missing = err.code === 'chat-not-found' || err.code === 'account-not-found';
      throw Object.assign(new Error(err.message), missing ? { statusCode: 404 } : { statusCode: 409, reason: err.code });
    }
  });

  // A person chooses to wait for the reset
  app.post<{ Params: { id: string } }>('/chats/:id/wait', (req, reply) => {
    if (!core.runtime.get(req.params.id)) throw new NotFoundError('chat not found');
    if (!core.runtime.atLimit(req.params.id)) throw Object.assign(new Error('this chat has not reached a limit'), { statusCode: 409 });
    const move = core.rotation.waitFor(req.params.id);
    if (!move) throw Object.assign(new Error('this chat is already waiting'), { statusCode: 409 });
    return reply.status(201).send(move);
  });

  // A message to a chat that is mid-turn was accepted before the cap closed: it is queued delivery, not a new start
  const midTurn = spendGate(core, { inFlight: (req) => core.runtime.get((req.params as { id: string }).id)?.status === 'busy' });
  app.post<{ Params: { id: string }; Body: ChatMessageRequest }>('/chats/:id/messages', { preHandler: midTurn }, (req) =>
    chats.send(req.params.id, {
      text: agentWords(req, req.body?.text ?? ''),
      attachments: Array.isArray(req.body?.attachments) ? req.body.attachments : [],
      // Checked to be a UUID by the service: the CLI takes it as the message's own id
      ...(req.body?.id !== undefined ? { id: req.body.id } : {}),
    }),
  );

  app.post<{ Params: { id: string } }>('/chats/:id/stop', (req) => chats.stop(req.params.id));

  app.post<{ Params: { id: string }; Body: ChatInterruptRequest | undefined }>('/chats/:id/interrupt', (req) =>
    chats.interrupt(req.params.id, req.body?.messageId !== undefined ? { messageId: req.body.messageId } : {}),
  );

  // A hint sent over HTTP is a person's: the Supervisor's own go through core, marked as automatic
  app.post<{ Params: { id: string }; Body: HintRequest | undefined }>('/chats/:id/hint', (req) =>
    chats.hint(req.params.id, agentWords(req, typeof req.body?.text === 'string' ? req.body.text : ''), { source: 'person' }),
  );

  // Withdraws a message the agent has not read yet (`cancel_async_message`): 409 once it has
  app.delete<{ Params: { id: string; messageId: string } }>('/chats/:id/messages/:messageId', (req) => chats.cancelMessage(req.params.id, req.params.messageId));

  app.post<{ Params: { id: string; toolUseId: string }; Body: CancelCommandRequest }>('/chats/:id/commands/:toolUseId/cancel', (req) =>
    chats.cancelCommand(req.params.id, req.params.toolUseId, req.body ?? {}),
  );

  // The agent is asked to remove what it scheduled: the CLI offers no other way (docs/scheduled-turns.md)
  app.post<{ Params: { id: string; jobId: string } }>('/chats/:id/scheduled/:jobId/cancel', (req) => chats.cancelScheduled(req.params.id, req.params.jobId));

  // Sends a foreground call of the running turn to the background (`background_tasks`), so the agent reads what waits
  app.post<{ Params: { id: string; toolUseId: string } }>('/chats/:id/commands/:toolUseId/background', (req) => chats.backgroundCall(req.params.id, req.params.toolUseId));

  // The MCP servers of a live chat, connectors included, as its process reports them now
  app.get<{ Params: { id: string } }>('/chats/:id/mcp', (req) => chats.mcpServers(req.params.id));

  // Switches one of them on or off in the running process; the CLI keeps the choice for the folder
  app.put<{ Params: { id: string; name: string }; Body: ChatMcpToggle }>('/chats/:id/mcp/:name', (req) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
    return chats.toggleMcpServer(req.params.id, req.params.name, enabled);
  });

  // Claudio's own server in a live chat, pushed to the process (`mcp_set_servers`) and kept on the chat for its next processes
  app.put<{ Params: { id: string }; Body: ChatClaudioMcpToggle }>('/chats/:id/claudio-mcp', (req) => {
    const enabled = req.body?.enabled;
    if (typeof enabled !== 'boolean') throw new Error('enabled must be a boolean');
    return chats.setClaudioMcp(req.params.id, enabled);
  });

  // What fills the chat's window, asked of the live process; no process or a CLI that cannot answer is a 200 that says so
  app.get<{ Params: { id: string }; Querystring: { detail?: string } }>('/chats/:id/context', (req) => {
    const { detail } = req.query;
    if (detail !== undefined && detail !== 'summary' && detail !== 'full') throw new Error('detail must be summary or full');
    return core.context.usage(req.params.id, (detail ?? 'summary') satisfies ContextDetail);
  });

  // A paid turn the person chose: a refusal is a 409 whose `code` says why
  app.post<{ Params: { id: string }; Body: CompactChatRequest }>('/chats/:id/compact', async (req, reply) =>
    reply.status(202).send(await core.context.compact(req.params.id, req.body ?? {}, req.actor ?? null)),
  );

  app.get<{ Params: { id: string } }>('/chats/:id/compactions', async (req) => {
    await known(req.params.id);
    return core.context.compactions(req.params.id);
  });

  app.get<{ Params: { id: string } }>('/chats/:id/notes', async (req) => {
    await known(req.params.id);
    return core.notes.list(req.params.id);
  });

  app.post<{ Params: { id: string }; Body: CreateChatNoteRequest }>('/chats/:id/notes', async (req, reply) => {
    await known(req.params.id);
    const body: unknown = req.body;
    const from = typeof body === 'object' && body !== null ? (body as { from?: unknown }).from : undefined;
    if (from === 'agent') return reply.status(202).send(await core.notes.requestFromAgent(req.params.id, req.actor ?? null));
    if (from === 'summary') {
      const entryUuid = (body as { entryUuid?: unknown }).entryUuid;
      if (typeof entryUuid !== 'string' || !entryUuid) throw new Error('entryUuid must be a string');
      return reply.status(201).send(await core.notes.fromSummary(req.params.id, entryUuid));
    }
    throw new Error('from must be agent or summary');
  });

  app.delete<{ Params: { id: string; noteId: string } }>('/chats/:id/notes/:noteId', async (req, reply) => {
    await known(req.params.id);
    if (!core.db.deleteNote(req.params.id, req.params.noteId)) throw new NotFoundError('note not found');
    return reply.status(204).send();
  });

  app.patch<{ Params: { id: string }; Body: ChatSettingsUpdate }>('/chats/:id', (req) => {
    const { permissionMode, model } = req.body ?? {};
    // A live process cannot change how hard it thinks: a new effort applies from the next one, on resume
    if ('effort' in (req.body ?? {})) throw new Error('effort cannot change on a live chat: give it when the chat is resumed');
    if (permissionMode !== undefined && !PERMISSION_MODES.includes(permissionMode)) {
      throw new Error(`permissionMode must be one of ${PERMISSION_MODES.join(', ')}`);
    }
    if (model !== undefined && typeof model !== 'string') throw new Error('model must be a string');
    return chats.updateSettings(req.params.id, { permissionMode, model });
  });

  app.delete<{ Params: { id: string } }>('/chats/:id', async (req) => {
    await chats.remove(req.params.id);
    return { ok: true };
  });

  // Terminal output of a background session, which the CLI keeps and the transcripts do not.
  app.get<{ Params: { id: string } }>('/chats/:id/logs', async (req) => ({ logs: await chats.logs(req.params.id) }));

  // Server-Sent Events: replays buffered events after `since`, then streams live ones.
  app.get<{ Params: { id: string }; Querystring: { since?: string } }>('/chats/:id/stream', (req, reply) => {
    if (!chats.streams(req.params.id)) throw new NotFoundError('chat not found');
    const lastEventId = Number(req.headers['last-event-id'] ?? req.query.since ?? 0) || 0;

    const stream = openStream(req, reply);
    // Ephemeral `partial` events carry no SSE id, so Last-Event-ID always points at a stored event
    const write = (event: RunEvent) => stream.send(event, event.kind === 'partial' ? {} : { id: event.seq });

    // Subscribe before replaying so nothing is lost in between; the client dedupes by seq.
    stream.onClose(chats.subscribe(req.params.id, write));
    for (const event of chats.events(req.params.id, lastEventId)) write(event);
    // Partials after the first are appends: someone joining mid-block needs the text so far
    const snapshot = chats.partialSnapshot(req.params.id);
    if (snapshot) write(snapshot);
  });

  // What the CLI is holding until someone decides: tool calls, questions, plans. The chat's event
  // stream carries a notice when one arrives, so the UI does not have to poll to notice it.
  app.get<{ Params: { id: string } }>('/chats/:id/permissions', (req) => core.permissions.list(req.params.id));

  app.post<{ Params: { id: string; requestId: string }; Body: PermissionDecision }>('/chats/:id/permissions/:requestId', (req) => {
    const { behavior, message, updatedInput, updatedPermissions } = req.body ?? ({} as PermissionDecision);
    if (behavior !== 'allow' && behavior !== 'deny') throw new Error("behavior must be 'allow' or 'deny'");
    if (updatedPermissions !== undefined && !Array.isArray(updatedPermissions)) throw new Error('updatedPermissions must be an array');
    // Scoped to the chat in the path: the id alone would let any chat answer any pending request
    return core.permissions.answer(req.params.requestId, { behavior, message, updatedInput, updatedPermissions }, req.params.id);
  });

  // Branches of a chat: what it delegated, read from its stream while it runs and from the files
  // the CLI writes beside its transcript otherwise, so a chat started from a terminal has them too.
  app.get<{ Params: { id: string } }>('/chats/:id/subagents', (req) => chats.subagents(req.params.id));

  app.get<{ Params: { id: string } }>('/chats/:id/tasks', (req) => chats.backgroundTasks(req.params.id));

  app.get<{ Params: { id: string } }>('/chats/:id/workflows', (req) => chats.workflows(req.params.id));

  app.get<{ Params: { id: string; taskId: string }; Querystring: { offset?: string } }>('/chats/:id/tasks/:taskId/output', (req) =>
    chats.taskOutput(req.params.id, req.params.taskId, { offset: count(req.query.offset, 'offset') }),
  );

  // A subagent's whole conversation, from the transcript the CLI keeps for it beside the chat's.
  app.get<{ Params: { id: string; agentId: string }; Querystring: { after?: string } }>('/chats/:id/subagents/:agentId', async (req) => {
    const detail = await chats.agentTranscript(req.params.id, req.params.agentId, { after: count(req.query.after, 'after') });
    if (!detail) throw new NotFoundError('subagent not found');
    return detail;
  });

  // An image or a PDF one of its tools gave back, from the transcript the result is in: the chat's
  // own, or with `agent` (and `workflow`) a subagent's. The page asks with an `<img>`, so by `?token=`
  app.get<{ Params: { id: string; toolUseId: string; index: string }; Querystring: { agent?: string; workflow?: string } }>('/chats/:id/media/:toolUseId/:index', async (req, reply) => {
    const { id, toolUseId } = req.params;
    const { agent, workflow } = req.query;
    if (workflow && !agent) throw new Error('workflow needs the agent it launched');
    const index = count(req.params.index, 'index') ?? 0;
    const media = await chats.toolMedia(id, toolUseId, index, { ...(agent ? { agentId: agent } : {}), ...(workflow ? { workflowId: workflow } : {}) });
    return sendToolMedia(reply, media, `${toolUseId}-${index}`);
  });

  // A person's words straight to one subagent, carried by the chat's `claudio-bridge` mod
  // (docs/agent-messages.md). A chat's token may not write to its own subagents: the security gate refuses it
  // `via: 'lead'` hands them to the lead to pass on instead, when the bridge cannot carry them
  app.post<{ Params: { id: string; agentId: string }; Body: SubagentMessageRequest | undefined }>('/chats/:id/subagents/:agentId/messages', (req) => {
    const text = agentWords(req, typeof req.body?.text === 'string' ? req.body.text : '');
    const via: unknown = req.body?.via;
    if (via !== undefined && via !== 'lead') throw Object.assign(new Error("via must be 'lead' when given"), { statusCode: 400 });
    return via === 'lead' ? chats.relayToAgent(req.params.id, req.params.agentId, text, { source: 'person' }) : chats.messageAgent(req.params.id, req.params.agentId, text, { source: 'person' });
  });

  app.delete<{ Params: { id: string; agentId: string; messageId: string } }>('/chats/:id/subagents/:agentId/messages/:messageId', (req) =>
    chats.withdrawAgentMessage(req.params.id, req.params.agentId, req.params.messageId),
  );

  // The bridge's own two routes: only the chat's own token, from this machine (the security gate)
  app.get<{ Params: { id: string }; Querystring: { wait?: string } }>('/chats/:id/bridge/next', (req, reply) => {
    const wait = req.query.wait === undefined || req.query.wait === '' ? 0 : Number(req.query.wait);
    if (!Number.isFinite(wait) || wait < 0) throw new Error('wait must be a number of seconds from 0');
    // A poll whose caller went away takes nothing: what it would have taken waits for the next one
    const gone = new AbortController();
    reply.raw.once('close', () => gone.abort());
    return chats.bridgeNext(req.params.id, wait, gone.signal);
  });

  app.post<{ Params: { id: string; messageId: string }; Body: BridgeReport | undefined }>('/chats/:id/bridge/:messageId', async (req, reply) => {
    const body = req.body;
    if (!body || typeof body.isDelivered !== 'boolean') throw new Error('isDelivered must be a boolean');
    if (body.reason !== undefined && typeof body.reason !== 'string') throw new Error('reason must be a string');
    chats.bridgeReport(req.params.id, req.params.messageId, { isDelivered: body.isDelivered, ...(body.reason !== undefined ? { reason: body.reason } : {}) });
    return reply.status(204).send();
  });

  // The same for an agent a workflow launched, which the CLI files under the workflow's own id.
  app.get<{ Params: { id: string; workflowId: string; agentId: string }; Querystring: { after?: string } }>(
    '/chats/:id/workflows/:workflowId/agents/:agentId',
    async (req) => {
      const detail = await chats.agentTranscript(req.params.id, req.params.agentId, {
        workflowId: req.params.workflowId,
        after: count(req.query.after, 'after'),
      });
      if (!detail) throw new NotFoundError('workflow agent not found');
      return detail;
    },
  );

  // What Claude actually loaded (tools, MCP, agents, skills, plugins…) per directory, from the latest chat started there
  app.get<{ Querystring: { cwd?: string } }>('/environments', (req) => {
    const all = core.runtime.environments.latest();
    return req.query.cwd ? all.filter((e) => e.cwd === req.query.cwd) : all;
  });

  // The aggregates the inbox needs: a hung command is worth seeing wherever it is, whichever chat sent it.
  app.get('/tasks', () => chats.allBackgroundTasks());

  app.get('/subagents', () => chats.allSubagents());

  app.get('/workflows', () => chats.allWorkflows());

  app.get<{ Querystring: { cwd?: string } }>('/workflows/saved', (req) => core.workflowDefinitions(req.query.cwd || undefined));

  app.post<{ Body: RunWorkflowRequest }>('/workflows/saved/run', { preHandler: spendGate(core) }, async (req, reply) =>
    reply.status(201).send(await core.runWorkflow(req.body ?? ({} as RunWorkflowRequest))),
  );
};
