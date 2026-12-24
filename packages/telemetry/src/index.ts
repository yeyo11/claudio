/**
 * What decides whether anything leaves this installation, and the one shape in which it may. Safe in
 * a browser: what needs Node (the installation id's file, the reporter of the Node processes) is behind
 * a subpath of its own, so `apps/web` never pulls it.
 */
export * from './consent.ts';
export * from './envelope.ts';
export * from './event.ts';
export * from './facts.ts';
export * from './frames.ts';
export * from './scrub.ts';
export * from './usage.ts';
