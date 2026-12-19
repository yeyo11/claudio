import type { MeshServiceEvent } from '../src/mesh/service.ts';

/**
 * For tests about something else than the confirmation: the person confirms every signature with
 * the person key as soon as it waits (docs/decisions/mesh-person-key-sealed.md), through the same
 * call a confirmation screen makes. `subscribe` is `MeshService.on` or `MeshHost.onEvent`.
 */
export function confirmEverySignature(subscribe: (listener: (event: MeshServiceEvent) => void) => () => void, approve: (id: string) => Promise<void>): () => void {
  return subscribe((event) => {
    if (event.event !== 'signing.pending') return;
    // A failed confirmation fails the request that waited, which the test sees there
    approve(event.params.id).catch(() => undefined);
  });
}
