import type { ClipId } from '@/media/manifest.ts';

/**
 * The themes of the features page, in the order it tells them: what sets Claudio apart first, then
 * what every agent tool has to do well. The id is the section's anchor (`/features/#devices`) and
 * the key of its copy in src/i18n/features.<locale>.ts.
 */
export const THEME_IDS = [
  'people',
  'coordination',
  'devices',
  'harnesses',
  'team',
  'chats',
  'orchestrations',
  'changes',
  'accounts',
  'assistant',
  'settings',
  'schedules',
  'usage',
  'safety',
  'terminal',
  'phone',
  'api',
] as const;

export type ThemeId = (typeof THEME_IDS)[number];

/**
 * The recording each theme plays. Two themes may share one: the channel where agents coordinate is
 * the second half of the people recording, so the screen keeps playing it from one to the next.
 */
export const THEME_CLIPS: Partial<Record<ThemeId, ClipId>> = {
  people: 'people',
  coordination: 'people',
  devices: 'devices',
  harnesses: 'harnesses',
  team: 'projects-board',
  chats: 'chats',
  orchestrations: 'orchestrations',
  changes: 'changes',
  accounts: 'accounts',
  assistant: 'assistant',
  settings: 'settings',
  schedules: 'schedules',
  usage: 'usage-spend',
  safety: 'safety',
  // not recorded yet (THEMES_WITHOUT_CLIP): the section plays it the moment the manifest has it
  terminal: 'terminal',
  phone: 'phone',
};

/**
 * The themes told without a recording, and why. Such a section shows its still (THEME_STILLS), or
 * when it has none it is told in words across the width of the page, never beside an empty frame.
 */
export const THEMES_WITHOUT_CLIP: Partial<Record<ThemeId, string>> = {
  terminal:
    'The terminal refuses a browser started from an agent’s process (apps/api/src/terminal-gate.ts, reason from-agent), and the recorder is one: it is recorded from a person’s shell with `pnpm media:site terminal`, and plays here the moment the manifest has it.',
  api: 'An API has no screen of its own: the section shows the site’s own API reference as a still, and links to it and to the OpenAI-compatible page.',
};

/** The size of every still: the recordings' own frame, so a still and a clip fill the same screen */
export const STILL_SIZE = { width: 1280, height: 800 } as const;

/**
 * Pictures in place of a recording, by theme: public/stills/<locale>/<name>.webp, taken from the
 * built site in the dark theme at 1280 × 800 with a headless Chrome, and saved as WebP
 */
export const THEME_STILLS: Partial<Record<ThemeId, 'api'>> = {
  api: 'api',
};

/** The pages that tell a theme in depth, linked from its section */
export const THEME_PAGES: Partial<Record<ThemeId, 'people' | 'harnesses' | 'api'>> = {
  people: 'people',
  coordination: 'people',
  harnesses: 'harnesses',
  api: 'api',
};
