/*
 * The person's profile on the core side (plan §7.6, docs/mesh-profile.md): what the default account
 * wants (`profile-collect.ts`), how a received profile is applied to it (`profile-apply.ts`), and the
 * watcher that turns a terminal change into an operation without echoing what was applied
 * (`profile-watch.ts`). Not wired into `Core` here: the wiring hands these the `MeshService`, the
 * canary's result, Claudio's documents and the vault.
 */
export * from './profile-items.ts';
export * from './profile-collect.ts';
export * from './profile-apply.ts';
export * from './profile-watch.ts';
