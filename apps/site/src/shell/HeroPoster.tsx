'use client';

import { useEffect, useState } from 'react';

/**
 * What the hero shows when the 3D scene cannot run (no WebGL2, a weak GPU, `saveData`, or no
 * script at all): a still of the app, one per theme, at a fixed size so nothing moves when it
 * loads. The files are placeholders made from the prototype's stills; task `features` replaces them
 * with posters of the recordings at the same paths and size.
 */
export const POSTER = { width: 1280, height: 800 } as const;

export function HeroPoster() {
  // The hero says data-scene="none" until it has checked for WebGL, so with scripts on the poster
  // waits for this mark (site.css): a reader whose scene runs never downloads it
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <div className="hero-poster" data-mounted={mounted || undefined} aria-hidden="true">
      {(['dark', 'light'] as const).map((theme) => (
        <picture key={theme} className={`hero-poster-${theme}`}>
          <img src={`/media/hero-poster-${theme}.webp`} alt="" width={POSTER.width} height={POSTER.height} loading="lazy" decoding="async" />
        </picture>
      ))}
    </div>
  );
}
