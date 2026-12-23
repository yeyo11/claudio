import type { HarnessExecutableItem } from '@claudio/shared';
import { useState } from 'react';
import { useStarterPreview } from '../../lib/api/harness-starter';
import { consentKey } from '../home/harness/model';
import { startsFromNothing, starterPath, starterRequest } from './starter';
import { useDebounced, type Draft, type Wizard } from './wizard';

/** A name typed in a field changes the command; the server is asked once it has held still */
const COMMAND_DEBOUNCE_MS = 300;

/**
 * Where the wizard stands on a starter: whether one applies, the path it would write to, the
 * command the server shows for that path and whether the person accepted that exact command.
 * Consent is bound to the command's hash, so a name or an answer that changes the command leaves it
 * unaccepted without anyone clearing a flag.
 */
export function useStarter(draft: Draft, wizard: Wizard, workspaceDir: string | undefined) {
  const applies = startsFromNothing(draft);
  const active = applies && draft.harnessOn && draft.harness !== null;
  const path = workspaceDir && wizard.folder ? starterPath(workspaceDir, wizard.folder) : null;
  const heldChoice = useDebounced(draft.harness, COMMAND_DEBOUNCE_MS);
  const heldPath = useDebounced(path, COMMAND_DEBOUNCE_MS);
  const body = active && heldChoice && heldPath ? starterRequest(heldChoice, heldPath) : null;
  const preview = useStarterPreview(body);
  // What is on screen was asked for the path and answers on screen, not for the ones before them
  const settled = heldChoice === draft.harness && heldPath === path;
  const shown: HarnessExecutableItem | null = preview.data?.stage === 'create' ? preview.data.create : null;
  // The one before is only a placeholder: it cannot be accepted, and it is not the command that would run
  const fresh = settled && !preview.isPlaceholderData;
  const item = fresh ? shown : null;
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(() => new Set());
  const consented = item !== null && accepted.has(consentKey(item));
  const toggle = (next: HarnessExecutableItem, on: boolean) =>
    setAccepted((held) => {
      const changed = new Set(held);
      if (on) changed.add(consentKey(next));
      else changed.delete(consentKey(next));
      return changed;
    });
  return {
    applies,
    active,
    path,
    item,
    /** The previous command, while the one for the new name is worked out */
    stale: !fresh && active ? shown : null,
    /** The command is being worked out: asked, or waiting out the typing */
    loading: active && path !== null && (!settled || preview.isPending),
    error: settled ? preview.error : null,
    accepted: consented,
    accepts: accepted,
    toggle,
    /** Create stays off while "with a harness" is on and the starter's command is not accepted */
    blocking: applies && draft.harnessOn && !consented,
  };
}

export type Starter = ReturnType<typeof useStarter>;
