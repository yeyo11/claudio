'use client';

import dynamic from 'next/dynamic';
import { useEffect, useRef, useState } from 'react';
import type { Dictionary, Locale } from '@/i18n/index.ts';
import { INSTALL_COMMANDS } from '@/lib/install.ts';
import { HeroPoster } from '@/shell/HeroPoster.tsx';
import { CopyButton } from '@/lib/CopyButton.tsx';
import { DEFAULT_BAND, type FreeBand } from '@/scene/fleet.ts';

// The 3D code is its own chunk and never part of the first paint: the headline is HTML
const HeroScene = dynamic(() => import('@/scene/HeroScene.tsx'), { ssr: false });

/** Which line of the story the scroll is on */
const storyStage = (p: number) => (p < 0.2 ? 0 : p < 0.79 ? 1 : 2);

/** What the script in the page's head decided before the first paint (src/Document.tsx) */
const sceneAllowed = () => document.documentElement.dataset.hero === 'scene';

export function Hero({ t, repoUrl, locale }: { t: Dictionary['hero']; repoUrl: string; locale: Locale }) {
  const section = useRef<HTMLElement>(null);
  const progress = useRef(0);
  const free = useRef<FreeBand>(DEFAULT_BAND);
  const [stage, setStage] = useState(0);
  // while the scene plays it takes the whole window; the headline is there at both ends
  const [away, setAway] = useState(false);
  const [scene, setScene] = useState<'none' | 'loading' | 'ready'>('none');
  const [still, setStill] = useState(false);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    setStill(reduced.matches);
    const onMotion = () => setStill(reduced.matches);
    reduced.addEventListener('change', onMotion);
    if (sceneAllowed()) setScene('loading');
    return () => reduced.removeEventListener('change', onMotion);
  }, []);

  useEffect(() => {
    const el = section.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      frame = 0;
      const rect = el.getBoundingClientRect();
      const span = rect.height - window.innerHeight;
      const p = span > 0 ? Math.min(1, Math.max(0, -rect.top / span)) : 0;
      progress.current = p;
      // what the headline, its buttons and the story leave free of the pinned view, for the opening window
      const pin = el.querySelector<HTMLElement>('.hero-pin')?.getBoundingClientRect();
      const copy = el.querySelector<HTMLElement>('.hero-copy')?.getBoundingClientRect();
      const story = el.querySelector<HTMLElement>('.hero-story')?.getBoundingClientRect();
      if (pin && copy && pin.height > 0 && !el.hasAttribute('data-away')) {
        const top = (copy.bottom - pin.top) / pin.height + 0.02;
        // on a phone the story's line sits at the bottom on a fade 3.5rem tall: the window may reach
        // half way into it
        const bottom = story ? (story.top + 28 - pin.top) / pin.height : DEFAULT_BAND.bottom;
        free.current = bottom - top > 0.12 ? { top, bottom } : DEFAULT_BAND;
      }
      setStage(storyStage(p));
      setAway(p > 0.05 && p < 0.9);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(read);
    };
    read();
    // the headline wraps differently once its font has arrived
    void document.fonts?.ready.then(onScroll);
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    // The scene stops when the hero is off screen, and when the tab is: a browser slows a hidden
    // tab's frames down but does not always stop them, so the page does it itself
    let inView = true;
    const settle = () => setPaused(!inView || document.visibilityState === 'hidden');
    const seen = new IntersectionObserver(([entry]) => {
      inView = Boolean(entry?.isIntersecting);
      settle();
    });
    seen.observe(el);
    document.addEventListener('visibilitychange', settle);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      seen.disconnect();
      document.removeEventListener('visibilitychange', settle);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  // Under reduced motion nothing plays the story line by line: every line is read whole, none marked
  const shown = still ? -1 : stage;

  return (
    <section ref={section} className="hero" data-scene={scene} data-still={still || undefined} data-away={(away && !still && scene !== 'none') || undefined} aria-labelledby="hero-title">
      <div className="hero-pin">
        <div className="hero-canvas" role="img" aria-label={t.sceneLabel}>
          {scene !== 'none' && <HeroScene progress={progress} free={free} still={still} paused={paused} labels={t.devices} locale={locale} onReady={() => setScene('ready')} />}
        </div>

        <div className="hero-copy">
          <h1 id="hero-title" className="hero-title">
            {t.title}
          </h1>
          <p className="hero-lead">{t.lead}</p>
          <div className="hero-command">
            <code>{INSTALL_COMMANDS.script}</code>
            <CopyButton text={INSTALL_COMMANDS.script ?? ''} label={t.copyLabel} copy={t.copy} copied={t.copied} failed={t.copyFailed} />
          </div>
          <div className="hero-actions">
            <a className="btn btn-primary" href="#install">
              {t.install}
            </a>
            <a className="btn btn-quiet" href={repoUrl}>
              {t.source}
            </a>
          </div>
          <p className="hero-requires">{t.requires}</p>
        </div>

        {/* Displayed only where the scene may not run: the hero still shows the app */}
        <HeroPoster />

        <ol className="hero-story">
          {t.story.map((line, i) => (
            <li key={line.title} data-state={i === shown ? 'now' : i < shown ? 'past' : 'next'}>
              <strong>{line.title}</strong>
              <span>{line.text}</span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
