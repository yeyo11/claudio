import { NotFoundError } from '@claudio/shared';
import type { FastifyReply } from 'fastify';

/** Types that are safe to show inline in the browser. Anything else is downloaded or refused, never rendered. */
export const INLINE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);

/**
 * An image or a PDF a tool gave back, as the transcript holds it. Its type is whatever the tool said,
 * so only the inline ones are served: there is no file name to download another as. A transcript is
 * only appended to and a call's id is its own, so the answer never changes.
 */
export function sendToolMedia(reply: FastifyReply, media: { mediaType: string; bytes: Buffer } | null, name: string): FastifyReply {
  if (!media) throw new NotFoundError('no such image or document in that tool result');
  if (!INLINE_TYPES.has(media.mediaType)) throw new NotFoundError('only images (PNG, JPEG, GIF, WebP) and PDFs of a tool result are served');
  return reply
    .header('content-type', media.mediaType)
    .header('x-content-type-options', 'nosniff')
    .header('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(`${name}.${media.mediaType.split('/')[1] ?? 'bin'}`)}`)
    .header('cache-control', 'private, max-age=31536000, immutable')
    .send(media.bytes);
}
