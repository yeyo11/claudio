'use client';

import { useEffect, useRef, useState } from 'react';
import type { Clip as ClipData } from '@/media/manifest.ts';
import { Clip, type ClipLabels } from './Clip.tsx';

export interface ChapterLink {
  href: string;
  label: string;
}

/** A picture of a screen, for a chapter that has no recording of its own (public/stills/) */
export interface ChapterStill {
  src: string;
  width: number;
  height: number;
}

export interface ChapterData {
  /** The chapter's anchor */
  id: string;
  title: string;
  text: string;
  points: readonly string[];
  /** Its recording in the page's language */
  clip?: ClipData;
  /** A still in place of a recording; a chapter with neither is told in words across the page */
  still?: ChapterStill;
  /** What the recording or the still shows, in words */
  alt?: string;
  links?: readonly ChapterLink[];
}

interface ChaptersProps {
  chapters: readonly ChapterData[];
  /** h3 under the home's section heading, h2 on a page of its own */
  heading: 'h2' | 'h3';
  labels: ClipLabels;
}

/** What a chapter shows on the screen beside it, by one key: chapters that share a recording share it */
const mediaKey = (chapter: ChapterData): string | undefined => chapter.clip?.id ?? chapter.still?.src;

/**
 * Chapters beside one screen. On a wide window the screen stays in place while the chapters scroll
 * past it, and plays the recording of the one being read; on a narrow one each chapter carries its
 * own. A chapter with nothing to show stands across the whole width between two runs of chapters,
 * rather than beside an empty screen. The home's tour and the features pages are told this way.
 */
export function Chapters({ chapters, heading, labels }: ChaptersProps) {
  const runs: { text: boolean; chapters: ChapterData[] }[] = [];
  for (const chapter of chapters) {
    const text = mediaKey(chapter) === undefined;
    const last = runs[runs.length - 1];
    if (last && !text && !last.text) last.chapters.push(chapter);
    else runs.push({ text, chapters: [chapter] });
  }
  return (
    <div className="chapters">
      {runs.map((run) =>
        run.text ? (
          run.chapters.map((chapter) => <TextChapter key={chapter.id} chapter={chapter} heading={heading} />)
        ) : (
          <ChapterRun key={run.chapters[0]?.id} chapters={run.chapters} heading={heading} labels={labels} />
        ),
      )}
    </div>
  );
}

function ChapterBody({ chapter, heading: Heading }: { chapter: ChapterData; heading: 'h2' | 'h3' }) {
  return (
    <>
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
    </>
  );
}

/** A chapter told in words alone: no screen beside it, so it takes the width of both columns */
function TextChapter({ chapter, heading }: { chapter: ChapterData; heading: 'h2' | 'h3' }) {
  return (
    <article id={chapter.id} className="chapter chapter-text" data-active>
      <ChapterBody chapter={chapter} heading={heading} />
    </article>
  );
}

/** A still in the screen's place: the same frame as a recording, without the motion */
function Still({ still, alt, active = true, describe = true, className }: { still: ChapterStill; alt: string; active?: boolean; describe?: boolean; className?: string }) {
  return (
    <figure className={['clip', 'still', className].filter(Boolean).join(' ')} data-shape="wide" data-active={active || undefined}>
      <div className="clip-frame">
        <img className="clip-poster" src={still.src} alt="" width={still.width} height={still.height} loading="lazy" decoding="async" />
      </div>
      {describe && <figcaption className="clip-alt">{alt}</figcaption>}
    </figure>
  );
}

function ChapterRun({ chapters, heading, labels }: ChaptersProps) {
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
  const stage: { key: string; clip?: ClipData; still?: ChapterStill; alt: string }[] = [];
  for (const chapter of chapters) {
    const key = mediaKey(chapter);
    if (key && !stage.some((s) => s.key === key)) stage.push({ key, clip: chapter.clip, still: chapter.still, alt: chapter.alt ?? '' });
  }
  const current = chapters[active];
  const shown = current ? mediaKey(current) : undefined;
  const shownAt = stage.findIndex((s) => s.key === shown);

  return (
    <div className="tour-body">
      <div className="tour-chapters">
        {chapters.map((chapter, i) => {
          const key = mediaKey(chapter);
          const previous = chapters[i - 1];
          return (
            <article
              key={chapter.id}
              id={chapter.id}
              className="chapter"
              data-active={i === active || undefined}
              ref={(el) => {
                items.current[i] = el;
              }}
            >
              <ChapterBody chapter={chapter} heading={heading} />
              {/* On a narrow window a recording is shown once, under the first chapter that plays it */}
              {key && key !== (previous ? mediaKey(previous) : undefined) && (
                <div className="screen chapter-screen" data-shape={chapter.clip && chapter.clip.height > chapter.clip.width ? 'tall' : 'wide'}>
                  {chapter.clip ? (
                    <Clip clip={chapter.clip} alt={chapter.alt ?? ''} labels={labels} />
                  ) : chapter.still ? (
                    <Still still={chapter.still} alt={chapter.alt ?? ''} />
                  ) : null}
                </div>
              )}
            </article>
          );
        })}
      </div>

      <div className="tour-stage" data-empty={shown ? undefined : true}>
        <div className="screen">
          {stage.map(({ key, clip, still, alt }, i) =>
            clip ? (
              <Clip key={key} clip={clip} alt={alt} labels={labels} active={key === shown} near={Math.abs(i - Math.max(shownAt, 0)) <= 1} className="stage-clip" />
            ) : still ? (
              <Still key={key} still={still} alt={alt} active={key === shown} className="stage-clip" />
            ) : null,
          )}
        </div>
      </div>
    </div>
  );
}
