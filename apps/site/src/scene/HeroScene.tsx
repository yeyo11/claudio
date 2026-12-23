'use client';

import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { type RefObject, useEffect, useMemo, useRef } from 'react';
import type { PerspectiveCamera } from 'three';
import { createFleet, type FleetPalette, type Pointer } from './fleet.ts';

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
  sans: '--sans',
};

/** The scene's colours as the page computes them now: no colour is written in the scene */
function readPalette(): FleetPalette | null {
  const style = getComputedStyle(document.documentElement);
  const colours = {} as FleetPalette;
  for (const [name, token] of Object.entries(TOKENS) as [keyof FleetPalette, string][]) {
    const value = style.getPropertyValue(token).trim();
    if (!value) return null;
    colours[name] = value;
  }
  return colours;
}

interface StageProps {
  progress: RefObject<number>;
  still: boolean;
  palette: FleetPalette;
  labels: readonly string[];
  onReady: () => void;
}

function Stage({ progress, still, palette, labels, onReady }: StageProps) {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  const fleet = useMemo(() => createFleet(palette, labels, gl.capabilities.getMaxAnisotropy()), [gl, palette, labels]);
  const eased = useRef(progress.current ?? 0);
  const pointer = useRef<Pointer>({ x: 0, y: 0 });
  const leaning = useRef<Pointer>({ x: 0, y: 0 });
  const ready = useRef(false);

  useEffect(() => () => fleet.dispose(), [fleet]);

  useEffect(() => {
    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      pointer.current = { x: (event.clientX / window.innerWidth) * 2 - 1, y: (event.clientY / window.innerHeight) * 2 - 1 };
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => window.removeEventListener('pointermove', onMove);
  }, []);

  // A still scene is drawn again when the window changes, and once its pictures have loaded
  useEffect(() => {
    if (!still) return;
    invalidate();
    const timers = [300, 1200, 3000].map((ms) => setTimeout(() => invalidate(), ms));
    return () => timers.forEach(clearTimeout);
  }, [still, size, invalidate]);

  useFrame((state, dt) => {
    const step = Math.min(dt, 0.05);
    const wanted = progress.current ?? 0;
    // the scroll is followed with a little weight, so a wheel's steps become one movement
    const follow = 1 - Math.exp(-step * 7);
    eased.current += (wanted - eased.current) * follow;
    const lean = 1 - Math.exp(-step * 3);
    leaning.current.x += (pointer.current.x - leaning.current.x) * lean;
    leaning.current.y += (pointer.current.y - leaning.current.y) * lean;
    fleet.update(eased.current, state.clock.elapsedTime, camera, size.width, size.height, still, leaning.current);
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
  /** Draw every device at rest, once: reduced motion */
  still: boolean;
  /** Stop drawing: the hero is off screen */
  paused: boolean;
  /** The devices' names, in the page's language */
  labels: readonly string[];
  onReady: () => void;
}

export default function HeroScene({ progress, still, paused, labels, onReady }: HeroSceneProps) {
  const palette = useMemo(readPalette, []);
  if (!palette) return null;
  return (
    <Canvas
      dpr={[1, 2]}
      frameloop={still ? 'demand' : paused ? 'never' : 'always'}
      camera={{ fov: 30, near: 0.1, far: 120, position: [0, 5, 15] }}
      gl={{ antialias: true, alpha: true, powerPreference: 'high-performance' }}
      flat
      onCreated={({ gl }) => gl.setClearColor(0, 0)}
    >
      <Stage progress={progress} still={still} palette={palette} labels={labels} onReady={onReady} />
    </Canvas>
  );
}
