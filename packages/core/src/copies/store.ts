import type { DatabaseSync } from 'node:sqlite';
import type { DeviceContinuation, DeviceCopyChat, DeviceCopyManifest, DeviceCopyState, OrchestrationSummary } from '@claudio/shared';
import { MANIFEST_CHATS, MANIFEST_ORCHESTRATIONS } from './source.ts';

/*
 * The rows of the copies (docs/plans/chats-across-devices.md, "Database"): what this device last knew
 * of my other devices' chats and orchestrations, each device's last pull, and the continuations. The
 * manifest is the truth: a pull replaces a device's rows with its manifest's in one transaction, and a
 * row the manifest no longer holds is marked missing (hidden at once, deleted a day later by the
 * housekeeping), never deleted on the spot. Progress per file is the copied file's size; what it was
 * completed against (the origin's size and mtime) is kept per file, so a rewrite that leaves the size
 * as it was, or makes it shorter, is still fetched again.
 */

/** Missing rows kept per device: one whose manifest names new chats every round must not fill the table */
export const MISSING_CHATS_MAX = MANIFEST_CHATS;
export const MISSING_ORCHESTRATIONS_MAX = MANIFEST_ORCHESTRATIONS;

export interface DeviceChatRow {
  device: string;
  chatId: string;
  entry: DeviceCopyChat;
  /** The chat's last activity on the origin (ISO): order and age */
  updatedAt: string;
  /** The last manifest that held it (ISO) */
  seenAt: string;
  /** The first manifest that did not (ISO); null while it is listed */
  missingAt: string | null;
  copyState: DeviceCopyState;
  /** When the copy last caught up (ISO) */
  copiedTo: string | null;
  /** Bytes its copied files take here */
  bytes: number;
}

export interface DeviceOrchestrationRow {
  device: string;
  orchestrationId: string;
  summary: OrchestrationSummary;
  createdAt: string;
  seenAt: string;
  missingAt: string | null;
}

export interface DevicePullRow {
  device: string;
  name: string;
  etag: string | null;
  pulledAt: string | null;
  error: string | null;
}

/** `staging` while the copy's files are in the CLI's folder and the fork has not confirmed; `started` once it did */
export type ContinuationState = 'staging' | 'started';

export interface DeviceContinuationRow extends DeviceContinuation {
  state: ContinuationState;
  /** The staged transcript, while `staging`: what a crash leaves behind for the boot to clear */
  stagedPath: string | null;
  /**
   * The inode and size of the file the staging made, once it made it. Until then (a crash between
   * the row and the copy) the file at `stagedPath` may be one that was there before: never removed.
   */
  stagedIno?: number | null;
  stagedSize?: number | null;
}

/** The origin's version of a file: its servable size and mtime in one manifest */
export interface FileVersion {
  size: number;
  mtimeMs: number;
}

/** What a copied file was completed against, and the version a rewrite in progress (`.part`) is of */
export interface FileVersions {
  done: FileVersion | null;
  part: FileVersion | null;
}

/** What one manifest changed in a device's rows */
export interface ManifestApplied {
  /** Chats new to this device, or whose entry changed: the puller looks at their files */
  changed: string[];
  /** Chats it no longer holds, marked missing now */
  missing: string[];
}

interface ChatRowRaw {
  device: string;
  chat_id: string;
  entry: string;
  updated_at: string;
  seen_at: string;
  missing_at: string | null;
  copy_state: string;
  copied_to: string | null;
  bytes: number;
}

interface OrchestrationRowRaw {
  device: string;
  orchestration_id: string;
  summary: string;
  created_at: string;
  seen_at: string;
  missing_at: string | null;
}

interface PullRowRaw {
  device: string;
  name: string;
  etag: string | null;
  pulled_at: string | null;
  error: string | null;
}

interface ContinuationRowRaw {
  by_device: string;
  chat_id: string;
  source_device: string;
  source_chat: string;
  state: string;
  staged_path: string | null;
  staged_ino: number | null;
  staged_size: number | null;
  at: string;
}

interface FileRowRaw {
  done_size: number | null;
  done_mtime: number | null;
  part_size: number | null;
  part_mtime: number | null;
}

const COPY_STATES: readonly DeviceCopyState[] = ['whole', 'behind', 'none', 'too-large', 'evicted', 'excluded'];
const copyStateOf = (value: string): DeviceCopyState => (COPY_STATES as readonly string[]).includes(value) ? (value as DeviceCopyState) : 'none';

/** The state a chat's row takes from its manifest entry, given what it was */
function stateFor(entry: DeviceCopyChat, was: DeviceCopyState | null): DeviceCopyState {
  if (entry.offer === 'excluded') return 'excluded';
  if (entry.offer === 'too-large') return 'too-large';
  // Offered again after it was not: nothing of it is here
  if (was === null || was === 'excluded' || was === 'too-large') return 'none';
  return was;
}

const chatRow = (raw: ChatRowRaw): DeviceChatRow | null => {
  try {
    return {
      device: raw.device,
      chatId: raw.chat_id,
      entry: JSON.parse(raw.entry) as DeviceCopyChat,
      updatedAt: raw.updated_at,
      seenAt: raw.seen_at,
      missingAt: raw.missing_at,
      copyState: copyStateOf(raw.copy_state),
      copiedTo: raw.copied_to,
      bytes: raw.bytes,
    };
  } catch {
    // A row that cannot be read is left out of every list; the next manifest writes it again
    return null;
  }
};

const orchestrationRow = (raw: OrchestrationRowRaw): DeviceOrchestrationRow | null => {
  try {
    return { device: raw.device, orchestrationId: raw.orchestration_id, summary: JSON.parse(raw.summary) as OrchestrationSummary, createdAt: raw.created_at, seenAt: raw.seen_at, missingAt: raw.missing_at };
  } catch {
    return null;
  }
};

const pullRow = (raw: PullRowRaw): DevicePullRow => ({ device: raw.device, name: raw.name, etag: raw.etag, pulledAt: raw.pulled_at, error: raw.error });

const continuationRow = (raw: ContinuationRowRaw): DeviceContinuationRow => ({
  byDevice: raw.by_device,
  chatId: raw.chat_id,
  sourceDevice: raw.source_device,
  sourceChat: raw.source_chat,
  state: raw.state === 'started' ? 'started' : 'staging',
  stagedPath: raw.staged_path,
  stagedIno: raw.staged_ino,
  stagedSize: raw.staged_size,
  at: raw.at,
});

const versionOf = (size: number | null, mtimeMs: number | null): FileVersion | null => (size === null || mtimeMs === null ? null : { size, mtimeMs });

const epochIso = new Date(0).toISOString();

export class DeviceCopyStore {
  constructor(private readonly db: DatabaseSync) {}

  private transaction<T>(work: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = work();
      this.db.exec('COMMIT');
      return out;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // ---------- chats and orchestrations ----------

  /**
   * Replaces a device's rows with its manifest's, in one transaction. A chat keeps what its copy has
   * reached (state, time, bytes) unless the manifest changes why it is or is not offered; one the
   * manifest no longer holds is marked missing, and one that comes back is listed again.
   */
  applyManifest(device: string, manifest: DeviceCopyManifest, at = new Date().toISOString()): ManifestApplied {
    return this.transaction(() => {
      const known = new Map<string, { entry: string; state: DeviceCopyState; missingAt: string | null }>();
      for (const raw of this.db.prepare('SELECT chat_id, entry, copy_state, missing_at FROM device_chats WHERE device = ?').all(device) as unknown as Array<Pick<ChatRowRaw, 'chat_id' | 'entry' | 'copy_state' | 'missing_at'>>) {
        known.set(raw.chat_id, { entry: raw.entry, state: copyStateOf(raw.copy_state), missingAt: raw.missing_at });
      }
      const upsert = this.db.prepare(
        `INSERT INTO device_chats (device, chat_id, entry, updated_at, seen_at, missing_at, copy_state, copied_to, bytes)
         VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, 0)
         ON CONFLICT (device, chat_id) DO UPDATE SET entry = excluded.entry, updated_at = excluded.updated_at, seen_at = excluded.seen_at, missing_at = NULL, copy_state = excluded.copy_state`,
      );
      const changed: string[] = [];
      const held = new Set<string>();
      for (const entry of manifest.chats) {
        const id = entry.summary.id;
        if (held.has(id)) continue;
        held.add(id);
        const text = JSON.stringify(entry);
        const was = known.get(id) ?? null;
        upsert.run(device, id, text, entry.summary.updatedAt ?? entry.summary.startedAt ?? epochIso, at, stateFor(entry, was?.state ?? null));
        if (!was || was.entry !== text || was.missingAt !== null) changed.push(id);
      }
      const missing = [...known.entries()].filter(([id, row]) => !held.has(id) && row.missingAt === null).map(([id]) => id);
      const markMissing = this.db.prepare('UPDATE device_chats SET missing_at = ? WHERE device = ? AND chat_id = ?');
      for (const id of missing) markMissing.run(at, device, id);
      // The newest missing rows stay for their day; older ones go now, and their files with the sweep's orphans
      this.db
        .prepare(
          `DELETE FROM device_chats WHERE device = ? AND missing_at IS NOT NULL AND chat_id NOT IN (
             SELECT chat_id FROM device_chats WHERE device = ? AND missing_at IS NOT NULL ORDER BY missing_at DESC, updated_at DESC, chat_id LIMIT ?)`,
        )
        .run(device, device, MISSING_CHATS_MAX);

      const orchestrations = new Set<string>();
      const putOrchestration = this.db.prepare(
        `INSERT INTO device_orchestrations (device, orchestration_id, summary, created_at, seen_at, missing_at) VALUES (?, ?, ?, ?, ?, NULL)
         ON CONFLICT (device, orchestration_id) DO UPDATE SET summary = excluded.summary, created_at = excluded.created_at, seen_at = excluded.seen_at, missing_at = NULL`,
      );
      for (const summary of manifest.orchestrations) {
        if (orchestrations.has(summary.id)) continue;
        orchestrations.add(summary.id);
        putOrchestration.run(device, summary.id, JSON.stringify(summary), summary.createdAt, at);
      }
      const markOrchestration = this.db.prepare('UPDATE device_orchestrations SET missing_at = ? WHERE device = ? AND orchestration_id = ?');
      for (const raw of this.db.prepare('SELECT orchestration_id FROM device_orchestrations WHERE device = ? AND missing_at IS NULL').all(device) as unknown as Array<Pick<OrchestrationRowRaw, 'orchestration_id'>>) {
        if (!orchestrations.has(raw.orchestration_id)) markOrchestration.run(at, device, raw.orchestration_id);
      }
      this.db
        .prepare(
          `DELETE FROM device_orchestrations WHERE device = ? AND missing_at IS NOT NULL AND orchestration_id NOT IN (
             SELECT orchestration_id FROM device_orchestrations WHERE device = ? AND missing_at IS NOT NULL ORDER BY missing_at DESC, created_at DESC, orchestration_id LIMIT ?)`,
        )
        .run(device, device, MISSING_ORCHESTRATIONS_MAX);
      return { changed, missing };
    });
  }

  /** A device's chats, or every device's, newest activity first; missing ones only when asked */
  chats(opts: { device?: string; missing?: boolean } = {}): DeviceChatRow[] {
    const where: string[] = [];
    const args: string[] = [];
    if (opts.device !== undefined) {
      where.push('device = ?');
      args.push(opts.device);
    }
    if (opts.missing !== true) where.push('missing_at IS NULL');
    const sql = `SELECT * FROM device_chats${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC, chat_id`;
    return (this.db.prepare(sql).all(...args) as unknown as ChatRowRaw[]).flatMap((raw) => chatRow(raw) ?? []);
  }

  /** One chat's row, missing or not */
  chat(device: string, chatId: string): DeviceChatRow | null {
    const raw = this.db.prepare('SELECT * FROM device_chats WHERE device = ? AND chat_id = ?').get(device, chatId) as ChatRowRaw | undefined;
    return raw ? chatRow(raw) : null;
  }

  /** What a chat's copy reached; the fields not given stay as they are */
  setCopy(device: string, chatId: string, copy: { state?: DeviceCopyState; copiedTo?: string | null; bytes?: number }): void {
    const row = this.chat(device, chatId);
    if (!row) return;
    this.db
      .prepare('UPDATE device_chats SET copy_state = ?, copied_to = ?, bytes = ? WHERE device = ? AND chat_id = ?')
      .run(copy.state ?? row.copyState, copy.copiedTo === undefined ? row.copiedTo : copy.copiedTo, copy.bytes ?? row.bytes, device, chatId);
  }

  removeChat(device: string, chatId: string): void {
    this.db.prepare('DELETE FROM device_chats WHERE device = ? AND chat_id = ?').run(device, chatId);
  }

  /** Rows marked missing before `before` (ISO), whose files and rows go now */
  missingBefore(before: string): Array<{ device: string; chatId: string }> {
    return (this.db.prepare('SELECT device, chat_id FROM device_chats WHERE missing_at IS NOT NULL AND missing_at < ?').all(before) as unknown as Array<Pick<ChatRowRaw, 'device' | 'chat_id'>>).map((r) => ({ device: r.device, chatId: r.chat_id }));
  }

  /** A device's orchestrations, or every device's, newest first; missing ones only when asked */
  orchestrations(opts: { device?: string; missing?: boolean } = {}): DeviceOrchestrationRow[] {
    const where: string[] = [];
    const args: string[] = [];
    if (opts.device !== undefined) {
      where.push('device = ?');
      args.push(opts.device);
    }
    if (opts.missing !== true) where.push('missing_at IS NULL');
    const sql = `SELECT * FROM device_orchestrations${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC, orchestration_id`;
    return (this.db.prepare(sql).all(...args) as unknown as OrchestrationRowRaw[]).flatMap((raw) => orchestrationRow(raw) ?? []);
  }

  orchestration(device: string, orchestrationId: string): DeviceOrchestrationRow | null {
    const raw = this.db.prepare('SELECT * FROM device_orchestrations WHERE device = ? AND orchestration_id = ?').get(device, orchestrationId) as OrchestrationRowRaw | undefined;
    return raw ? orchestrationRow(raw) : null;
  }

  /** Deletes rows (chats and orchestrations) marked missing before `before` (ISO) */
  dropMissing(before: string): void {
    this.db.prepare('DELETE FROM device_chats WHERE missing_at IS NOT NULL AND missing_at < ?').run(before);
    this.db.prepare('DELETE FROM device_orchestrations WHERE missing_at IS NOT NULL AND missing_at < ?').run(before);
  }

  // ---------- pulls ----------

  pull(device: string): DevicePullRow | null {
    const raw = this.db.prepare('SELECT * FROM device_pulls WHERE device = ?').get(device) as PullRowRaw | undefined;
    return raw ? pullRow(raw) : null;
  }

  pulls(): DevicePullRow[] {
    return (this.db.prepare('SELECT * FROM device_pulls ORDER BY name, device').all() as unknown as PullRowRaw[]).map(pullRow);
  }

  /** Records a round with a device; the fields not given stay as they were */
  notePull(device: string, round: { name: string; etag?: string | null; pulledAt?: string | null; error?: string | null }): void {
    const was = this.pull(device);
    this.db
      .prepare(
        `INSERT INTO device_pulls (device, name, etag, pulled_at, error) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (device) DO UPDATE SET name = excluded.name, etag = excluded.etag, pulled_at = excluded.pulled_at, error = excluded.error`,
      )
      .run(
        device,
        round.name,
        round.etag === undefined ? (was?.etag ?? null) : round.etag,
        round.pulledAt === undefined ? (was?.pulledAt ?? null) : round.pulledAt,
        round.error === undefined ? (was?.error ?? null) : round.error,
      );
  }

  /** Every row this device keeps of another device but its continuations: what deleting its copies deletes */
  forgetDevice(device: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM device_chats WHERE device = ?').run(device);
      this.db.prepare('DELETE FROM device_orchestrations WHERE device = ?').run(device);
      this.db.prepare('DELETE FROM device_pulls WHERE device = ?').run(device);
      this.db.prepare('DELETE FROM device_copy_files WHERE device = ?').run(device);
    });
  }

  // ---------- what each copied file was completed against ----------

  fileVersions(device: string, path: string): FileVersions {
    const raw = this.db.prepare('SELECT done_size, done_mtime, part_size, part_mtime FROM device_copy_files WHERE device = ? AND path = ?').get(device, path) as FileRowRaw | undefined;
    return { done: versionOf(raw?.done_size ?? null, raw?.done_mtime ?? null), part: versionOf(raw?.part_size ?? null, raw?.part_mtime ?? null) };
  }

  /** Sets what a file was completed against, or the version its `.part` is of; the field not given stays */
  setFileVersions(device: string, path: string, versions: Partial<FileVersions>): void {
    const was = this.fileVersions(device, path);
    const done = versions.done === undefined ? was.done : versions.done;
    const part = versions.part === undefined ? was.part : versions.part;
    if (!done && !part) {
      this.db.prepare('DELETE FROM device_copy_files WHERE device = ? AND path = ?').run(device, path);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO device_copy_files (device, path, done_size, done_mtime, part_size, part_mtime) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (device, path) DO UPDATE SET done_size = excluded.done_size, done_mtime = excluded.done_mtime, part_size = excluded.part_size, part_mtime = excluded.part_mtime`,
      )
      .run(device, path, done?.size ?? null, done?.mtimeMs ?? null, part?.size ?? null, part?.mtimeMs ?? null);
  }

  /** Forgets the versions of a device's files named `prefix` or under `prefix/` (a chat's, an upload's) */
  dropFileVersions(device: string, prefix: string): void {
    this.db.prepare("DELETE FROM device_copy_files WHERE device = ? AND (path = ? OR path = ? || '.jsonl' OR substr(path, 1, length(?) + 1) = ? || '/')").run(device, prefix, prefix, prefix, prefix);
  }

  /** Versions of devices this device keeps no rows of any more */
  dropStrayFileVersions(): void {
    this.db.prepare('DELETE FROM device_copy_files WHERE device NOT IN (SELECT device FROM device_pulls UNION SELECT device FROM device_chats)').run();
  }

  /** The devices this device keeps rows of, from any of the three tables */
  devices(): string[] {
    const rows = this.db.prepare('SELECT device FROM device_pulls UNION SELECT device FROM device_chats UNION SELECT device FROM device_orchestrations').all() as unknown as Array<{ device: string }>;
    return rows.map((r) => r.device).sort();
  }

  // ---------- continuations ----------

  putContinuation(row: DeviceContinuationRow): void {
    this.db
      .prepare(
        `INSERT INTO device_continuations (by_device, chat_id, source_device, source_chat, state, staged_path, staged_ino, staged_size, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (by_device, chat_id) DO UPDATE SET source_device = excluded.source_device, source_chat = excluded.source_chat, state = excluded.state, staged_path = excluded.staged_path,
           staged_ino = excluded.staged_ino, staged_size = excluded.staged_size, at = excluded.at`,
      )
      .run(row.byDevice, row.chatId, row.sourceDevice, row.sourceChat, row.state, row.stagedPath, row.stagedIno ?? null, row.stagedSize ?? null, row.at);
  }

  /** A continuation's state; `staged` is the file the staging made (inode and size), null once nothing is staged */
  setContinuation(byDevice: string, chatId: string, state: ContinuationState, stagedPath: string | null, staged: { ino: number; size: number } | null = null): void {
    this.db
      .prepare('UPDATE device_continuations SET state = ?, staged_path = ?, staged_ino = ?, staged_size = ? WHERE by_device = ? AND chat_id = ?')
      .run(state, stagedPath, stagedPath === null ? null : (staged?.ino ?? null), stagedPath === null ? null : (staged?.size ?? null), byDevice, chatId);
  }

  removeContinuation(byDevice: string, chatId: string): void {
    this.db.prepare('DELETE FROM device_continuations WHERE by_device = ? AND chat_id = ?').run(byDevice, chatId);
  }

  /** Continuations, oldest first, narrowed by who made them, of which chat, since when (ISO) and in which state */
  continuations(filter: { byDevice?: string; sourceDevice?: string; sourceChat?: string; since?: string; state?: ContinuationState } = {}): DeviceContinuationRow[] {
    const where: string[] = [];
    const args: string[] = [];
    const add = (sql: string, value: string | undefined): void => {
      if (value === undefined) return;
      where.push(sql);
      args.push(value);
    };
    add('by_device = ?', filter.byDevice);
    add('source_device = ?', filter.sourceDevice);
    add('source_chat = ?', filter.sourceChat);
    add('at >= ?', filter.since);
    add('state = ?', filter.state);
    const sql = `SELECT * FROM device_continuations${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY at, by_device, chat_id`;
    return (this.db.prepare(sql).all(...args) as unknown as ContinuationRowRaw[]).map(continuationRow);
  }

  /**
   * What another device said it continued replaces what this device held of it, in one transaction.
   * `byDevice` is the device that answered, never a field of its answer: a device cannot speak for another.
   */
  replaceContinuationsBy(byDevice: string, rows: readonly DeviceContinuation[]): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM device_continuations WHERE by_device = ?').run(byDevice);
      const insert = this.db.prepare(`INSERT OR REPLACE INTO device_continuations (by_device, chat_id, source_device, source_chat, state, staged_path, at) VALUES (?, ?, ?, ?, 'started', NULL, ?)`);
      for (const row of rows) insert.run(byDevice, row.chatId, row.sourceDevice, row.sourceChat, row.at);
    });
  }
}
