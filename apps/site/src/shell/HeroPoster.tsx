/**
 * What the hero shows when the 3D scene may not run (no WebGL2, software rendering, a device short
 * of memory, `saveData`, or no script at all): a still of the app, one per theme, at a fixed size so
 * nothing moves when it loads. The page knows before its first paint whether the scene runs
 * (`data-hero` on the root, set in src/Document.tsx), and the poster is displayed only when it does
 * not; `loading="lazy"` keeps a reader whose scene runs from downloading it.
 */
export const POSTER = { width: 1280, height: 800 } as const;

export function HeroPoster() {
  return (
    <div className="hero-poster" aria-hidden="true">
      {(['dark', 'light'] as const).map((theme) => (
        <picture key={theme} className={`hero-poster-${theme}`}>
          <img src={`/media/hero-poster-${theme}.webp`} alt="" width={POSTER.width} height={POSTER.height} loading="lazy" decoding="async" />
        </picture>
      ))}
    </div>
  );
}
