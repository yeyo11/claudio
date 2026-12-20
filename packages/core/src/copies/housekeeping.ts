import { readdir, rm, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import type { DeviceCopyChat } from '@claudio/shared';
import { COPIES_CAP_BYTES, COPIES_MAX_AGE_DAYS, COPIES_MISSING_GRACE_MS, COPY_PROJECT, isCopyDevice, type CopiesContext } from './index.ts';
import { isCopyChatId } from './source.ts';
import type { DeviceChatRow } from './store.ts';

/*
 * What the copies keep, and for how long (docs/plans/chats-across-devices.md, D3): a chat whose last
 * activity is older than 30 days goes, files and row; one the origin's manifest stopped holding goes a
 * day after; a device the person deleted from the Tú page goes at once; a device that was itself
 * revoked deletes every copy it keeps of the others; with `keep` off no file is kept; an excluded or
 * too large chat keeps none either; and all copies together stay under 1 GiB.
 *
 * The cap is shared fairly: each device gets an equal part, and the part one device does not need goes
 * to those that need more. A device past its part loses its own least recently active chats first, so
 * one device that lies about its sizes or its times can never push out another's copies. What counts
 * is the bytes each copy holds here, and what a chat would need whole only within its own device's part.
 * The puller runs it every round, whether or not the mesh runs, and leaves alone the files of a device
 * whose turn is in flight. Files and folders that no row stands for go too.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The bytes a chat's copy needs when whole: what its manifest entry offers */
export const neededBytes = (entry: DeviceCopyChat): number => entry.files.reduce((sum, f) => sum + f.size, 0);

/**
 * The cap split between devices by what each asks for: none gets more than it asks, and a device that
 * asks more than an equal part gets an equal part of what the others leave
 */
export function fairShares(demands: ReadonlyMap<string, number>, cap: number): Map<string, number> {
  const shares = new Map<string, number>();
  let left = cap;
  let devices = demands.size;
  for (const [device, demand] of [...demands.entries()].sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))) {
    const take = Math.min(demand, Math.floor(left / devices));
    shares.set(device, take);
    left -= take;
    devices -= 1;
  }
  return shares;
}

/** What may be kept and copied now, by device */
interface Plan {
  /** Chats whose files stay: within their device's part */
  kept: Set<string>;
  /** Listed chats whose files may be copied, newest activity first */
  allowed: Map<string, DeviceChatRow[]>;
}

const key = (row: Pick<DeviceChatRow, 'device' | 'chatId'>): string => `${row.device}\0${row.chatId}`;
const copyable = (row: DeviceChatRow): boolean => row.copyState !== 'excluded' && row.copyState !== 'too-large' && row.entry.offer === 'offered';

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function names(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    return [];
  }
}

/** Every file under a folder, as paths relative to it; links are not followed */
async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (at: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) await walk(path);
      else out.push(relative(dir, path).split(sep).join('/'));
    }
  };
  await walk(dir);
  return out;
}

export class CopyHousekeeping {
  constructor(private readonly ctx: CopiesContext) {}

  private now(): number {
    return this.ctx.now?.() ?? Date.now();
  }

  /** Every file and row this device keeps of `device` but its continuations, which are task 3's record of what was done */
  async forgetDevice(device: string): Promise<void> {
    let folder: string | null = null;
    try {
      folder = this.ctx.deviceDir(device);
    } catch {
      // Not a device id: there is no folder of it, only rows to drop
    }
    this.ctx.store.forgetDevice(device);
    if (folder) await rm(folder, { recursive: true, force: true });
  }

  /** This device was revoked: what it keeps of the others goes, since it is no longer one of my devices */
  async forgetAll(): Promise<void> {
    for (const device of this.ctx.store.devices()) await this.forgetDevice(device);
    await rm(this.ctx.dir, { recursive: true, force: true });
  }

  /** A chat's copied files: its transcript, a rewrite in progress, its sidecars and the uploads no other kept chat of that device lists */
  async removeFiles(device: string, chatId: string, entry: DeviceCopyChat | null): Promise<void> {
    const at = this.ctx.copyPath(device, `${chatId}.jsonl`);
    await rm(at, { force: true });
    await rm(`${at}.part`, { force: true });
    await rm(at.slice(0, -'.jsonl'.length), { recursive: true, force: true });
    this.ctx.store.dropFileVersions(device, chatId);
    if (!entry) return;
    const uploads = new Set(entry.files.filter((f) => f.kind === 'upload').map((f) => f.path.split('/').slice(0, 2).join('/')));
    if (uploads.size === 0) return;
    for (const other of this.ctx.store.chats({ device, missing: true })) {
      if (other.chatId === chatId || other.bytes === 0) continue;
      for (const f of other.entry.files) if (f.kind === 'upload') uploads.delete(f.path.split('/').slice(0, 2).join('/'));
    }
    for (const folder of uploads) {
      await rm(join(this.ctx.deviceDir(device), folder), { recursive: true, force: true });
      this.ctx.store.dropFileVersions(device, folder);
    }
  }

  /**
   * The bytes a chat's copy holds here, whatever its entry lists now: its transcript, a rewrite in
   * progress, everything under its folder, and the uploads it lists
   */
  async measure(device: string, chatId: string, entry: DeviceCopyChat): Promise<number> {
    const at = this.ctx.copyPath(device, `${chatId}.jsonl`);
    const folder = at.slice(0, -'.jsonl'.length);
    const paths = [at, `${at}.part`, ...(await filesUnder(folder)).map((name) => join(folder, name))];
    for (const file of entry.files) {
      if (file.kind !== 'upload') continue;
      const upload = this.ctx.copyPath(device, file.path);
      paths.push(upload, `${upload}.part`);
    }
    let bytes = 0;
    for (const path of paths) {
      try {
        const info = await stat(path);
        if (info.isFile()) bytes += info.size;
      } catch {
        // Not here
      }
    }
    return bytes;
  }

  /**
   * Files under a chat's folder that its entry no longer lists go, and its row counts what stays. An
   * entry with no files at all (the origin could not read the transcript this once) prunes nothing:
   * the copy may be all that is left of it, and the cap counts it anyway.
   */
  async prune(row: DeviceChatRow): Promise<void> {
    if (row.entry.files.length > 0) {
      const listed = new Set(row.entry.files.map((f) => f.path));
      const folder = this.ctx.copyPath(row.device, `${row.chatId}.jsonl`).slice(0, -'.jsonl'.length);
      for (const name of await filesUnder(folder)) {
        const path = `${row.chatId}/${name}`;
        if (listed.has(path.endsWith('.part') ? path.slice(0, -'.part'.length) : path)) continue;
        await rm(join(folder, name), { force: true });
        this.ctx.store.setFileVersions(row.device, path, { done: null, part: null });
      }
    }
    const bytes = await this.measure(row.device, row.chatId, row.entry);
    if (bytes !== row.bytes) this.ctx.store.setCopy(row.device, row.chatId, { bytes });
  }

  /**
   * The chats one device's turn may copy now, newest activity first, within its part of the cap. Its
   * own chats past that part lose their files first: the turn holds that device's files, so it is the
   * one that clears room in them.
   */
  async admit(device: string): Promise<DeviceChatRow[]> {
    const plan = this.plan();
    for (const row of this.ctx.store.chats({ device, missing: true })) {
      if (!copyable(row)) await this.drop(row, null);
      else if (!plan.kept.has(key(row)) && row.bytes > 0) await this.drop(row, row.missingAt === null ? 'evicted' : null);
    }
    return plan.allowed.get(device) ?? [];
  }

  /**
   * One pass over what is kept, leaving alone the files of the devices in `busy`, whose turns are in
   * flight: forgotten devices, the day of grace, the age, `keep` off, chats that may not be copied, the
   * cap, and files no row stands for.
   */
  async sweep(busy: ReadonlySet<string> = new Set()): Promise<void> {
    const now = this.now();
    for (const device of this.forgottenDevices()) {
      if (!busy.has(device) && this.ctx.store.devices().includes(device)) await this.forgetDevice(device);
    }

    const graceEnd = new Date(now - COPIES_MISSING_GRACE_MS).toISOString();
    for (const { device, chatId } of this.ctx.store.missingBefore(graceEnd)) {
      if (busy.has(device)) continue;
      await this.removeFiles(device, chatId, this.ctx.store.chat(device, chatId)?.entry ?? null);
      this.ctx.store.removeChat(device, chatId);
    }
    this.ctx.db.connection.prepare('DELETE FROM device_orchestrations WHERE missing_at IS NOT NULL AND missing_at < ?').run(graceEnd);

    const oldest = new Date(now - COPIES_MAX_AGE_DAYS * DAY_MS).toISOString();
    for (const row of this.ctx.store.chats({ missing: true })) {
      if (row.updatedAt >= oldest || busy.has(row.device)) continue;
      await this.removeFiles(row.device, row.chatId, row.entry);
      this.ctx.store.removeChat(row.device, row.chatId);
    }
    // The store has no call for it, and an orchestration's row is all there is of it: dropped by its creation's age
    this.ctx.db.connection.prepare('DELETE FROM device_orchestrations WHERE created_at < ?').run(oldest);

    const plan = this.ctx.settings.keep ? this.plan() : null;
    for (const row of this.ctx.store.chats({ missing: true })) {
      if (busy.has(row.device)) continue;
      if (!plan) {
        // With `keep` off no file is kept, whatever the chat
        if (row.bytes > 0 || row.copyState === 'whole' || row.copyState === 'behind' || (await exists(this.ctx.copyPath(row.device, `${row.chatId}.jsonl`)))) await this.drop(row, row.missingAt === null && copyable(row) ? 'none' : null);
      } else if (!copyable(row)) {
        // A chat that became excluded or too large here keeps nothing of what was copied before
        if (row.bytes > 0 || (await exists(this.ctx.copyPath(row.device, `${row.chatId}.jsonl`)))) await this.drop(row, null);
      } else if (!plan.kept.has(key(row)) && row.bytes > 0) {
        await this.drop(row, row.missingAt === null ? 'evicted' : null);
      }
    }
    await this.orphans(busy);
    this.ctx.store.dropStrayFileVersions();
  }

  /** A chat's files go; its row stays, with the state given (unchanged when null) and nothing held */
  private async drop(row: DeviceChatRow, state: 'evicted' | 'none' | null): Promise<void> {
    await this.removeFiles(row.device, row.chatId, row.entry);
    this.ctx.store.setCopy(row.device, row.chatId, { ...(state ? { state } : {}), bytes: 0, copiedTo: null });
  }

  /**
   * Which chats keep their files and which may be copied. Per device, its listed chats newest first,
   * then those the manifest stopped holding: each weighs what it holds here, and a listed chat at
   * least what it needs whole. The devices' parts are fair shares of the cap by those weights.
   */
  private plan(): Plan {
    const rows = new Map<string, DeviceChatRow[]>();
    for (const row of this.ctx.store.chats({ missing: true })) {
      if (!copyable(row)) continue;
      const list = rows.get(row.device) ?? [];
      list.push(row);
      rows.set(row.device, list);
    }
    const weight = (row: DeviceChatRow): number => (row.missingAt === null ? Math.max(neededBytes(row.entry), row.bytes) : row.bytes);
    const demands = new Map<string, number>();
    for (const [device, list] of rows) {
      // Listed first, newest activity first; the store already orders by activity
      list.sort((a, b) => Number(a.missingAt !== null) - Number(b.missingAt !== null));
      demands.set(device, list.reduce((sum, row) => sum + weight(row), 0));
    }
    const shares = fairShares(demands, COPIES_CAP_BYTES);
    const kept = new Set<string>();
    const allowed = new Map<string, DeviceChatRow[]>();
    for (const [device, list] of rows) {
      const share = shares.get(device) ?? 0;
      const mine: DeviceChatRow[] = [];
      let used = 0;
      for (const row of list) {
        const w = weight(row);
        if (used + w > share) continue;
        used += w;
        kept.add(key(row));
        if (row.missingAt === null) mine.push(row);
      }
      allowed.set(device, mine);
    }
    return { kept, allowed };
  }

  /**
   * Files and folders no row stands for: a device folder of no device kept here, a chat's files with
   * no row (the store dropped missing rows past their cap), uploads no chat lists, anything else
   */
  private async orphans(busy: ReadonlySet<string>): Promise<void> {
    const devices = new Set(this.ctx.store.devices());
    for (const name of await names(this.ctx.dir)) {
      if (busy.has(name)) continue;
      const folder = join(this.ctx.dir, name);
      if (!isCopyDevice(name) || !devices.has(name)) {
        await rm(folder, { recursive: true, force: true });
        continue;
      }
      const rows = this.ctx.store.chats({ device: name, missing: true });
      const chats = new Set(rows.map((r) => r.chatId));
      const uploads = new Set(rows.flatMap((r) => r.entry.files.filter((f) => f.kind === 'upload').map((f) => f.path.split('/')[1] ?? '')));
      for (const top of await names(folder)) {
        if (top !== 'projects' && top !== 'uploads') await rm(join(folder, top), { recursive: true, force: true });
      }
      const projects = join(folder, 'projects');
      for (const top of await names(projects)) {
        if (top !== COPY_PROJECT) await rm(join(projects, top), { recursive: true, force: true });
      }
      const copies = join(projects, COPY_PROJECT);
      for (const entry of await names(copies)) {
        const id = entry.endsWith('.jsonl.part') ? entry.slice(0, -'.jsonl.part'.length) : entry.endsWith('.jsonl') ? entry.slice(0, -'.jsonl'.length) : entry;
        if (isCopyChatId(id) && chats.has(id)) continue;
        await rm(join(copies, entry), { recursive: true, force: true });
        if (isCopyChatId(id)) this.ctx.store.dropFileVersions(name, id);
      }
      for (const entry of await names(join(folder, 'uploads'))) {
        if (uploads.has(entry)) continue;
        await rm(join(folder, 'uploads', entry), { recursive: true, force: true });
        this.ctx.store.dropFileVersions(name, `uploads/${entry}`);
      }
    }
  }

  /** The revoked devices the person deleted from their list here (`mesh_forgotten_devices`) */
  private forgottenDevices(): string[] {
    try {
      return (this.ctx.db.connection.prepare('SELECT device FROM mesh_forgotten_devices').all() as Array<{ device: string }>).map((r) => r.device);
    } catch {
      return [];
    }
  }
}
