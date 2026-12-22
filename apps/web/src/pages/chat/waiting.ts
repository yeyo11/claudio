import type { PermissionRequest } from '@claudio/shared';

/**
 * The calls a permission prompt holds, by the CLI's tool-use id: the steps view shows the live step
 * that owns one as waiting for the person (docs/plans/chat-3d-steps.md §1.6).
 */
export const waitingToolUses = (requests: readonly Pick<PermissionRequest, 'toolUseId'>[] | undefined): ReadonlySet<string> =>
  new Set((requests ?? []).map((request) => request.toolUseId));
