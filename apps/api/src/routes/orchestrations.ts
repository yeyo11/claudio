import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { changeRequestRefusal, isDeviceActor, parseChangeScope, parseDiffContext, summarizeOrchestration, type Core, type DiffOptions, type LaunchOrigin } from '@claudio/core';
import { agentWords } from '../agent-words.ts';
import { fromChat, grantAfterOverride, spendGate } from './spend.ts';
import { overrideWeakens, refuseWeakerOverride } from './guards.ts';
import type {
  AcceptReviewRequest,
  LaunchOrchestrationTemplateRequest,
  Orchestration,
  OrchestrationSpec,
  PlanRequest,
  RelaunchOrchestrationRequest,
  ResumeOrchestrationRequest,
  SaveOrchestrationTemplateRequest,
  SaveOrchestrationWorkflowRequest,
  TaskHintRequest,
  UpdateOrchestrationTemplateRequest,
  VerifyOrchestrationRequest,
} from '@claudio/shared';
import { NotFoundError } from '@claudio/shared';

/** The file a diff is asked for: required, since a whole-branch diff is not what the panel opens. */
/** The file a diff is asked for: one path, which a repeated parameter would make a list of. */
export const pathOf = (path: unknown): string => {
  if (Array.isArray(path)) throw new Error('path is given more than once');
  if (typeof path !== 'string' || !path) throw new Error('path is required');
  return path;
};

/** The part of a branch's work a summary or a diff is about: all of it, one commit, or what is not committed. */
export interface ScopeQuery {
  commit?: string;
  uncommitted?: string;
}

export interface DiffQuery extends ScopeQuery {
  path?: string;
  context?: string;
}

/** A query integer inside its bounds; anything else is a 400 rather than a silent default */
const boundedInt = (raw: unknown, name: string, min: number, max: number): number => {
  const n = typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(n) || n < min || n > max) {
    throw Object.assign(new Error(`${name} must be an integer from ${String(min)}${max === Number.MAX_SAFE_INTEGER ? ' up' : ` to ${String(max)}`}`), { statusCode: 400 });
  }
  return n;
};

export const diffOptions = (query: DiffQuery): DiffOptions => ({ ...parseChangeScope(query), context: parseDiffContext(query.context) });

/**
 * A graph a chat's token or another device launches never places a task on another device and pins
 * none (docs/mesh-placement.md): the gateway is the person's, and one hop is all it takes.
 */
export const launchOrigin = (req: FastifyRequest): LaunchOrigin => (isDeviceActor(req.actor) || fromChat(req) ? { noPlacement: true } : {});

export const orchestrationRoutes: FastifyPluginAsync<{ core: Core }> = async (app, { core }) => {
  // Over the cap these answer 409 `spend-cap`; the person's override on a graph's own route gives that graph today's pass
  const gate = spendGate(core);
  const graphGate = spendGate(core, { graph: (req) => (req.params as { id: string }).id });

  app.get('/orchestrations', () => core.orchestrator.list().map((o) => summarizeOrchestration(core.orchestrator.view(o))));

  // Through core rather than the orchestrator: a node that names a work item is checked and linked
  app.post<{ Body: OrchestrationSpec }>('/orchestrations', { preHandler: gate }, async (req, reply) => {
    refuseWeakerOverride(core, req, req.body?.guards, 'guards');
    const launched = await core.launchOrchestration(req.body ?? ({} as OrchestrationSpec), launchOrigin(req));
    grantAfterOverride(core, req, launched.id);
    return reply.status(201).send(launched);
  });

  // Runs a planner agent with structured output; can take a couple of minutes.
  app.post<{ Body: PlanRequest }>('/orchestrations/plan', { preHandler: gate }, (req) => core.orchestrator.plan(req.body ?? ({} as PlanRequest)));

  // Starts the planner and returns its chat at once, so the UI can stream the work instead of
  // holding a request open for minutes. The draft is recorded when it finishes either way.
  app.post<{ Body: PlanRequest }>('/orchestrations/plan/start', { preHandler: gate }, async (req, reply) => {
    const planner = core.orchestrator.startPlanAndRecord(req.body ?? ({} as PlanRequest));
    return reply.status(201).send(await core.chats.summaryOf(planner.id));
  });

  // Plans that were generated and never launched — a plan is expensive, losing one should not
  // mean paying for it twice.
  app.get<{ Querystring: { limit?: string } }>('/orchestrations/plans', (req) => {
    const limit = Number(req.query.limit);
    return core.orchestrator.drafts(Number.isFinite(limit) ? limit : undefined);
  });

  app.get<{ Params: { runId: string } }>('/orchestrations/plans/:runId', (req) => core.orchestrator.draft(req.params.runId));

  // Saved graphs. Static segments win over `:id`, so these sit beside `plans` without colliding.
  app.get('/orchestrations/templates', () => core.orchestrator.templates.list());

  app.post<{ Body: SaveOrchestrationTemplateRequest }>('/orchestrations/templates', (req, reply) => {
    refuseWeakerOverride(core, req, req.body?.spec?.guards, 'spec.guards');
    return reply.status(201).send(core.orchestrator.saveTemplate(req.body ?? ({} as SaveOrchestrationTemplateRequest)));
  });

  app.get<{ Params: { templateId: string } }>('/orchestrations/templates/:templateId', (req) => {
    const template = core.orchestrator.templates.get(req.params.templateId);
    if (!template) throw new NotFoundError('template not found');
    return template;
  });

  app.patch<{ Params: { templateId: string }; Body: UpdateOrchestrationTemplateRequest }>('/orchestrations/templates/:templateId', (req) => {
    refuseWeakerOverride(core, req, req.body?.spec?.guards, 'spec.guards');
    return core.orchestrator.templates.update(req.params.templateId, req.body ?? {});
  });

  app.delete<{ Params: { templateId: string } }>('/orchestrations/templates/:templateId', (req) => {
    core.orchestrator.templates.remove(req.params.templateId);
    return { ok: true };
  });

  app.post<{ Params: { templateId: string }; Body: LaunchOrchestrationTemplateRequest }>('/orchestrations/templates/:templateId/launch', { preHandler: gate }, (req, reply) => {
    // What the template carries launches too: a chat cannot start an unguarded graph from a saved one
    if (fromChat(req) && overrideWeakens(core, core.orchestrator.templates.get(req.params.templateId)?.spec.guards)) {
      throw Object.assign(new Error("a chat's token cannot launch a template whose guards are weaker than the default: that is the person's setting"), { statusCode: 403 });
    }
    const launched = core.orchestrator.launchTemplate(req.params.templateId, req.body ?? {}, launchOrigin(req));
    grantAfterOverride(core, req, launched.id);
    return reply.status(201).send(launched);
  });

  app.get<{ Params: { id: string } }>('/orchestrations/:id', (req) => {
    const orch = core.orchestrator.get(req.params.id);
    if (!orch) throw new NotFoundError('orchestration not found');
    return core.orchestrator.view(orch);
  });

  app.get<{ Params: { id: string } }>('/orchestrations/:id/timings', (req) => {
    const timings = core.orchestrationTimings(req.params.id);
    if (!timings) throw new NotFoundError('orchestration not found');
    return timings;
  });

  // The person lets a graph run past today's cap; a chat's token cannot (security.ts), so an agent never grants itself the pass
  app.post<{ Params: { id: string } }>('/orchestrations/:id/spend-pass', (req) => {
    if (fromChat(req)) throw Object.assign(new Error("a chat's token cannot let a graph run past the daily spend cap"), { statusCode: 403 });
    if (!core.orchestrator.get(req.params.id)) throw new NotFoundError('orchestration not found');
    return core.orchestrator.view(core.spend.grantPass(req.params.id) as Orchestration);
  });

  app.post<{ Params: { id: string } }>('/orchestrations/:id/stop', (req) => core.orchestrator.stop(req.params.id));

  // Workers die with the process, so a restart leaves the graph stopped. This picks it up from
  // where it was instead of starting the whole thing over.
  app.post<{ Params: { id: string }; Body: ResumeOrchestrationRequest }>('/orchestrations/:id/resume', { preHandler: graphGate }, (req) => {
    refuseWeakerOverride(core, req, req.body?.guards, 'guards');
    return core.orchestrator.resume(req.params.id, req.body ?? {});
  });

  // What a person decides once a task has used its attempts: try it again, start it over, or give
  // its branch up. And the one thing a running worker takes from the board: a hint.
  app.post<{ Params: { id: string; taskId: string } }>('/orchestrations/:id/tasks/:taskId/retry', { preHandler: graphGate },(req) =>
    core.orchestrator.retryTask(req.params.id, req.params.taskId),
  );

  app.post<{ Params: { id: string; taskId: string } }>('/orchestrations/:id/tasks/:taskId/retry-clean', { preHandler: graphGate },(req) =>
    core.orchestrator.retryTaskClean(req.params.id, req.params.taskId),
  );

  // A finished graph's task, run again with what depends on it
  app.post<{ Params: { id: string; taskId: string } }>('/orchestrations/:id/tasks/:taskId/rerun', { preHandler: graphGate },(req) =>
    core.orchestrator.rerunTask(req.params.id, req.params.taskId),
  );

  app.post<{ Params: { id: string; taskId: string } }>('/orchestrations/:id/tasks/:taskId/skip', (req) =>
    core.orchestrator.skipTask(req.params.id, req.params.taskId),
  );

  app.post<{ Params: { id: string; taskId: string }; Body: TaskHintRequest }>('/orchestrations/:id/tasks/:taskId/hint', (req) =>
    core.orchestrator.hintTask(req.params.id, req.params.taskId, agentWords(req, req.body?.text ?? '')),
  );

  // The same graph with corrections, as a new orchestration that records where it came from. Through
  // core, as a launch is: its nodes still name their work items, and are checked the same way
  app.post<{ Params: { id: string }; Body: RelaunchOrchestrationRequest }>('/orchestrations/:id/relaunch', { preHandler: gate }, async (req, reply) => {
    refuseWeakerOverride(core, req, req.body?.spec?.guards, 'spec.guards');
    const launched = await core.relaunchOrchestration(req.params.id, req.body ?? {}, launchOrigin(req));
    grantAfterOverride(core, req, launched.id);
    return reply.status(201).send(launched);
  });

  // What a worker actually did on disk, from git and from its transcript rather than from what it says
  app.get<{ Params: { id: string; taskId: string }; Querystring: ScopeQuery }>('/orchestrations/:id/tasks/:taskId/changes', (req) =>
    core.changes.taskChanges(req.params.id, req.params.taskId, parseChangeScope(req.query)),
  );

  app.get<{ Params: { id: string; taskId: string }; Querystring: DiffQuery }>('/orchestrations/:id/tasks/:taskId/changes/diff', (req) =>
    core.changes.taskDiff(req.params.id, req.params.taskId, pathOf(req.query.path), diffOptions(req.query)),
  );

  app.get<{ Params: { id: string; taskId: string } }>('/orchestrations/:id/tasks/:taskId/changes/steps', (req) =>
    core.changes.taskSteps(req.params.id, req.params.taskId),
  );

  app.get<{ Params: { id: string; taskId: string } }>('/orchestrations/:id/tasks/:taskId/checklist', (req) =>
    core.changes.taskChecklist(req.params.id, req.params.taskId),
  );

  app.get<{ Params: { id: string }; Querystring: ScopeQuery }>('/orchestrations/:id/integration/changes', (req) =>
    core.changes.integrationChanges(req.params.id, parseChangeScope(req.query)),
  );

  app.get<{ Params: { id: string }; Querystring: DiffQuery }>('/orchestrations/:id/integration/changes/diff', (req) =>
    core.changes.integrationDiff(req.params.id, pathOf(req.query.path), diffOptions(req.query)),
  );

  app.delete<{ Params: { id: string } }>('/orchestrations/:id', (req) => {
    core.orchestrator.remove(req.params.id);
    return { ok: true };
  });

  // Merges the task branches into the graph's integration branch again: after resolving by hand, or
  // for a graph that finished before orchestrations integrated their own work.
  app.post<{ Params: { id: string } }>('/orchestrations/:id/integrate', (req) => core.orchestrator.retryIntegration(req.params.id));

  // A person vouches for a resolution that kept none of a task's changes; a chat's token is refused in security.ts
  app.post<{ Params: { id: string; taskId: string } }>('/orchestrations/:id/tasks/:taskId/accept-resolution', (req) =>
    core.orchestrator.acceptResolution(req.params.id, req.params.taskId, req.actor ?? 'local'),
  );

  // Runs the graph's checks on the integration branch: by hand, or again after a change to it
  app.post<{ Params: { id: string }; Body: VerifyOrchestrationRequest }>('/orchestrations/:id/verify', { preHandler: graphGate },(req) =>
    core.orchestrator.verify(req.params.id, req.body ?? {}),
  );

  // The review gate: its summary, its rounds and one page of a round's findings
  app.get<{ Params: { id: string }; Querystring: { round?: string; blocking?: string; limit?: string; offset?: string } }>('/orchestrations/:id/review', (req) => {
    const { round, blocking, limit, offset } = req.query;
    const detail = core.reviewDetail(req.params.id, {
      ...(round !== undefined ? { round: boundedInt(round, 'round', 1, Number.MAX_SAFE_INTEGER) } : {}),
      ...(blocking !== undefined ? { blocking: blocking === '1' || blocking === 'true' } : {}),
      limit: limit === undefined ? 100 : boundedInt(limit, 'limit', 1, 500),
      offset: offset === undefined ? 0 : boundedInt(offset, 'offset', 0, Number.MAX_SAFE_INTEGER),
    });
    if (!detail) throw Object.assign(new NotFoundError(`orchestration ${req.params.id} not found`), { statusCode: 404 });
    if (!detail.state && detail.rounds.length === 0 && !core.orchestrator.get(req.params.id)?.verificationSpec?.review) {
      throw Object.assign(new Error('this graph has no review gate'), { statusCode: 404 });
    }
    return detail;
  });

  // Only Claudio's own gate runs again, so a chat's token may ask for it; it widens nothing
  app.post<{ Params: { id: string } }>('/orchestrations/:id/review/retry', (req) => core.retryReview(req.params.id));

  // A person's decision, with a written reason; a chat's token is refused in security.ts
  app.post<{ Params: { id: string }; Body: AcceptReviewRequest }>('/orchestrations/:id/review/accept', (req) =>
    core.acceptReview(req.params.id, typeof req.body?.reason === 'string' ? req.body.reason : '', req.actor ?? 'local'),
  );

  // The one step that leaves the machine, so it only ever happens on request
  app.post<{ Params: { id: string } }>('/orchestrations/:id/pull-request', async (req) => {
    try {
      return await core.orchestrator.pullRequest(req.params.id);
    } catch (err) {
      // Why no change request can be opened is the person's to act on: a 4xx with its code, never a 500
      throw changeRequestRefusal(err);
    }
  });

  // The workflow script the graph runs as, or would: generated from the graph, never hand-written
  app.get<{ Params: { id: string } }>('/orchestrations/:id/workflow', (req) => core.orchestrator.workflowScript(req.params.id));

  app.post<{ Params: { id: string }; Body: SaveOrchestrationWorkflowRequest }>('/orchestrations/:id/workflow/save', (req, reply) =>
    reply.status(201).send(core.orchestrator.saveWorkflow(req.params.id, req.body ?? {})),
  );

  app.post<{ Params: { id: string }; Body: { force?: boolean } }>('/orchestrations/:id/worktrees/prune', (req) => ({
    results: core.orchestrator.pruneWorktrees(req.params.id, { force: req.body?.force === true }),
  }));
};
