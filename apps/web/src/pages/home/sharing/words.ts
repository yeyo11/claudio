import type { TFunction } from 'i18next';
import { refusalCode, sharingRefusal } from '../../sharing/codes';

/**
 * The refusals a shared project's board, settings and tracker meet, said in the person's words
 * (docs/mesh-shared-projects.md, docs/mesh-trackers.md). The key under `errors.` is the code; any
 * other code is said with the members' routes' words, or a translated fallback: never the core's
 * English.
 */
const KNOWN = ['mesh-unavailable', 'mesh-not-owner', 'not-shared', 'unread', 'starting', 'not-sync-owner', 'sync-held', 'no-tracker', 'viewer'] as const;
type Known = (typeof KNOWN)[number];
const isKnown = (code: string): code is Known => (KNOWN as readonly string[]).includes(code);

export function sharedErrorCode(error: unknown): string | null {
  const code = refusalCode(error);
  // A write a viewer or a removed member makes is refused without a code of its own
  return code === 'forbidden' ? 'viewer' : code;
}

/** The words for a refusal: this page's own, else the members' routes' (`sharing`), else their fallback */
export function sharedErrorWords(t: TFunction<'sharedWork'>, sharing: TFunction<'sharing'>, error: unknown): string {
  const code = sharedErrorCode(error);
  return code && isKnown(code) ? t(`errors.${code}`) : sharingRefusal(sharing, error);
}
