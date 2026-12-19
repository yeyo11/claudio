import type { TFunction } from 'i18next';
import { errorMessage } from '@claudio/ui/lib/format';
import { ApiRequestError } from '../../../api';

/**
 * The refusals a shared project's board, settings and tracker meet, said in the person's words
 * (docs/mesh-shared-projects.md, docs/mesh-trackers.md). The key under `errors.` is the code.
 */
const KNOWN = ['mesh-unavailable', 'mesh-not-owner', 'not-shared', 'unread', 'starting', 'not-sync-owner', 'sync-held', 'no-tracker', 'viewer'] as const;
type Known = (typeof KNOWN)[number];
const isKnown = (code: string): code is Known => (KNOWN as readonly string[]).includes(code);

export function sharedErrorCode(error: unknown): string | null {
  if (!(error instanceof ApiRequestError)) return null;
  if (error.code) return error.code;
  // A write a viewer or a removed member makes is refused without a code of its own
  if (error.status === 403) return 'viewer';
  if (error.status === 503) return 'mesh-unavailable';
  return null;
}

/** The words for a refusal, or the server's own message for anything this page does not know */
export function sharedErrorWords(t: TFunction<'sharedWork'>, error: unknown): string {
  const code = sharedErrorCode(error);
  return code && isKnown(code) ? t(`errors.${code}`) : errorMessage(error);
}
