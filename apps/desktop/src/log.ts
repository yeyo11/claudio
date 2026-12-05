import { createWriteStream, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync, type WriteStream } from 'node:fs';
import { join } from 'node:path';

const MAX_BYTES = 5 * 1024 * 1024;
const KEEP = 3;

/** Append-only log file that rotates past MAX_BYTES (name.log -> name.log.1 -> ...), on open and while writing */
export class LogFile {
  readonly path: string;
  private stream: WriteStream;
  private bytes: number;
  /** The files rotated away that are still flushing, so close() waits for them too */
  private readonly flushing = new Set<Promise<void>>();

  constructor(
    dir: string,
    name: string,
    /** Who writes `line`s: the window's shell, or the daemon that supervises the server */
    private readonly tag: 'desktop' | 'daemon' = 'desktop',
  ) {
    mkdirSync(dir, { recursive: true });
    this.path = join(dir, name);
    this.bytes = existsSync(this.path) ? statSync(this.path).size : 0;
    if (this.bytes > MAX_BYTES) {
      this.rotate();
      this.bytes = 0;
    }
    this.stream = this.open();
  }

  write(chunk: string | Buffer): void {
    const size = Buffer.byteLength(chunk);
    // The daemon lives for weeks: a rotation only on open would never come
    if (this.bytes > 0 && this.bytes + size > MAX_BYTES) this.roll();
    this.bytes += size;
    this.stream.write(chunk);
  }

  /** Timestamped line, for the desktop shell's own messages */
  line(message: string): void {
    this.write(`${new Date().toISOString()} [${this.tag}] ${message}\n`);
  }

  async close(): Promise<void> {
    await Promise.all([...this.flushing, end(this.stream)]);
  }

  /** Opened at once, not by the stream later: a rename must not come before the file is held */
  private open(): WriteStream {
    return createWriteStream(this.path, { fd: openSync(this.path, 'a') });
  }

  private roll(): void {
    // Counted from zero even when it fails, so a directory that refuses is not asked on every line
    this.bytes = 0;
    try {
      this.rotate();
      const next = this.open();
      const done: Promise<void> = end(this.stream).finally(() => this.flushing.delete(done));
      this.flushing.add(done);
      this.stream = next;
    } catch {
      // A log that cannot rotate keeps being written: losing it, or the process that writes it, is worse
    }
  }

  private rotate(): void {
    rmSync(`${this.path}.${KEEP}`, { force: true });
    for (let i = KEEP - 1; i >= 1; i--) {
      if (existsSync(`${this.path}.${i}`)) renameSync(`${this.path}.${i}`, `${this.path}.${i + 1}`);
    }
    renameSync(this.path, `${this.path}.1`);
  }
}

const end = (stream: WriteStream): Promise<void> => new Promise((resolve) => stream.end(() => resolve()));
