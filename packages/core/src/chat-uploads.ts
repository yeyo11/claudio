import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Db } from './db.ts';
import { ATTACHED_OPEN } from './uploads.ts';

export interface ChatUpload {
  uploadId: string;
  /** When a message first attached it to the chat; for a chat older than the rows, when its transcript was scanned */
  attachedAt: string;
}

/**
 * Which uploads belong to a chat, for every chat and after any restart. A message that attaches
 * files writes the rows as it goes out (`ChatManager`); a chat from before those rows is looked
 * through once, from its transcript.
 */
export class ChatUploads {
  private readonly scans = new Map<string, Promise<void>>();

  constructor(
    private readonly db: Db,
    private readonly uploadsDir: string,
    private readonly transcriptFile: (chatId: string) => Promise<string | null>,
  ) {}

  async of(chatId: string): Promise<ChatUpload[]> {
    if (!this.db.chatUploadsScanned(chatId)) {
      let scan = this.scans.get(chatId);
      if (!scan) {
        scan = this.scan(chatId).finally(() => this.scans.delete(chatId));
        this.scans.set(chatId, scan);
      }
      await scan;
    }
    return this.db.chatUploads(chatId);
  }

  private async scan(chatId: string): Promise<void> {
    const file = await this.transcriptFile(chatId);
    const ids = new Set<string>();
    if (file) {
      try {
        const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
        for await (const line of lines) {
          // Only a turn that attached files lists them; a tool's output naming an upload path is not one
          if (!line.includes(ATTACHED_OPEN)) continue;
          let parsed: unknown;
          try {
            parsed = JSON.parse(line);
          } catch {
            continue;
          }
          for (const id of uploadIdsIn([parsed], this.uploadsDir)) ids.add(id);
        }
      } catch {
        // A transcript that went, or cannot be read, names nothing; the mark keeps it from being read again
      }
    }
    this.db.markChatUploadsScanned(chatId, [...ids], new Date().toISOString());
  }
}

/**
 * Upload ids a chat's messages name: the `uploadId` of an image or document block, and the upload
 * folder of each path in an `<attached-files>` block (`uploads.ts` writes `<dir>/<id>/<name>`).
 */
export function uploadIdsIn(messages: readonly unknown[], uploadsDir: string): string[] {
  const ids = new Set<string>();
  const prefix = uploadsDir.endsWith('/') ? uploadsDir : `${uploadsDir}/`;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (typeof record.uploadId === 'string') ids.add(record.uploadId);
    for (const [key, field] of Object.entries(record)) {
      if (typeof field === 'string' && (key === 'text' || key === 'content') && field.includes(prefix)) {
        for (const line of field.split('\n')) {
          const at = line.indexOf(prefix);
          if (at < 0) continue;
          const id = line.slice(at + prefix.length).split('/')[0];
          if (id && /^[A-Za-z0-9-]+$/.test(id)) ids.add(id);
        }
      } else if (typeof field === 'object') visit(field);
    }
  };
  visit(messages);
  return [...ids];
}
