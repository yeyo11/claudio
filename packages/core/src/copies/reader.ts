import type { AgentTranscript, Chat, ChatDetail, OrchestrationSummary, TranscriptSearchResult } from '@claudio/shared';
import { AGENT_ID_RE } from '../agents.ts';
import { toChildren } from '../chat-branches.ts';
import { SessionStore, type ToolMedia } from '../sessions.ts';
import type { CopiesContext } from './index.ts';
import { CopiesError } from './settings.ts';
import type { DeviceChatRow } from './store.ts';

/*
 * Reading a copy (docs/plans/chats-across-devices.md, D5): one `SessionStore` per device over
 * `<data>/device-copies/<device>/projects`, so pages, search and subagents are the code a local chat
 * uses, around the summary the rows keep. It is read only: never alive, never working, no stream, and
 * its subagents read as ended. With `keep` off nothing is read.
 */

export interface CopyPageOptions {
  limit?: number;
  before?: number;
  includeSidechains?: boolean;
}

const notFound = (): CopiesError => new CopiesError(404, 'copies.not-found', 'this device keeps no such chat of that device');
const noCopy = (): CopiesError => new CopiesError(404, 'copies.no-copy', 'this device holds no copy of that chat to read');

export class CopyReader {
  private readonly stores = new Map<string, SessionStore>();

  constructor(protected readonly ctx: CopiesContext) {}

  /** `GET /me/device-copies/:device/chats/:id`: the copy as a read-only `ChatDetail`, a page at a time */
  async chat(device: string, chatId: string, opts: CopyPageOptions = {}): Promise<ChatDetail> {
    const row = this.rowOf(device, chatId);
    const page = await this.read(device, (store) => store.getSession(chatId, opts));
    if (!page) throw noCopy();
    return { chat: await this.chatOf(device, row), entries: page.entries, from: page.from, total: page.total, stream: null };
  }

  /** `GET /me/device-copies/:device/chats/:id/search` */
  async search(device: string, chatId: string, query: string, opts: { includeSidechains?: boolean } = {}): Promise<TranscriptSearchResult> {
    this.rowOf(device, chatId);
    if (!query.trim()) throw new CopiesError(400, 'copies.bad-request', 'q is required');
    let found: TranscriptSearchResult | null;
    try {
      found = await this.read(device, (store) => store.searchSession(chatId, query, opts));
    } catch (error) {
      if (error instanceof CopiesError) throw error;
      throw new CopiesError(400, 'copies.bad-request', error instanceof Error ? error.message : String(error));
    }
    if (!found) throw noCopy();
    return found;
  }

  /** `GET /me/device-copies/:device/chats/:id/subagents/:agentId` */
  async subagent(device: string, chatId: string, agentId: string, opts: { after?: number } = {}): Promise<AgentTranscript> {
    this.rowOf(device, chatId);
    let found: AgentTranscript | null;
    try {
      found = await this.read(device, (store) => store.agentTranscript(chatId, agentId, { ...(opts.after !== undefined ? { after: opts.after } : {}), live: false }));
    } catch (error) {
      if (error instanceof CopiesError) throw error;
      // The store refuses an agent id that is not one before it touches a path
      throw new CopiesError(400, 'copies.bad-request', error instanceof Error ? error.message : String(error));
    }
    if (!found) throw new CopiesError(404, 'copies.not-found', 'the copy holds no such subagent');
    return found;
  }

  /** `GET /me/device-copies/:device/chats/:id/media/:toolUseId/:index`: the copy holds the transcript's own bytes */
  async toolMedia(device: string, chatId: string, toolUseId: string, index: number, opts: { agentId?: string } = {}): Promise<ToolMedia | null> {
    this.rowOf(device, chatId);
    if (opts.agentId !== undefined && !AGENT_ID_RE.test(opts.agentId)) throw new CopiesError(400, 'copies.bad-request', 'invalid agent id');
    // Not through `read`: its second look starts from a fresh store, which would index the whole transcript again for an image that is not there
    return this.storeOf(device).toolMedia(chatId, toolUseId, index, opts);
  }

  /** `GET /me/device-copies/:device/orchestrations/:id`: the last known summary; its board is the row, kept whatever `keep` says */
  orchestration(device: string, orchestrationId: string): OrchestrationSummary {
    const row = this.ctx.store.orchestration(device, orchestrationId);
    if (!row || row.missingAt !== null) throw new CopiesError(404, 'copies.not-found', 'this device keeps no such orchestration of that device');
    return row.summary;
  }

  /** Lets go of a device's stores, before its copies are deleted */
  forget(device: string): void {
    this.stores.delete(device);
  }

  private rowOf(device: string, chatId: string): DeviceChatRow {
    const row = this.ctx.store.chat(device, chatId);
    if (!row || row.missingAt !== null) throw notFound();
    if (!this.ctx.settings.keep) throw new CopiesError(409, 'copies.not-kept', 'this device keeps no copies of your other devices\' chats: turn it on to read them');
    return row;
  }

  private storeOf(device: string): SessionStore {
    let store = this.stores.get(device);
    if (!store) {
      store = new SessionStore({ ...this.ctx.config, projectsDir: this.ctx.projectsDirOf(device) });
      this.stores.set(device, store);
    }
    return store;
  }

  /**
   * A read through the device's store. The housekeeping deletes and the puller renames files under
   * it; a store that remembered a file that is gone answers null, so it is read once more from a fresh one.
   */
  private async read<T>(device: string, work: (store: SessionStore) => Promise<T | null>): Promise<T | null> {
    const first = await work(this.storeOf(device));
    if (first !== null) return first;
    this.stores.delete(device);
    return work(this.storeOf(device));
  }

  /** The chat around a page: the summary the origin last served, settled and read only, with its subagents read from the copy */
  private async chatOf(device: string, row: DeviceChatRow): Promise<Chat> {
    const store = this.storeOf(device);
    const summary = row.entry.summary;
    const [subagents, tasks, workflows] = await Promise.all([
      store.subagents(row.chatId, false).catch(() => []),
      store.backgroundTasks(row.chatId, false).catch(() => []),
      store.workflows(row.chatId, false).catch(() => []),
    ]);
    const endedAt = summary.executions.map((e) => e.endedAt).filter((t): t is string => t !== null).sort().at(-1) ?? summary.updatedAt ?? row.seenAt;
    const name = this.ctx.store.pull(device)?.name ?? device.slice(0, 12);
    return {
      ...summary,
      state: 'idle',
      alive: false,
      execution: null,
      activity: null,
      // Its pending messages, schedules and guards are the origin's live process's, which is not here
      pending: [],
      scheduled: [],
      guards: null,
      control: { mode: 'readOnly', reason: `A copy of a chat of ${name}`, action: 'fork' },
      children: toChildren({ subagents, tasks, workflows }, row.chatId, endedAt),
      environment: null,
      health: { level: 'ok', reason: '', signals: [] },
    };
  }
}
