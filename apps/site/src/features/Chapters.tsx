'use client';

import { useEffect, useRef, useState } from 'react';
import type { Clip as ClipData } from '@/media/manifest.ts';
import { Clip, type ClipLabels } from './Clip.tsx';

export interface ChapterLink {
  href: string;
  label: string;
}

export interface ChapterData {
  /** The chapter's anchor */
  id: string;
  title: string;
  text: string;
  points: readonly string[];
  /** Its recording in the page's language; a chapter without one shows no frame */
  clip?: ClipData;
  /** What the recording shows, in words */
  alt?: string;
  links?: readonly ChapterLink[];
}

interface ChaptersProps {
  chapters: readonly ChapterData[];
  /** h3 under the home's section heading, h2 on a page of its own */
  heading: 'h2' | 'h3';
  labels: ClipLabels;
}

/**
 * Chapters beside one screen. On a wide window the screen stays in place while the chapters scroll
 * past it, and plays the recording of the one being read; on a narrow one each chapter carries its
 * own. The home's tour and the features pages are both told this way.
 */
export function Chapters({ chapters, heading: Heading, labels }: ChaptersProps) {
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

  // One copy of each recording on the screen: two chapters that share one keep it playing between them
  const stage: { clip: ClipData; alt: string }[] = [];
  for (const chapter of chapters) {
    if (chapter.clip && !stage.some((s) => s.clip.id === chapter.clip?.id)) stage.push({ clip: chapter.clip, alt: chapter.alt ?? '' });
  }
  const shown = chapters[active]?.clip?.id;

  return (
    <div className="tour-body">
      <div className="tour-chapters">
        {chapters.map((chapter, i) => (
          <article
            key={chapter.id}
            id={chapter.id}
            className="chapter"
            data-active={i === active || undefined}
            ref={(el) => {
              items.current[i] = el;
            }}
          >
            <Heading>{chapter.title}</Heading>
            <p>{chapter.text}</p>
            {chapter.points.length > 0 && (
              <ul>
                {chapter.points.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            )}
            {chapter.links && chapter.links.length > 0 && (
              <p className="chapter-links">
                {chapter.links.map((link) => (
                  <a key={link.href} href={link.href} className="link">
                    {link.label}
                  </a>
                ))}
              </p>
            )}
            {/* On a narrow window a recording is shown once, under the first chapter that plays it */}
            {chapter.clip && chapter.clip.id !== chapters[i - 1]?.clip?.id && (
              <div className="screen chapter-screen" data-shape={chapter.clip.height > chapter.clip.width ? 'tall' : 'wide'}>
                <Clip clip={chapter.clip} alt={chapter.alt ?? ''} labels={labels} />
              </div>
            )}
          </article>
        ))}
      </div>

      <div className="tour-stage" data-empty={shown ? undefined : true}>
        <div className="screen">
          {stage.map(({ clip, alt }) => (
            <Clip key={clip.id} clip={clip} alt={alt} labels={labels} active={clip.id === shown} className="stage-clip" />
          ))}
        </div>
      </div>
    </div>
  );
}
