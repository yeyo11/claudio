import { errorMessage, type ClaudioEvent, type PersonIntake, type WorkItem } from '@claudio/shared';
import type { Db } from './db.ts';
import type { SharedProjects } from './shared-projects.ts';
import type { WorkItemService } from './work-items.ts';

/*
 * Intake (plan §3.1, docs/mesh-shared-projects.md "Intake"): an item of a shared project is assigned
 * to a person, and what happens next is that person's own Claudio's decision, under the intake they
 * set for the project:
 *
 * - `manual`: nothing; the item shows in *For you* and waits for them;
 * - `flow`: the project's flow by column takes it, as if it had just entered its column, and another
 *   member's later moves of it start the run of its new column too (the flow starts nothing on
 *   another member's write otherwise);
 * - `agent`: a chat starts on it as the named agent definition ("Work on it" with `agent`).
 *
 * Only the device their intake names acts, so two of the person's devices never both start a run.
 * An item an agent assigned (any member's agent, the person's own included) waits for the person
 * whatever the intake: otherwise an agent's follow-up item would start the next agent, without end.
 * An item arrives once: `intake_arrivals` keeps one row per item while the person is one of its
 * assignees, with what was done, and the row goes when they stop being one.
 */

/** Why an item an agent assigned waits for the person whatever their intake */
export const AGENT_ASSIGNED = 'an agent assigned it: it waits for a person, so no agent starts another';

/** What the intake did with an item that arrived */
export type IntakeOutcome = 'waiting' | 'flow' | 'flow-off' | 'agent' | 'failed' | 'elsewhere' | 'skipped';

export interface IntakeArrival {
  itemId: string;
  projectId: string;
  mode: PersonIntake['mode'];
  outcome: IntakeOutcome;
  detail: string | null;
  arrivedAt: string;
}

export interface IntakeServiceOptions {
  db: Db;
  shared: Pick<SharedProjects, 'isShared' | 'isLinking' | 'intakeOf'>;
  items: Pick<WorkItemService, 'find'>;
  observe(listener: (event: ClaudioEvent) => void): () => void;
  /** This device's person id, when it has one */
  person(): string | null;
  /** Hands an item to its project's flow; false when that flow is off */
  admitToFlow(itemId: string): boolean;
  /** Starts a chat on the item as the agent ("Work on it") */
  startAgent(itemId: string, agent: string): Promise<void>;
  log?(message: string): void;
}

export class IntakeService {
  private off: (() => void) | null = null;
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly opts: IntakeServiceOptions) {}

  start(): void {
    if (this.off) return;
    this.off = this.opts.observe((event) => this.observe(event));
  }

  async stop(): Promise<void> {
    this.off?.();
    this.off = null;
    await this.settled();
  }

  /** Resolves once every start the intake made has ended: for tests */
  async settled(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending]);
  }

  /** What the intake did with an item, while the person is one of its assignees */
  arrival(itemId: string): IntakeArrival | null {
    const row = this.opts.db.connection.prepare('SELECT * FROM intake_arrivals WHERE item_id = ?').get(itemId) as
      | { item_id: string; project_id: string; mode: string; outcome: string; detail: string | null; arrived_at: string }
      | undefined;
    if (!row) return null;
    return {
      itemId: row.item_id,
      projectId: row.project_id,
      mode: row.mode === 'flow' || row.mode === 'agent' ? row.mode : 'manual',
      outcome: row.outcome as IntakeOutcome,
      detail: row.detail,
      arrivedAt: row.arrived_at,
    };
  }

  private observe(event: ClaudioEvent): void {
    if (event.type !== 'workitem.created' && event.type !== 'workitem.updated' && event.type !== 'workitem.moved') return;
    if (!this.opts.shared.isShared(event.projectId)) return;
    if (event.type === 'workitem.updated' && !event.changes.includes('assignees')) return;
    // Out of the event: the shared projects write a whole read of the log before anything starts
    const itemId = event.itemId;
    const fromMember = event.type === 'workitem.moved' && event.status !== event.previousStatus && Boolean(event.actor.person);
    // Sharing or joining writes the whole board at once: what was assigned before is recorded, not acted on
    const before = this.opts.shared.isLinking(event.projectId);
    setImmediate(() => {
      try {
        if (event.type === 'workitem.moved') {
          if (fromMember && !before) this.moved(itemId);
        } else this.assigned(itemId, before);
      } catch (error) {
        this.opts.log?.(`intake: ${itemId}: ${errorMessage(error)}`);
      }
    });
  }

  /** An item made or reassigned: it arrives when this person became one of its assignees */
  private assigned(itemId: string, before: boolean): void {
    const item = this.opts.items.find(itemId);
    const me = this.opts.person();
    const sql = this.opts.db.connection;
    if (!item || !me) return;
    if (!isAssigned(item, me)) {
      sql.prepare('DELETE FROM intake_arrivals WHERE item_id = ?').run(itemId);
      return;
    }
    if (this.arrival(itemId)) return;
    const intake = this.opts.shared.intakeOf(item.projectId, me);
    const { outcome, detail } = before
      ? { outcome: 'skipped' as const, detail: 'on the board before this device shared or joined the project' }
      : intake.mode !== 'manual' && this.assignedByAgent(itemId)
        ? { outcome: 'waiting' as const, detail: AGENT_ASSIGNED }
        : this.act(item, intake);
    sql
      .prepare('INSERT OR IGNORE INTO intake_arrivals (item_id, project_id, mode, outcome, detail, arrived_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(itemId, item.projectId, intake.mode, outcome, detail, new Date().toISOString());
  }

  /**
   * Whether an agent made the item's newest assignment (or created it, assigned): any member's, this
   * person's own included. Such an item waits for the person: an agent whose item started another
   * agent here would make a chain of runs nobody asked for, each spending this person's quota.
   */
  private assignedByAgent(itemId: string): boolean {
    const row = this.opts.db.connection
      .prepare("SELECT actor_kind FROM work_item_history WHERE item_id = ? AND change IN ('assignees', 'assignee', 'created') ORDER BY seq DESC LIMIT 1")
      .get(itemId) as { actor_kind: string } | undefined;
    return row?.actor_kind === 'agent';
  }

  /** Another member moved an item this person's flow took: the run of its new column starts */
  private moved(itemId: string): void {
    const item = this.opts.items.find(itemId);
    const me = this.opts.person();
    if (!item || !me || !isAssigned(item, me) || item.status === 'done') return;
    const intake = this.opts.shared.intakeOf(item.projectId, me);
    if (intake.mode === 'flow' && intake.here) this.opts.admitToFlow(itemId);
  }

  private act(item: WorkItem, intake: PersonIntake): { outcome: IntakeOutcome; detail: string | null } {
    if (intake.mode === 'manual') return { outcome: 'waiting', detail: null };
    if (!intake.here) return { outcome: 'elsewhere', detail: intake.device };
    if (item.status === 'done' || item.type === 'epic') return { outcome: 'skipped', detail: item.type === 'epic' ? 'an epic groups work' : 'the item is done' };
    if (intake.mode === 'flow') return this.opts.admitToFlow(item.id) ? { outcome: 'flow', detail: null } : { outcome: 'flow-off', detail: "the project's flow is off" };
    const agent = intake.agent ?? '';
    const started = this.opts
      .startAgent(item.id, agent)
      .catch((error: unknown) => {
        const detail = errorMessage(error).slice(0, 500);
        this.opts.db.connection.prepare("UPDATE intake_arrivals SET outcome = 'failed', detail = ? WHERE item_id = ?").run(detail, item.id);
        this.opts.log?.(`intake: the agent ${agent} did not start on ${item.key}: ${detail}`);
      })
      .finally(() => this.pending.delete(started));
    this.pending.add(started);
    return { outcome: 'agent', detail: agent };
  }
}

/** Whether the person is one of the item's assignees, by their id or as this device's person */
export function isAssigned(item: Pick<WorkItem, 'assignees'>, me: string | null): boolean {
  return item.assignees.some((a) => a.kind === 'person' && (a.person === undefined || a.person === me));
}
