import type { ChatScheduledFire, ChatScheduleSource, TranscriptEntry } from '@claudio/shared';
import { nextFire, parseCron } from './cron.ts';

/*
 * The turns a chat's agent scheduled in its CLI process, read only from what the CLI documents: the
 * inputs of `CronCreate`, `CronDelete` and `ScheduleWakeup` and their structured outputs
 * (`tool_use_result` on the stream; https://code.claude.com/docs/en/agent-sdk/typescript, "Tool Output
 * Types"), and `CronList`'s list. The CLI keeps them in the process alone ("Tasks only fire while Claude
 * Code is running and idle", https://code.claude.com/docs/en/scheduled-tasks#limitations), so this is
 * per process: a new process starts with none (docs/scheduled-turns.md).
 */

/** How long after the person last wrote to a chat Claudio keeps its process up for what its agent scheduled. Read when used, so a test can shorten it. */
export const scheduledKeepMs = (): number => Number(process.env.CLAUDIO_SCHEDULED_KEEP_MS ?? 24 * 60 * 60_000);

/**
 * How early a fire may come against the time the CLI gave: a one-shot task on the hour or the half
 * hour runs up to 90 s early (scheduled-tasks#when-a-one-shot-task-runs-early); a little more for the
 * stream's own delay.
 */
const EARLY_MS = 2 * 60_000;

/**
 * A one-shot fire this far past its time, with no turn matched to it, is taken as gone: the CLI fires a
 * missed task once when it is idle again, and a turn longer than this is rare. Recurring jobs run late
 * by at most 30 minutes (scheduled-tasks#how-late-a-recurring-task-runs), which this covers too.
 */
const STALE_MS = 35 * 60_000;

/** A recurring job's age at which the CLI ends it, when its output does not say (`maxAgeMs`, CLI 2.1.330+: 30 days) */
const DEFAULT_MAX_AGE_MS = 30 * 24 * 60 * 60_000;

const TOOLS = new Set(['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup']);

export interface PendingFire {
  id: string;
  source: ChatScheduleSource;
  prompt: string;
  cron: string | null;
  recurring: boolean;
  /** Epoch ms; null when neither the CLI nor the cron says */
  nextFireAt: number | null;
  /** When the CLI ends a recurring job by itself */
  expiresAt: number | null;
  cancelling: boolean;
}

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The next match of a cron in the machine's local time, the zone the CLI reads it in; null for one it cannot read */
function cronNext(cron: string | null, after: number): number | null {
  if (!cron) return null;
  try {
    return nextFire(parseCron(cron), after);
  } catch {
    return null;
  }
}

/** The CLI's id in `CronCreate`'s text ("Scheduled one-shot task baea83e3 (…)"), for a result that carried no structured output */
const idInText = (text: string): string | null => /\btask ([0-9a-f]{8})\b/i.exec(text)?.[1] ?? null;

export class ScheduledFires {
  private readonly calls = new Map<string, { name: string; input: Record<string, unknown> }>();
  private readonly fires = new Map<string, PendingFire>();
  /** What the keep-alive limit counts from: the person's last message to the chat, or the process's start */
  private anchor: number;

  constructor(now = Date.now()) {
    this.anchor = now;
  }

  /** The person wrote to the chat: what its agent scheduled is kept another full window from now */
  touch(now = Date.now()): void {
    this.anchor = Math.max(this.anchor, now);
  }

  get size(): number {
    return this.fires.size;
  }

  keptUntil(): number {
    return this.anchor + scheduledKeepMs();
  }

  /**
   * Folds one entry of the lead's in: a scheduling call is remembered until its result says what the
   * CLI did. Answers whether the pending list changed. A subagent's calls are its own session's
   * business and left out.
   */
  observe(entry: TranscriptEntry, now = Date.now()): boolean {
    if (entry.isSidechain) return false;
    let changed = false;
    for (const block of entry.blocks) {
      if (block.type === 'tool_use') {
        if (TOOLS.has(block.name)) this.calls.set(block.id, { name: block.name, input: obj(block.input) ?? {} });
        continue;
      }
      if (block.type !== 'tool_result') continue;
      const call = this.calls.get(block.toolUseId);
      if (!call) continue;
      this.calls.delete(block.toolUseId);
      if (block.isError) continue;
      const output = block.detail?.kind === 'data' ? obj(block.detail.value) : null;
      if (this.apply(call.name, call.input, output, block.content, now)) changed = true;
    }
    return changed;
  }

  private apply(name: string, input: Record<string, unknown>, output: Record<string, unknown> | null, text: string, now: number): boolean {
    switch (name) {
      case 'CronCreate': {
        const id = str(output?.id) ?? idInText(text);
        const prompt = str(input.prompt);
        if (!id || !prompt) return false;
        const cron = str(input.cron);
        // `recurring` is true unless the call set it false (agent-sdk/typescript, CronCreateInput)
        const recurring = typeof output?.recurring === 'boolean' ? output.recurring : input.recurring !== false;
        this.fires.set(id, {
          id,
          source: 'cron',
          prompt,
          cron,
          recurring,
          nextFireAt: num(output?.nextFireAt) ?? cronNext(cron, now),
          expiresAt: recurring ? now + (num(output?.maxAgeMs) ?? DEFAULT_MAX_AGE_MS) : null,
          cancelling: false,
        });
        return true;
      }
      case 'CronDelete': {
        const id = str(output?.id) ?? str(input.id);
        return id ? this.fires.delete(id) : false;
      }
      case 'CronList': {
        const jobs = Array.isArray(output?.jobs) ? output.jobs : null;
        if (!jobs) return false;
        const wakeup = this.fires.get('wakeup');
        const listed = new Map<string, PendingFire>();
        for (const raw of jobs) {
          const job = obj(raw);
          const id = str(job?.id);
          const prompt = str(job?.prompt);
          if (!job || !id || !prompt) continue;
          const nextFireAt = num(job.nextFireAt);
          // The loop's pending wakeup is listed as a one-shot task (scheduled-tasks#let-claude-choose-the-interval)
          if (wakeup && !job.recurring && prompt === wakeup.prompt) continue;
          const known = this.fires.get(id);
          const cron = str(job.cron);
          const recurring = job.recurring !== false;
          listed.set(id, {
            id,
            source: 'cron',
            prompt,
            cron,
            recurring,
            nextFireAt: nextFireAt ?? known?.nextFireAt ?? cronNext(cron, now),
            expiresAt: known?.expiresAt ?? (recurring ? now + DEFAULT_MAX_AGE_MS : null),
            cancelling: known?.cancelling ?? false,
          });
        }
        // The list is the CLI's whole truth about its jobs: one Claudio held that it does not name is gone
        for (const [id, fire] of this.fires) if (fire.source === 'cron' && !listed.has(id)) this.fires.delete(id);
        for (const [id, fire] of listed) this.fires.set(id, fire);
        return true;
      }
      case 'ScheduleWakeup': {
        if (input.stop === true || output?.stopped === true) return this.fires.delete('wakeup');
        const prompt = str(input.prompt);
        const at = num(output?.scheduledFor);
        if (!prompt) return false;
        // One pending wakeup per loop: a new one replaces the last
        this.fires.set('wakeup', { id: 'wakeup', source: 'wakeup', prompt, cron: null, recurring: false, nextFireAt: at, expiresAt: null, cancelling: false });
        return true;
      }
      default:
        return false;
    }
  }

  /**
   * A turn opened with no message of anyone's: the fire due now that started it, taken off the list
   * (a recurring job moves on to its next match), or null when none is due. The soonest due wins; one
   * long past its time is not it, and is forgotten.
   */
  take(now = Date.now()): PendingFire | null {
    this.forgetStale(now);
    let due: PendingFire | null = null;
    for (const fire of this.fires.values()) {
      if (fire.nextFireAt === null || fire.nextFireAt > now + EARLY_MS) continue;
      if (!due || fire.nextFireAt < (due.nextFireAt ?? Infinity)) due = fire;
    }
    if (!due) return null;
    if (due.recurring && (due.expiresAt === null || due.expiresAt > now)) {
      // Without the CLI's jitter, which it says only when listed again: the next match is the earliest it can come
      this.fires.set(due.id, { ...due, nextFireAt: cronNext(due.cron, now) });
    } else {
      this.fires.delete(due.id);
    }
    return { ...due };
  }

  private forgetStale(now: number): void {
    for (const [id, fire] of this.fires) {
      if (fire.expiresAt !== null && fire.expiresAt <= now) this.fires.delete(id);
      else if (!fire.recurring && fire.nextFireAt !== null && fire.nextFireAt + STALE_MS < now) this.fires.delete(id);
    }
  }

  /**
   * Whether the process is to be kept for what is pending: something will fire before the keep-alive
   * limit, or recurs, and the limit is not reached. A fire set past the limit does not hold the process
   * (it says so on the page), so a reminder a week out never keeps a CLI up for a week.
   */
  holds(now = Date.now()): boolean {
    this.forgetStale(now);
    const until = this.keptUntil();
    if (now >= until) return false;
    for (const fire of this.fires.values()) {
      if (fire.recurring || fire.nextFireAt === null || fire.nextFireAt <= until) return true;
    }
    return false;
  }

  /** The person asked the agent to cancel it; false when there is no such fire */
  markCancelling(id: string): PendingFire | null {
    const fire = this.fires.get(id);
    if (!fire) return null;
    fire.cancelling = true;
    return { ...fire };
  }

  get(id: string): PendingFire | null {
    const fire = this.fires.get(id);
    return fire ? { ...fire } : null;
  }

  /** What the page shows, soonest first */
  list(now = Date.now()): ChatScheduledFire[] {
    this.forgetStale(now);
    const keptUntil = new Date(this.keptUntil()).toISOString();
    return [...this.fires.values()]
      .sort((a, b) => (a.nextFireAt ?? Infinity) - (b.nextFireAt ?? Infinity))
      .map((fire) => ({
        id: fire.id,
        source: fire.source,
        prompt: fire.prompt,
        cron: fire.cron,
        recurring: fire.recurring,
        nextFireAt: fire.nextFireAt === null ? null : new Date(fire.nextFireAt).toISOString(),
        keptUntil,
        ...(fire.cancelling ? { cancelling: true } : {}),
      }));
  }

  /** The process ended: everything it held is gone with it, and is handed back to be said so */
  drain(now = Date.now()): PendingFire[] {
    this.forgetStale(now);
    const left = [...this.fires.values()];
    this.fires.clear();
    this.calls.clear();
    return left;
  }
}
