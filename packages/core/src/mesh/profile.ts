/*
 * The person's profile on the core side (plan §7.6, docs/mesh-profile.md): what the default account
 * wants (`profile-collect.ts`), how a received profile is applied to it (`profile-apply.ts`), the
 * watcher that turns a terminal change into an operation without echoing what was applied
 * (`profile-watch.ts`), Claudio's documents and the vault's secrets as items (`profile-documents.ts`),
 * and the host `MeshHost` runs them with (`profile-host.ts`).
 */
export * from './profile-items.ts';
export * from './profile-collect.ts';
export * from './profile-apply.ts';
export * from './profile-watch.ts';
export * from './profile-documents.ts';
export * from './profile-host.ts';
