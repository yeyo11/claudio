import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, open, readdir, realpath, stat, type FileHandle } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import type { ChatSummary, DeviceContinuation, DeviceCopyChat, DeviceCopyFile, DeviceCopyFileKind, DeviceCopyManifest, DeviceCopyTotals, OrchestrationSummary } from '@claudio/shared';
import { isDeviceActor } from '../mesh/forward.ts';
import type { GitFacts } from './git-facts.ts';
import { CopiesError } from './settings.ts';
import type { DeviceCopyStore } from './store.ts';

/*
 * The origin's side of the copies (docs/plans/chats-across-devices.md, D2, D3, D7, D8): what this
 * device serves to my other devices so they can list, read and continue its chats while it is off.
 * Only another of my devices, through the gateway (`device:<id>`), is answered; the owner's own token
 * is refused as anyone else is. A file is named by the manifest, never by a path of this disk: the name
 * is matched against a fixed pattern with no dot segments, it must be one of the chat's files now, and
 * nothing is read through a link.
 */

/** Chats listed: the newest of this device's own list */
export const MANIFEST_CHATS = 300;
/** Orchestrations listed */
export const MANIFEST_ORCHESTRATIONS = 50;
/** How far back a chat's last activity (an orchestration's creation) may be to be listed */
export const MANIFEST_DAYS = 30;
/** One chat's files, main transcript first; a main transcript over it is not offered at all */
export const CHAT_CAP_BYTES = 128 * 1024 * 1024;
/** At most this much per answer: a relay refuses answers over 4 MiB, at 64 KiB/s */
export const PIECE_BYTES = 1024 * 1024;
/** The bytes before an offset whose SHA-256 says the copy still matches the origin */
export const CHECK_BYTES = 64;
/** What a device continued that it still serves */
export const CONTINUATIONS_DAYS = 90;
/** Folders whose git is read: those of chats active this recently */
export const GIT_ACTIVE_MS = 24 * 60 * 60 * 1000;
/** Two devices pulling within this share one manifest */
const MANIFEST_MEMO_MS = 2_000;
/** Chats whose uploads are looked for in their transcripts per manifest, the first time only */
const UPLOAD_SCANS_PER_MANIFEST = 4;
/** Device and chat pairs remembered as audited; past it the memory starts again, at worst one more row each */
const AUDITED_MAX = 10_000;

const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const NAME = '[A-Za-z0-9_][A-Za-z0-9_.-]{0,199}';
const CHAT_ID = new RegExp(`^${UUID}$`);
/** `<chat>.jsonl`, `<chat>/subagents/[workflows/<run>/]<name>`, `<chat>/tool-results/<name>`: no segment can start with a dot */
const CHAT_FILE = new RegExp(`^(${UUID})(?:\\.jsonl|/subagents/(?:workflows/[A-Za-z0-9_-]{1,100}/)?${NAME}|/tool-results/${NAME})$`);
const UPLOAD_FILE = new RegExp(`^uploads/(${UUID})/(payload(?:\\.[a-z0-9]{1,10})?|meta\\.json)$`);
const SHA256 = /^[0-9a-f]{64}$/;

export const isCopyChatId = (value: string): boolean => CHAT_ID.test(value);

/** Whether a name has the shape of a manifest's file name; says nothing of whether it is one now */
export function isCopyPath(path: string): boolean {
  return CHAT_FILE.test(path) || UPLOAD_FILE.test(path);
}

export interface CopySourceOptions {
  store: DeviceCopyStore;
  git: GitFacts;
  /** This device's id in the mesh; null before it is enrolled */
  self(): string | null;
  /** This device's own chat list (origins `claudio` and `external`), newest activity first */
  chats(): Promise<ChatSummary[]>;
  orchestrations(): OrchestrationSummary[];
  /** The CLI's projects folder: an origin that cannot read it answers 503, never an empty manifest */
  projectsDir: string;
  transcriptFile(chatId: string): Promise<string | null>;
  /** The uploads a chat attached, when known without reading its transcript; null when it would take a read */
  knownUploads(chatId: string): string[] | null;
  /** Starts that read, in the background */
  scanUploads(chatId: string): void;
  uploadsDir: string;
  reported(chatId: string): DeviceCopyTotals | null;
  audit(row: { actor: string; method: string; path: string; status: number; summary: string }): void;
  now?: () => number;
}

/** One answer of `GET /device-copies/manifest` */
export type ManifestAnswer = { status: 304; etag: string } | { status: 200; etag: string; body: DeviceCopyManifest };

/** One answer of `GET /device-copies/chats/:id/file` */
export interface CopyPiece {
  /** `206` goes on from the asked offset; `200` starts again from byte 0 (the copy no longer matches) */
  status: 200 | 206;
  /** The bytes served are `[start, end)` */
  start: number;
  end: number;
  /** What may be copied of the file now: a `.jsonl` up to its last newline */
  total: number;
  bytes: Buffer;
}

interface Built {
  at: number;
  etag: string;
  manifest: DeviceCopyManifest;
  /** `<chat>\0<name>` → the file on this disk */
  files: Map<string, string>;
}

/** The device a forwarded request came through; anyone else is refused */
export function deviceOf(actor: string | null | undefined): string {
  if (!isDeviceActor(actor)) throw new CopiesError(403, 'copies.devices-only', 'only another of your devices, through the gateway, reads the copies this one serves');
  return actor.slice('device:'.length);
}

const notFound = (): CopiesError => new CopiesError(404, 'copies.not-found', 'no such file is offered for that chat');

const activityOf = (chat: ChatSummary): number => Date.parse(chat.updatedAt ?? chat.startedAt ?? '') || 0;

/** Where the last whole line of a file ends: after its last newline, 0 when it has none */
async function lastNewline(handle: FileHandle, size: number, from = 0): Promise<number> {
  const chunk = Buffer.alloc(64 * 1024);
  let end = size;
  while (end > from) {
    const start = Math.max(from, end - chunk.length);
    const { bytesRead } = await handle.read(chunk, 0, end - start, start);
    const at = chunk.subarray(0, bytesRead).lastIndexOf(0x0a);
    if (at >= 0) return start + at + 1;
    end = start;
  }
  return from;
}

export class CopySource {
  private built: Built | null = null;
  private building: Promise<Built> | null = null;
  /** A `.jsonl`'s servable size by what its stat said: a manifest reads the tail of what changed only */
  private readonly servable = new Map<string, { ino: number; size: number; mtimeMs: number; servable: number }>();
  /** `<device>\0<chat>` pairs this process already audited: one row per device and chat, not one per piece */
  private readonly audited = new Set<string>();

  constructor(private readonly opts: CopySourceOptions) {}

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /** `GET /device-copies/manifest`: the lists, sizes and git readings; `304` when `If-None-Match` still holds */
  async manifest(actor: string | null | undefined, ifNoneMatch?: string): Promise<ManifestAnswer> {
    deviceOf(actor);
    const built = await this.current();
    const asked = (ifNoneMatch ?? '').split(',').map((tag) => tag.trim().replace(/^W\//, ''));
    if (asked.includes(built.etag)) return { status: 304, etag: built.etag };
    return { status: 200, etag: built.etag, body: built.manifest };
  }

  /**
   * `GET /device-copies/chats/:id/file`: a piece of one of a chat's files, from `Range: bytes=<n>-`.
   * The copy goes on (`206`) when `check`, the SHA-256 of its last 64 bytes, matches this file's bytes
   * before `n`; otherwise it starts again from byte 0 (`200`). A `.jsonl` piece ends at a newline unless
   * one line is longer than a piece.
   */
  async piece(actor: string | null | undefined, chatId: string, path: string, query: { check?: string | undefined; range?: string | undefined }): Promise<CopyPiece> {
    const device = deviceOf(actor);
    if (!isCopyChatId(chatId) || !isCopyPath(path)) throw notFound();
    const owner = CHAT_FILE.exec(path)?.[1];
    if (owner !== undefined && owner !== chatId) throw notFound();
    let asked = 0;
    if (query.range !== undefined) {
      const m = /^bytes=(\d{1,15})-$/.exec(query.range.trim());
      if (!m) throw new CopiesError(416, 'copies.bad-range', 'Range must be bytes=<offset>-');
      asked = Number(m[1]);
    }
    const file = await this.fileOf(chatId, path);
    const handle = await this.openNoLink(file);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw notFound();
      let start = asked;
      if (start > 0) {
        const check = query.check ?? '';
        const matches = start <= info.size && SHA256.test(check) && (await this.checkAt(handle, start)) === check;
        if (!matches) start = 0;
      }
      const jsonl = path.endsWith('.jsonl');
      const total = jsonl ? await this.servableOf(file, handle, info) : info.size;
      const window = Math.min(info.size, start + PIECE_BYTES);
      let end = window;
      if (jsonl) {
        end = await lastNewline(handle, window, start);
        // One line longer than a piece goes in pieces: the copy holds it whole once its newline comes
        if (end === start && window - start >= PIECE_BYTES) end = window;
      }
      const bytes = Buffer.alloc(end - start);
      if (bytes.length > 0) await handle.read(bytes, 0, bytes.length, start);
      // One row the first time a device takes anything of a chat, whatever the file or the offset it asks
      // from: asking from byte 1, or for a sidecar or an upload only, must not copy a chat unaudited.
      // A row per piece would bury the audit under four lines a minute
      const key = `${device}\0${chatId}`;
      if (!this.audited.has(key)) {
        if (this.audited.size >= AUDITED_MAX) this.audited.clear();
        this.audited.add(key);
        this.opts.audit({ actor: `device:${device}`, method: 'GET', path: `/api/device-copies/chats/${chatId}/file`, status: 200, summary: 'Another of my devices started copying a chat' });
      }
      return { status: asked > 0 && start === asked ? 206 : 200, start, end, total, bytes };
    } finally {
      await handle.close();
    }
  }

  /** `GET /device-copies/continuations`: the chats of other devices this one continued in the last 90 days */
  continuations(actor: string | null | undefined): DeviceContinuation[] {
    deviceOf(actor);
    const self = this.opts.self();
    if (!self) return [];
    const since = new Date(this.now() - CONTINUATIONS_DAYS * DAY_MS).toISOString();
    return this.opts.store.continuations({ byDevice: self, since, state: 'started' }).map((row) => ({ byDevice: row.byDevice, chatId: row.chatId, sourceDevice: row.sourceDevice, sourceChat: row.sourceChat, at: row.at }));
  }

  /** The manifest as it stands now, shared by the devices that ask within a moment of each other */
  private async current(): Promise<Built> {
    if (this.built && this.now() - this.built.at < MANIFEST_MEMO_MS) return this.built;
    this.building ??= this.build().finally(() => {
      this.building = null;
    });
    return this.building;
  }

  private async build(): Promise<Built> {
    try {
      await access(this.opts.projectsDir, constants.R_OK | constants.X_OK);
    } catch {
      throw new CopiesError(503, 'copies.unavailable', "this device cannot read its transcripts folder: it lists nothing rather than an empty list");
    }
    const now = this.now();
    const since = now - MANIFEST_DAYS * DAY_MS;
    const chats = (await this.opts.chats()).filter((chat) => activityOf(chat) >= since).slice(0, MANIFEST_CHATS);
    const orchestrations = this.opts
      .orchestrations()
      .filter((o) => (Date.parse(o.createdAt) || 0) >= since)
      .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0))
      .slice(0, MANIFEST_ORCHESTRATIONS);
    await this.opts.git.refresh(chats.filter((chat) => activityOf(chat) >= now - GIT_ACTIVE_MS).map((chat) => chat.cwd));
    const files = new Map<string, string>();
    const scans = { left: UPLOAD_SCANS_PER_MANIFEST };
    const entries: DeviceCopyChat[] = [];
    for (const chat of chats) entries.push(await this.entryOf(chat, files, scans));
    const manifest: DeviceCopyManifest = { device: this.opts.self() ?? '', chats: entries, orchestrations };
    const etag = `"${createHash('sha256').update(JSON.stringify(manifest)).digest('base64url')}"`;
    const built: Built = { at: this.now(), etag, manifest, files };
    this.built = built;
    if (this.servable.size > 20_000) this.servable.clear();
    return built;
  }

  private async entryOf(chat: ChatSummary, files: Map<string, string>, scans: { left: number }): Promise<DeviceCopyChat> {
    const summary: ChatSummary = { ...chat, executions: chat.executions.slice(-1) };
    const base = { summary, reported: this.opts.reported(chat.id), git: this.opts.git.of(chat.cwd) };
    // What the assistant and a confined chat may do is fixed by the device that started them
    if (chat.provider !== 'claude-code' || chat.claudioAssistant || chat.policy || !isCopyChatId(chat.id)) return { ...base, offer: 'excluded', files: [] };
    const transcript = await this.opts.transcriptFile(chat.id);
    if (!transcript) return { ...base, offer: 'offered', files: [] };
    const main = await this.describe(transcript, `${chat.id}.jsonl`, 'transcript');
    if (!main) return { ...base, offer: 'offered', files: [] };
    if (main.size > CHAT_CAP_BYTES) return { ...base, offer: 'too-large', files: [] };
    const listed: Array<{ file: DeviceCopyFile; disk: string }> = [{ file: main, disk: transcript }];
    const dir = transcript.slice(0, -'.jsonl'.length);
    const sidecars: Array<{ name: string; disk: string; kind: DeviceCopyFileKind }> = [];
    for (const name of await this.names(join(dir, 'subagents'))) sidecars.push({ name: `${chat.id}/subagents/${name}`, disk: join(dir, 'subagents', name), kind: 'subagent' });
    for (const run of await this.names(join(dir, 'subagents', 'workflows'), true)) {
      for (const name of await this.names(join(dir, 'subagents', 'workflows', run))) sidecars.push({ name: `${chat.id}/subagents/workflows/${run}/${name}`, disk: join(dir, 'subagents', 'workflows', run, name), kind: 'subagent' });
    }
    for (const name of await this.names(join(dir, 'tool-results'))) sidecars.push({ name: `${chat.id}/tool-results/${name}`, disk: join(dir, 'tool-results', name), kind: 'tool-result' });
    let uploads = this.opts.knownUploads(chat.id);
    if (uploads === null) {
      if (scans.left > 0) {
        scans.left -= 1;
        this.opts.scanUploads(chat.id);
      }
      uploads = [];
    }
    for (const id of uploads) {
      for (const name of await this.names(join(this.opts.uploadsDir, id))) sidecars.push({ name: `uploads/${id}/${name}`, disk: join(this.opts.uploadsDir, id, name), kind: 'upload' });
    }
    let used = main.size;
    for (const sidecar of sidecars) {
      if (!isCopyPath(sidecar.name)) continue;
      const file = await this.describe(sidecar.disk, sidecar.name, sidecar.kind);
      if (!file) continue;
      // The main transcript is the context; what does not fit under the cap after it stays behind
      if (used + file.size > CHAT_CAP_BYTES) break;
      used += file.size;
      listed.push({ file, disk: sidecar.disk });
    }
    for (const { file, disk } of listed) files.set(`${chat.id}\0${file.path}`, disk);
    return { ...base, offer: 'offered', files: listed.map(({ file }) => file) };
  }

  /** The names in a folder, files (or folders) only, never a link; none when it does not exist */
  private async names(dir: string, folders = false): Promise<string[]> {
    try {
      const entries = await readdir(dir, { withFileTypes: true });
      return entries
        .filter((e) => (folders ? e.isDirectory() : e.isFile()))
        .map((e) => e.name)
        .filter((name) => new RegExp(`^${folders ? '[A-Za-z0-9_-]{1,100}' : NAME}$`).test(name))
        .sort();
    } catch {
      return [];
    }
  }

  private async describe(disk: string, path: string, kind: DeviceCopyFileKind): Promise<DeviceCopyFile | null> {
    let info;
    try {
      info = await stat(disk);
    } catch {
      return null;
    }
    if (!info.isFile()) return null;
    let size = info.size;
    if (path.endsWith('.jsonl')) {
      try {
        const handle = await open(disk, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          size = await this.servableOf(disk, handle, info);
        } finally {
          await handle.close();
        }
      } catch {
        return null;
      }
    }
    return { path, kind, size, mtimeMs: Math.trunc(info.mtimeMs) };
  }

  private async servableOf(disk: string, handle: FileHandle, info: { ino: number; size: number; mtimeMs: number }): Promise<number> {
    const known = this.servable.get(disk);
    if (known && known.ino === info.ino && known.size === info.size && known.mtimeMs === info.mtimeMs) return known.servable;
    const servable = await lastNewline(handle, info.size);
    this.servable.set(disk, { ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, servable });
    return servable;
  }

  /** The SHA-256 of the 64 bytes before `offset`, as the copy computes it over its own last bytes */
  private async checkAt(handle: FileHandle, offset: number): Promise<string> {
    const from = Math.max(0, offset - CHECK_BYTES);
    const bytes = Buffer.alloc(offset - from);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, from);
    return createHash('sha256').update(bytes.subarray(0, bytesRead)).digest('hex');
  }

  /**
   * The file a chat's name stands for now: one of its files in the newest manifest, built again when
   * it is not there and that manifest is older than a moment. A device that asks for names nobody
   * offered gets them refused, never a manifest built for each one.
   */
  private async fileOf(chatId: string, path: string): Promise<string> {
    const key = `${chatId}\0${path}`;
    const known = this.built?.files.get(key);
    if (known) return known;
    if (this.built && this.now() - this.built.at < MANIFEST_MEMO_MS) throw notFound();
    this.built = null;
    const fresh = (await this.current()).files.get(key);
    if (!fresh) throw notFound();
    return fresh;
  }

  /**
   * Opens a file that no link leads to: not the file itself (`O_NOFOLLOW`) and no folder on its way
   * below the transcripts or uploads folder it lies in.
   */
  private async openNoLink(file: string): Promise<FileHandle> {
    const base = file.startsWith(`${this.opts.uploadsDir}/`) ? this.opts.uploadsDir : this.opts.projectsDir;
    try {
      const [realBase, realDir] = await Promise.all([realpath(base), realpath(dirname(file))]);
      if (realDir !== join(realBase, relative(base, dirname(file)))) throw notFound();
      return await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
    } catch (error) {
      if (error instanceof CopiesError) throw error;
      throw notFound();
    }
  }
}

/** The SHA-256 a puller sends as `check`: of the last 64 bytes it holds */
export function copyCheck(lastBytes: Buffer): string {
  return createHash('sha256').update(lastBytes.subarray(Math.max(0, lastBytes.length - CHECK_BYTES))).digest('hex');
}
