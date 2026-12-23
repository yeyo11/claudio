'use client';

import { useEffect, useRef, useState } from 'react';
import type { Dictionary } from '@/i18n/index.ts';

/**
 * The features, one chapter each. On a wide window the screen stays in place while the chapters
 * scroll past it and it changes to the one being read; on a narrow one each chapter carries its own.
 */
export function Tour({ t }: { t: Dictionary['tour'] }) {
  const [active, setActive] = useState(0);
  const items = useRef<(HTMLElement | null)[]>([]);

  useEffect(() => {
    // the chapter whose middle is nearest the middle of the window is the one being read
    const seen = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const index = items.current.indexOf(entry.target as HTMLElement);
          if (index >= 0) setActive(index);
        }
      },
      { rootMargin: '-45% 0px -45% 0px' },
    );
    for (const el of items.current) if (el) seen.observe(el);
    return () => seen.disconnect();
  }, []);

  return (
    <section className="tour" id="features" aria-labelledby="tour-title">
      <header className="section-head">
        <h2 id="tour-title">{t.title}</h2>
        <p>{t.lead}</p>
      </header>

      <div className="tour-body">
        <div className="tour-chapters">
          {t.chapters.map((chapter, i) => (
            <article
              key={chapter.id}
              id={chapter.id}
              className="chapter"
              data-active={i === active || undefined}
              ref={(el) => {
                items.current[i] = el;
              }}
            >
              <h3>{chapter.title}</h3>
              <p>{chapter.text}</p>
              <ul>
                {chapter.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
              <figure className="screen chapter-screen">
                <img src={`/media/${chapter.media}.png`} alt="" width={1280} height={800} loading="lazy" decoding="async" />
              </figure>
            </article>
          ))}
        </div>

        <div className="tour-stage" aria-hidden="true">
          <figure className="screen">
            {t.chapters.map((chapter, i) => (
              <img
                key={chapter.id}
                src={`/media/${chapter.media}.png`}
                alt=""
                width={1280}
                height={800}
                loading={i === 0 ? 'eager' : 'lazy'}
                decoding="async"
                data-active={i === active || undefined}
              />
            ))}
          </figure>
        </div>
      </div>
    </section>
  );
}
