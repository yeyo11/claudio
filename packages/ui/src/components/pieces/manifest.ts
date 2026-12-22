/**
 * What the committed pictures were drawn from, in a form two callers agree on: the script that draws
 * them (scripts/render-pieces.mjs) writes it into assets/manifest.json, and a unit test computes it
 * again from tokens.css and engine.ts and fails when they differ (plan chat-3d-steps §3.5). Raster
 * art with baked colour is the one exception to "colour from classes", and this is what keeps it
 * honest. No app code imports this module.
 */
import type { PieceTheme } from './pictures.ts';

export interface PiecesManifest {
  /** sha256 of engine.ts, which holds the scene and the poses the pictures are drawn in */
  engine: string;
  /** sha256 of each theme's `--piece-*` values, `var()` resolved (canonicalPieceTokens) */
  tokens: Record<PieceTheme, string>;
  /** The files, in drawing order */
  pictures: string[];
  /** The side of each picture in pixels: twice the desktop box of 68 */
  size: number;
  /** The GPU that drew them, for the record */
  renderer: string;
}

/** The blocks of tokens.css each theme is declared in; the system twin is the light block's copy */
function themeBlocks(css: string): Record<PieceTheme, string> {
  const dark = css.indexOf(':root {');
  const light = css.indexOf(":root[data-theme='light'] {");
  const system = css.indexOf(":root[data-theme='system'] {");
  if (dark < 0 || light < dark || system < light) throw new Error('tokens.css: the theme blocks were not found');
  return { dark: css.slice(dark, light), light: css.slice(light, system) };
}

function declarations(block: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of block.matchAll(/^\s*(--[\w-]+):\s*([^;]+);/gm)) found.set(m[1] as string, (m[2] as string).trim());
  return found;
}

/**
 * Every `--piece-*` value of a theme as `name: value` lines, sorted, with `var(--bad)` and the like
 * replaced by their value in the same theme: a change of `--bad` redraws the failed check too.
 */
export function canonicalPieceTokens(css: string): Record<PieceTheme, string> {
  const blocks = themeBlocks(css);
  const canonical = (block: string): string => {
    const all = declarations(block);
    const resolve = (value: string, depth = 0): string =>
      value.replace(/var\((--[\w-]+)\)/g, (whole, name: string) => {
        const next = all.get(name);
        if (next === undefined || depth > 4) throw new Error(`tokens.css: ${whole} is not declared in the same theme`);
        return resolve(next, depth + 1);
      });
    return [...all]
      .filter(([name]) => name.startsWith('--piece-'))
      .map(([name, value]) => `${name}: ${resolve(value).toLowerCase()}`)
      .sort()
      .join('\n');
  };
  return { dark: canonical(blocks.dark), light: canonical(blocks.light) };
}
