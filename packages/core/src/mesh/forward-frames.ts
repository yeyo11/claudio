/*
 * The tunnel frames of a forwarded request (docs/mesh-daemon.md, "Forwarding between my devices"):
 * `[kind: u8][length: u32 big-endian][payload]`, the same on the daemon's socket as between the
 * daemons, so each daemon relays them as they are once it has checked them. These mirror
 * `crates/claudio-mesh/src/forward.rs`.
 */

export const FRAME = {
  /** The request; only between daemons (the core sends it as `forward.open`'s params) */
  REQ: 1,
  /** The answer's head: JSON `{status, headers}` */
  HEAD: 2,
  DATA: 3,
  END: 4,
  /** JSON `{reason, message}`; it ends the answer */
  ERROR: 5,
  WS_TEXT: 6,
  WS_BINARY: 7,
  /** JSON `{code, reason}` */
  WS_CLOSE: 8,
} as const;

export type FrameKind = (typeof FRAME)[keyof typeof FRAME];

/** A request, a head, an error or a close is small JSON */
export const MAX_META = 64 * 1024;
/** One piece of a body or one WebSocket message; a larger write is cut into pieces of this size */
export const MAX_DATA = 1024 * 1024;

export interface Frame {
  kind: FrameKind;
  body: Buffer;
}

const KINDS: ReadonlySet<number> = new Set(Object.values(FRAME));

function maxLength(kind: number): number {
  switch (kind) {
    case FRAME.END:
      return 0;
    case FRAME.DATA:
    case FRAME.WS_TEXT:
    case FRAME.WS_BINARY:
      return MAX_DATA;
    default:
      return MAX_META;
  }
}

export function encodeFrame(kind: FrameKind, body: Buffer | string = Buffer.alloc(0)): Buffer {
  const payload = typeof body === 'string' ? Buffer.from(body) : body;
  const head = Buffer.alloc(5);
  head.writeUInt8(kind, 0);
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

export function encodeJsonFrame(kind: FrameKind, value: unknown): Buffer {
  return encodeFrame(kind, Buffer.from(JSON.stringify(value)));
}

/** Frames out of a byte stream; a frame of an unknown kind or over its size throws */
export class FrameDecoder {
  private chunks: Buffer[] = [];
  private size = 0;

  push(chunk: Buffer): Frame[] {
    this.chunks.push(chunk);
    this.size += chunk.length;
    const out: Frame[] = [];
    for (;;) {
      if (this.size < 5) return out;
      const buffer = this.chunks.length === 1 ? (this.chunks[0] as Buffer) : Buffer.concat(this.chunks);
      this.chunks = [buffer];
      const kind = buffer.readUInt8(0);
      const length = buffer.readUInt32BE(1);
      if (!KINDS.has(kind)) throw new Error(`a frame of unknown kind ${kind}`);
      if (length > maxLength(kind)) throw new Error(`a frame of kind ${kind} and ${length} bytes`);
      if (buffer.length < 5 + length) return out;
      out.push({ kind: kind as FrameKind, body: buffer.subarray(5, 5 + length) });
      const rest = buffer.subarray(5 + length);
      this.chunks = rest.length > 0 ? [rest] : [];
      this.size = rest.length;
    }
  }
}
