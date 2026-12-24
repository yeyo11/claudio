// The feature recordings, as `pnpm media:site` (scripts/site-media/record.mjs) wrote them.
import data from './manifest.json';

export type ClipLocale = 'en' | 'es';

/** The feature themes of docs/features.md, one clip each; the id is the same in every language. */
export type ClipId =
  | 'chats'
  | 'orchestrations'
  | 'changes'
  | 'accounts'
  | 'projects-board'
  | 'people'
  | 'devices'
  | 'harnesses'
  | 'assistant'
  | 'schedules'
  | 'usage-spend'
  | 'safety'
  | 'terminal'
  | 'from-code'
  | 'phone'
  | 'settings';

export interface Clip {
  id: ClipId;
  theme: ClipId;
  locale: ClipLocale;
  /** Site paths, under /media/<locale>/ */
  webm: string;
  mp4: string;
  poster: string;
  width: number;
  height: number;
  seconds: number;
}

export interface MediaManifest {
  clips: Clip[];
}

export const manifest = data as MediaManifest;

/** The clip of a theme in a language, or undefined when it has not been recorded. */
export function clip(id: ClipId, locale: ClipLocale): Clip | undefined {
  return manifest.clips.find((c) => c.id === id && c.locale === locale);
}
