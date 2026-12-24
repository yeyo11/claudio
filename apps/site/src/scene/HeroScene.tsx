'use client';

import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import type { PerspectiveCamera } from 'three';
import type { Locale } from '@/i18n/index.ts';
import { type ClipId, clip } from '@/media/manifest.ts';
import { createFleet, type FleetPalette, type FleetTone, type FreeBand, type Pointer } from './fleet.ts';

const TOKENS: Record<keyof FleetPalette, string> = {
  live: '--live',
  ok: '--ok',
  warn: '--warn',
  accent: '--accent',
  accent2: '--accent-2',
  elev: '--bg-elev',
  sunken: '--bg-sunken',
  raised: '--bg-4',
  hover: '--bg-hover',
  muted: '--text-muted',
  text: '--text',
  sans: '--sans',
};

/** The narrowest window whose near window plays its recording: below it the scene keeps to posters */
const WIDE = 900;

interface Look {
  palette: FleetPalette;
  tone: FleetTone;
}

/** The scene's colours as the page computes them now: no colour is written in the scene */
function readLook(): Look | null {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const colours = {} as FleetPalette;
  for (const [name, token] of Object.entries(TOKENS) as [keyof FleetPalette, string][]) {
    const value = style.getPropertyValue(token).trim();
    if (!value) return null;
    colours[name] = value;
  }
  // tokens.css says which scheme it drew with; "system" resolves to one of the two
  return { palette: colours, tone: style.colorScheme.includes('light') ? 'light' : 'dark' };
}

/** The look of the page, read again whenever the theme changes: the switch, or the device under "system" */
function useLook(): Look | null {
  const [look, setLook] = useState<Look | null>(readLook);
  useEffect(() => {
    let frame = 0;
    // the attribute changes first and the styles after: read them on the next frame
    const reread = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const next = readLook();
        setLook((now) => (next && JSON.stringify(next) !== JSON.stringify(now) ? next : now));
      });
    };
    const attribute = new MutationObserver(reread);
    attribute.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    const device = window.matchMedia('(prefers-color-scheme: light)');
    device.addEventListener('change', reread);
    return () => {
      cancelAnimationFrame(frame);
      attribute.disconnect();
      device.removeEventListener('change', reread);
    };
  }, []);
  return look;
}

interface StageProps {
  progress: RefObject<number>;
  free: RefObject<FreeBand>;
  still: boolean;
  paused: boolean;
  look: Look;
  labels: readonly string[];
  locale: Locale;
  onReady: () => void;
}

function Stage({ progress, free, still, paused, look, labels, locale, onReady }: StageProps) {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  const fleet = useMemo(
    () => createFleet(look.palette, labels, gl.capabilities.getMaxAnisotropy(), (id: ClipId) => clip(id, locale), look.tone),
    [gl, look, labels, locale],
  );
  const eased = useRef(progress.current ?? 0);
  const pointer = useRef<Pointer>({ x: 0, y: 0 });
  const leaning = useRef<Pointer>({ x: 0, y: 0 });
  const ready = useRef(false);
  // The scene's own clock: three's Clock is deprecated, and the scene needs only seconds and a step
  const clock = useRef({ start: performance.now(), last: performance.now() });
  const [visible, setVisible] = useState(true);

  useEffect(() => () => fleet.dispose(), [fleet]);

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // No frame runs while the hero is off screen or the tab is hidden, so the recordings are stopped here
  useEffect(() => {
    if (paused || !visible || still) fleet.pause();
  }, [fleet, paused, visible, still]);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      pointer.current = { x: (event.clientX / window.innerWidth) * 2 - 1, y: (event.clientY / window.innerHeight) * 2 - 1 };
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  // A still scene is drawn again when the window or the theme changes, and once its pictures have loaded
  useEffect(() => {
    if (!still) return;
    invalidate();
    const timers = [300, 1200, 3000].map((ms) => setTimeout(() => invalidate(), ms));
    return () => timers.forEach(clearTimeout);
  }, [still, size, invalidate, fleet]);

  useFrame(() => {
    const now = performance.now();
    // after a pause (the hero off screen, a hidden tab) the first step is short, not the whole wait
    const step = Math.min((now - clock.current.last) / 1000, 0.05);
    clock.current.last = now;
    const time = (now - clock.current.start) / 1000;
    const wanted = progress.current ?? 0;
    // the scroll is followed with a little weight, so a wheel's steps become one movement
    const follow = 1 - Math.exp(-step * 7);
    eased.current += (wanted - eased.current) * follow;
    const lean = 1 - Math.exp(-step * 3);
    leaning.current.x += (pointer.current.x - leaning.current.x) * lean;
    leaning.current.y += (pointer.current.y - leaning.current.y) * lean;
    const play = !paused && visible && size.width >= WIDE;
    fleet.update(eased.current, time, camera, size.width, size.height, still, leaning.current, play, free.current ?? undefined);
    if (!ready.current) {
      ready.current = true;
      onReady();
    }
  });

  return <primitive object={fleet.root} />;
}

export interface HeroSceneProps {
  /** How far the hero has scrolled, 0 to 1 */
  progress: RefObject<number>;
  /** What the hero's text leaves free of the view at the start, on a tall window */
  free: RefObject<FreeBand>;
  /** Draw every device at rest, once: reduced motion */
  still: boolean;
  /** Stop drawing: the hero is off screen */
  paused: boolean;
  /** The devices' names, in the page's language */
  labels: readonly string[];
  /** Whose recordings the windows show */
  locale: Locale;
  onReady: () => void;
}

export default function HeroScene({ progress, free, still, paused, labels, locale, onReady }: HeroSceneProps) {
  const look = useLook();
  if (!look) return null;
  return (
    <Canvas
      dpr={[1, 2]}
      frameloop={still ? 'demand' : paused ? 'never' : 'always'}
      camera={{ fov: 30, near: 0.1, far: 120, position: [0, 5, 15] }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      flat
      onCreated={({ gl }) => gl.setClearColor(0, 0)}
    >
      <Stage progress={progress} free={free} still={still} paused={paused} look={look} labels={labels} locale={locale} onReady={onReady} />
    </Canvas>
  );
}
