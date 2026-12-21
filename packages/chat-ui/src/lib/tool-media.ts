import type { ToolResultMedia } from '@claudio/shared';
import type { StepCall, StepPart } from './chat-steps';

/*
 * The images and PDFs a call gave back, as the page names them. The transcript says only what each one
 * is and where it sits; the name comes from the file the call was pointed at.
 */

export interface CallMedia extends ToolResultMedia {
  toolUseId: string;
  /** The file's name, when the call named one */
  name: string | null;
  /** Which of several it is, from 1; null when the call gave back one */
  ordinal: number | null;
}

/** Inputs that name the file a tool reads or writes: `Read`'s, and those MCP servers use for a screenshot */
const PATH_KEYS = ['file_path', 'path', 'filename', 'filePath'];

function fileName(call: StepCall): string | null {
  const input = call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : {};
  const paths = [call.result?.detail?.kind === 'file' ? call.result.detail.path : null, ...PATH_KEYS.map((key) => input[key])];
  for (const path of paths) {
    // A folder says nothing of the picture: only a last segment with an extension is a file's name
    const name = typeof path === 'string' ? path.split(/[\\/]/).at(-1) : undefined;
    if (name && /\.[a-z0-9]{2,5}$/i.test(name)) return name;
  }
  return null;
}

export function callMedia(call: StepCall): CallMedia[] {
  const media = call.result?.media ?? [];
  const name = media.length > 0 ? fileName(call) : null;
  return media.map((m, i) => ({ ...m, toolUseId: call.id, name, ordinal: media.length > 1 ? i + 1 : null }));
}

/** Every image and PDF of a step, in the order its calls were made. */
export const stepMedia = (parts: readonly StepPart[]): CallMedia[] => parts.flatMap((part) => (part.kind === 'call' ? callMedia(part) : []));

export const isPicture = (media: Pick<ToolResultMedia, 'mediaType'>): boolean => media.mediaType.startsWith('image');

/** What the media route serves (`INLINE_TYPES` in apps/api): anything else is named, never asked for */
const SERVED = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'application/pdf']);
export const isServed = (media: Pick<ToolResultMedia, 'mediaType'>): boolean => SERVED.has(media.mediaType);
