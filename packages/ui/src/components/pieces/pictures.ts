/// <reference types="vite/client" />
// (the reference: the tests type-check this file without the package's Vite types, and it uses import.meta.glob)
/**
 * What a step piece shows, by name: the seven kinds, the states a step can be in, and the committed
 * picture that stands for each (plan chat-3d-steps §3.5). This module is in the chat's own chunk, so
 * it knows nothing of three.js.
 */

/** The seven kinds of step (plan §1.2). */
export const PIECE_KINDS = ['understand', 'build', 'fix', 'test', 'help', 'wait', 'deliver'] as const;
export type PieceKind = (typeof PIECE_KINDS)[number];

/**
 * A step's state as the piece draws it:
 * - `live`: lit and moving;
 * - `ok`, `bad`: finished, and for a check its verdict;
 * - `wait`: live but waiting for the person, drawn as the doors in `--piece-wait` whatever the kind;
 * - `still`: finished with nothing to say (an interrupted step, a bar row in its grace, the fold).
 */
export const PIECE_STATES = ['live', 'ok', 'bad', 'wait', 'still'] as const;
export type PieceState = (typeof PIECE_STATES)[number];

/**
 * The poses the engine draws and the pictures stand for. `done` is graphite at rest; a check has a
 * verdict, so it also has `ok` and `bad`, and its `done` is the dial with no mark.
 */
export type PiecePose = 'live' | 'done' | 'ok' | 'bad';

export type PieceTheme = 'dark' | 'light';

export interface PiecePicture {
  kind: PieceKind;
  pose: PiecePose;
}

/** Every picture of one theme: two per kind, four for a check. */
export const PIECE_PICTURES: readonly PiecePicture[] = PIECE_KINDS.flatMap((kind): PiecePicture[] =>
  (kind === 'test' ? (['live', 'ok', 'bad', 'done'] as const) : (['live', 'done'] as const)).map((pose) => ({ kind, pose })),
);

/**
 * The picture a piece shows. A wait for permission is the doors, lit, on any kind. Only a check
 * draws a failure, because only a check has a verdict to show: another failed step is graphite, and
 * its title says it failed.
 */
export function pictureOf(kind: PieceKind, state: PieceState): PiecePicture {
  if (state === 'wait') return { kind: 'wait', pose: 'live' };
  if (state === 'live') return { kind, pose: 'live' };
  if (kind === 'test' && state !== 'still') return { kind, pose: state };
  return { kind, pose: 'done' };
}

export const pictureFile = ({ kind, pose }: PiecePicture, theme: PieceTheme): string => `${kind}-${pose}-${theme}.webp`;

/*
 * Vite turns the glob into one asset URL per file, so a picture is fetched only when a piece shows it.
 * `no-inline` keeps the small ones out of the chunk as data URIs: thirty of them would weigh on the
 * chat's entry. Outside Vite (the unit tests run the source under Node) there is no glob, and a
 * relative path is enough, since nothing loads it there.
 */
const urls: Record<string, string> = import.meta.env
  ? import.meta.glob<string>('./assets/*.webp', { eager: true, query: '?no-inline', import: 'default' })
  : {};

export function pictureUrl(picture: PiecePicture, theme: PieceTheme): string {
  const file = pictureFile(picture, theme);
  return urls[`./assets/${file}`] ?? `./assets/${file}`;
}
