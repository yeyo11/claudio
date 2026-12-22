/**
 * The display server the desktop runs under. Electron picks its windowing layer (the ozone platform)
 * by a hint, so the platform Chromium really uses is read first: an explicit `--ozone-platform=` or
 * `ELECTRON_OZONE_PLATFORM_HINT` wins, and only otherwise the login session's `XDG_SESSION_TYPE`
 * decides. `auto` and anything else are not a choice, so they fall through to the session.
 *
 * Kept apart from preload.ts, which imports `electron` and cannot be loaded by a plain test run.
 */
export type SessionType = 'wayland' | 'x11';

const OZONE_ARG = '--ozone-platform=';

export function sessionTypeOf(env: Readonly<Record<string, string | undefined>>, argv: readonly string[]): SessionType {
  const fromArg = argv.find((arg) => arg.startsWith(OZONE_ARG))?.slice(OZONE_ARG.length);
  const explicit = [fromArg, env.ELECTRON_OZONE_PLATFORM_HINT].find((value) => value === 'wayland' || value === 'x11');
  if (explicit === 'wayland' || explicit === 'x11') return explicit;
  return env.XDG_SESSION_TYPE === 'wayland' ? 'wayland' : 'x11';
}
