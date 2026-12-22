/**
 * The pieces' colours, read from the `--piece-*` tokens (packages/ui/src/styles/tokens.css) as the
 * page computes them now, the way the terminal reads `--term-*`: no colour is written in the engine,
 * so a theme the tokens change reaches the pieces too.
 */

/** The token behind each colour the engine uses. A failure and a wait are statuses: `--bad`, `--warn`. */
export const PIECE_TOKENS = {
  body: '--piece-body',
  face: '--piece-face',
  base: '--piece-base',
  glass: '--piece-glass',
  inlay: '--piece-inlay',
  mark: '--piece-mark',
  light: '--piece-light',
  fail: '--piece-fail',
  wait: '--piece-wait',
} as const;

export type PieceColour = keyof typeof PIECE_TOKENS;

export interface PiecePalette {
  /** The materials are tuned per theme (roughness, metalness, light), not only coloured */
  dark: boolean;
  colours: Record<PieceColour, string>;
}

type StyleSource = Pick<CSSStyleDeclaration, 'getPropertyValue'> & { colorScheme?: string };

/**
 * The palette in force, or null when a token is missing: a page without the stylesheet has no
 * colours to draw with, and the pieces stay on their pictures there.
 */
export function readPiecePalette(style: StyleSource): PiecePalette | null {
  const colours = {} as Record<PieceColour, string>;
  for (const [name, token] of Object.entries(PIECE_TOKENS) as [PieceColour, string][]) {
    const value = style.getPropertyValue(token).trim();
    if (!value) return null;
    colours[name] = value;
  }
  // `color-scheme` is what tokens.css sets per theme, the system theme included
  const dark = !/\blight\b/.test(style.colorScheme ?? style.getPropertyValue('color-scheme'));
  return { dark, colours };
}

export function currentPiecePalette(): PiecePalette | null {
  return readPiecePalette(getComputedStyle(document.documentElement));
}

/**
 * Calls `apply` when the theme changes: `data-theme` on the root, or the system's preference while
 * the theme follows it. Returns how to stop.
 */
export function watchPieceTheme(apply: () => void): () => void {
  const observer = new MutationObserver(apply);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  const system = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: light)') : null;
  system?.addEventListener('change', apply);
  return () => {
    observer.disconnect();
    system?.removeEventListener('change', apply);
  };
}
