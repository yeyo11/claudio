'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Clip as ClipData } from '@/media/manifest.ts';
import './features.css';

export interface ClipLabels {
  play: string;
  pause: string;
}

interface ClipProps {
  clip: ClipData;
  /** What the recording shows, for a reader who cannot see it */
  alt: string;
  labels: ClipLabels;
  /** In a stack of clips (the screen beside the chapters) only the active one shows and plays */
  active?: boolean;
  /** In a stack, whether the reader is at this clip or next to it: its poster is fetched from then on */
  near?: boolean;
  /** Read the alternative aloud: false where another copy of the same clip already says it */
  describe?: boolean;
  className?: string;
}

type Connection = { saveData?: boolean };

/** Whether this reader asked for a still page or a light one: then a clip waits for its button */
function wantsStill(): boolean {
  const saving = (navigator as Navigator & { connection?: Connection }).connection?.saveData === true;
  return saving || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/*
 * The reader's choice, play or pause, for every recording of the page at once: a looping video must
 * have a pause (WCAG 2.2.2), and one pressed on the tour's screen should not be undone by the next
 * chapter's recording starting by itself. null until the reader chooses.
 */
type Choice = 'play' | 'pause' | null;
let choice: Choice = null;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const choose = (next: Exclude<Choice, null>) => {
  choice = next;
  for (const listener of listeners) listener();
};

/**
 * One recording of the app: muted, looping, inline, and fetched only once it plays. It plays while
 * it is on screen and the tab is visible, and stops otherwise. Its button pauses it, and every other
 * recording of the page with it, and plays them again. Under reduced motion or `saveData` it stays
 * on its poster until the reader presses play.
 *
 * The poster is an <img> under the video, not the video's `poster` attribute: an image can load
 * lazily, so a page of seventeen recordings fetches only the posters the reader scrolls to, and it
 * keeps its fixed size with or without scripts. In a stack every clip is in the window at once, where
 * lazy loading fetches them all, so a stacked clip has its poster only once the reader is near it.
 */
export function Clip({ clip, alt, labels, active = true, near = true, describe = true, className }: ClipProps) {
  const figure = useRef<HTMLElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [inView, setInView] = useState(false);
  const [visible, setVisible] = useState(true);
  const [still, setStill] = useState(false);
  const chosen = useSyncExternalStore(
    subscribe,
    () => choice,
    () => null,
  );
  const [playing, setPlaying] = useState(false);
  const [reached, setReached] = useState(near);

  useEffect(() => {
    if (near) setReached(true);
  }, [near]);

  useEffect(() => {
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const read = () => setStill(wantsStill());
    read();
    motion.addEventListener('change', read);
    const onVisibility = () => setVisible(document.visibilityState === 'visible');
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      motion.removeEventListener('change', read);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    const el = figure.current;
    if (!el) return;
    const seen = new IntersectionObserver(([entry]) => setInView(Boolean(entry?.isIntersecting)), { threshold: 0.3 });
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  // what the reader asked for, or by default: moving unless the reader asked for a still page
  const wanted = chosen ? chosen === 'play' : !still;
  const shouldPlay = active && inView && visible && wanted;

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    if (shouldPlay) {
      // React does not always carry `muted` to the element, and a browser plays by itself only a muted video
      v.muted = true;
      void v.play().catch(() => setPlaying(false));
    } else if (!v.paused) {
      v.pause();
    }
  }, [shouldPlay]);

  const tall = clip.height > clip.width;
  return (
    <figure ref={figure} className={['clip', className].filter(Boolean).join(' ')} data-shape={tall ? 'tall' : 'wide'} data-active={active || undefined} data-playing={playing || undefined}>
      <div className="clip-frame">
        {reached && <img className="clip-poster" src={clip.poster} alt="" width={clip.width} height={clip.height} loading="lazy" decoding="async" />}
        <video
          ref={video}
          className="clip-video"
          width={clip.width}
          height={clip.height}
          muted
          loop
          playsInline
          preload="none"
          aria-hidden="true"
          tabIndex={-1}
          onPlaying={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        >
          <source src={clip.webm} type="video/webm" />
          <source src={clip.mp4} type="video/mp4" />
        </video>
        {/* Always there, so a moving recording can always be stopped; its name says what it will do */}
        <button type="button" className="clip-play" aria-label={wanted ? labels.pause : labels.play} tabIndex={active ? 0 : -1} onClick={() => choose(wanted ? 'pause' : 'play')}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
            {wanted ? <path d="M8 5h3v14H8zM13 5h3v14h-3z" /> : <path d="M8 5.5v13l10.5-6.5z" />}
          </svg>
        </button>
      </div>
      {describe && <figcaption className="clip-alt">{alt}</figcaption>}
    </figure>
  );
}
