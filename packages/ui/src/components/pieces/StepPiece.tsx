import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { mountPiece, piecesRuntime, piecesStatus, subscribePieces } from './loader.ts';
import { type PieceKind, type PieceState, type PieceTheme, pictureOf, pictureUrl } from './pictures.ts';
import type { PieceSlot } from './scheduler.ts';
import { watchPieceTheme } from './tokens.ts';

export interface StepPieceProps {
  kind: PieceKind;
  state: PieceState;
  /** The box in CSS pixels; without it the stylesheet sizes `.step-piece` */
  size?: number | undefined;
  /** How far a live step has got, 0 to 1 */
  progress?: number | undefined;
  className?: string | undefined;
}

function readTheme(): PieceTheme {
  // `color-scheme` is what tokens.css sets per theme, the system theme included
  return /\blight\b/.test(getComputedStyle(document.documentElement).colorScheme) ? 'light' : 'dark';
}

let theme: PieceTheme | null = null;
const themeListeners = new Set<() => void>();
let stopWatching: (() => void) | null = null;

function subscribeTheme(listener: () => void): () => void {
  themeListeners.add(listener);
  stopWatching ??= watchPieceTheme(() => {
    theme = readTheme();
    themeListeners.forEach((l) => l());
  });
  return () => {
    themeListeners.delete(listener);
    if (themeListeners.size === 0) {
      stopWatching?.();
      stopWatching = null;
      theme = null;
    }
  };
}

const themeNow = (): PieceTheme => (theme ??= readTheme());
const serverTheme = (): PieceTheme => 'dark';
const serverStatus = () => 'static' as const;

/**
 * A step's piece (plan chat-3d-steps §3): its committed picture at once, at its final size, and the
 * 3D engine's canvas in the same box once the engine is loaded and the policy allows it. It is an
 * illustration: hidden from assistive technology, since the step's title says what it shows.
 */
export function StepPiece({ kind, state, size, progress, className }: StepPieceProps) {
  const status = useSyncExternalStore(subscribePieces, piecesStatus, serverStatus);
  const currentTheme = useSyncExternalStore(subscribeTheme, themeNow, serverTheme);
  const host = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const slot = useRef<PieceSlot | null>(null);
  const latest = useRef({ kind, state, progress });
  latest.current = { kind, state, progress };

  useEffect(() => mountPiece(), []);

  // A layout effect: the canvas is drawn before the browser paints the swap
  useLayoutEffect(() => {
    const runtime = piecesRuntime();
    if (status !== '3d' || !runtime || !host.current || !canvas.current) return;
    const attached = runtime.attach(host.current, canvas.current, latest.current);
    slot.current = attached;
    return () => {
      attached.detach();
      slot.current = null;
    };
  }, [status]);

  useLayoutEffect(() => {
    slot.current?.update({ kind, state, progress });
  }, [kind, state, progress]);

  const box = size === undefined ? undefined : { width: size, height: size };
  return (
    <span
      ref={host}
      className={className ? `step-piece ${className}` : 'step-piece'}
      style={box}
      data-piece-mode={status}
      data-piece-kind={kind}
      data-piece-state={state}
      aria-hidden="true"
    >
      {status === '3d' ? (
        <canvas ref={canvas} aria-hidden="true" />
      ) : (
        <img src={pictureUrl(pictureOf(kind, state), currentTheme)} alt="" aria-hidden="true" draggable={false} decoding="async" />
      )}
    </span>
  );
}
