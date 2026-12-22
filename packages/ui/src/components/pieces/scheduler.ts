/**
 * The pieces' runtime (plan chat-3d-steps §3.4): one engine, one frame loop, one visibility observer
 * and one bitmap cache for the whole document. It is the lazy chunk's entry, with the engine and
 * three.js behind it.
 *
 * - Only live pieces get frames, at 30 fps, at most four at a time, and only while on screen, at
 *   motion `full` and in a seen tab. Otherwise a live piece is drawn once, still and lit.
 * - A finished piece is drawn once per (kind, pose, theme, size) into a cache of 48 bitmaps, then
 *   copied: scrolling a long transcript renders nothing in 3D.
 * - A lost context puts every piece back on its picture, and the loader rebuilds the engine once the
 *   GPU is back (three's own restore drew nothing after a real GPU crash, S0 §4.2).
 * - The watchdog turns the page static when one render takes over 250 ms, or when three long tasks
 *   over 200 ms fall on the engine's draws. The engine's start (its build and first draw) is one long
 *   task by nature (S0 §2.5) and is never counted.
 * - A tab hidden for a minute gives its context back; a covered window on GNOME Wayland simply gets
 *   no frames (S0 §3.5), and the loop idles there by itself.
 */
import { createPieceEngine, ENGINE_SIZE, type PieceEngine, type PieceFrame, poseFrame } from './engine.ts';
import type { PiecesStats } from './loader.ts';
import { PIECE_KINDS, type PieceKind, type PiecePose, type PieceState, type PieceTheme, pictureOf } from './pictures.ts';
import { type GlCanvas, markSessionStatic, pieceMotion, releaseGlCanvas } from './policy.ts';
import { currentPiecePalette, type PiecePalette, watchPieceTheme } from './tokens.ts';

export interface SlotProps {
  kind: PieceKind;
  state: PieceState;
  /** How far a live step has got, 0 to 1; without it a live piece creeps on by itself */
  progress?: number | undefined;
}

export interface PieceSlot {
  update(props: SlotProps): void;
  detach(): void;
}

export interface PiecesRuntime {
  /** Draws into `canvas` at once, then keeps it drawn; `host` carries `data-piece-animating` */
  attach(host: HTMLElement, canvas: HTMLCanvasElement, props: SlotProps): PieceSlot;
}

/** Why a runtime stopped: hidden for a minute, the watchdog, or a lost context */
export type RuntimeEnd = 'released' | 'tripped' | 'lost';

export interface RuntimeHost {
  gl: GlCanvas;
  flag: string | null;
  stats: PiecesStats;
  ended(reason: RuntimeEnd): void;
  /** The lost context is back: the loader may build a new engine */
  restored(): void;
}

const FRAME_MS = 1000 / 30;
const MAX_ANIMATED = 4;
const CACHE_SIZE = 48;
const RENDER_LIMIT_MS = 250;
const LONG_TASK_MS = 200;
const LONG_TASK_STRIKES = 3;
const RELEASE_AFTER_MS = 60_000;

interface Slot {
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  props: SlotProps;
  kind: PieceKind;
  pose: PiecePose;
  frame: PieceFrame;
  /** When the live piece started, for its creeping progress */
  since: number;
  onScreen: boolean;
  /** Drawn with what it shows now; a slot off screen is drawn when it comes back */
  dirty: boolean;
  animating: boolean;
  px: number;
}

const near = (a: number, b: number, k: number, dt: number) => (Math.abs(b - a) < 0.0015 ? b : a + (b - a) * (1 - Math.exp(-dt * k)));
const TURN = Math.PI * 2;
/** A live piece starts from its picture's pose, so the swap from the picture shows nothing */
const LIVE_P = poseFrame('build', 'live').p;

/** Builds the engine and draws one piece, so the shaders are compiled before any piece shows 3D */
export function startPiecesRuntime(host: RuntimeHost): PiecesRuntime | null {
  const palette = currentPiecePalette();
  if (!palette) return null;
  const startedAt = performance.now();
  let engine: PieceEngine;
  try {
    engine = createPieceEngine(host.gl.canvas, host.gl.context, palette);
    // Every kind once, so no shader is left to compile on a draw the watchdog counts
    const scratch = document.createElement('canvas');
    for (const kind of PIECE_KINDS) engine.draw(scratch, poseFrame(kind, 'live'), 68);
  } catch (error) {
    console.warn('Step pieces: the 3D engine could not start; showing pictures', error);
    releaseGlCanvas(host.gl);
    return null;
  }
  const startEnd = performance.now();
  host.stats.starts += 1;
  host.stats.startMs = Math.round(startEnd - startedAt);
  try {
    performance.measure('claudio-pieces:start', { start: startedAt, end: startEnd });
  } catch {
    // marks are a convenience for the perf script
  }
  return createRuntime(engine, palette, host, startEnd);
}

function createRuntime(engine: PieceEngine, firstPalette: PiecePalette, host: RuntimeHost, startEnd: number): PiecesRuntime {
  const root = document.documentElement;
  const slots = new Set<Slot>();
  const byHost = new Map<Element, Slot>();
  const cache = new Map<string, HTMLCanvasElement>();
  let palette = firstPalette;
  let theme: PieceTheme = palette.dark ? 'dark' : 'light';
  let raf = 0;
  let last = 0;
  let lastDraw = 0;
  let releaseTimer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let strikes = 0;
  /** Recent engine draws as [start, end], to tell the engine's long tasks from the page's */
  const draws: [number, number][] = [];

  const reduce = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const motion = () => pieceMotion(root.dataset.motion ?? (reduce?.matches ? 'off' : 'full'), document.hidden);

  // ---------- drawing ----------

  const pxOf = (slot: Slot): number => {
    const box = slot.host.clientWidth || 68;
    return Math.max(24, Math.min(ENGINE_SIZE, Math.round(box * Math.min(2, window.devicePixelRatio || 1))));
  };

  function render(target: HTMLCanvasElement, frame: PieceFrame, px: number): void {
    const t0 = performance.now();
    engine.draw(target, frame, px);
    const t1 = performance.now();
    host.stats.renders += 1;
    draws.push([t0, t1]);
    if (draws.length > 64) draws.shift();
    if (t1 - t0 > RENDER_LIMIT_MS) trip(`one render took ${Math.round(t1 - t0)} ms`);
  }

  function cached(kind: PieceKind, pose: PiecePose, px: number): HTMLCanvasElement {
    const key = `${kind}|${pose}|${theme}|${px}`;
    let bitmap = cache.get(key);
    if (bitmap) {
      // Most recently used last, so the oldest is the one to go
      cache.delete(key);
      cache.set(key, bitmap);
      return bitmap;
    }
    bitmap = document.createElement('canvas');
    render(bitmap, poseFrame(kind, pose), px);
    cache.set(key, bitmap);
    if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string);
    return bitmap;
  }

  /** At rest: no frame of it is left to ease */
  const settled = (slot: Slot): boolean => {
    if (slot.pose === 'live') return false;
    const target = poseFrame(slot.kind, slot.pose);
    const f = slot.frame;
    return f.done === target.done && f.ok === target.ok && f.bad === target.bad && f.n === target.n && f.p === target.p;
  };

  function draw(slot: Slot): void {
    if (stopped) return;
    slot.px = pxOf(slot);
    slot.dirty = false;
    if (settled(slot)) {
      const bitmap = cached(slot.kind, slot.pose, slot.px);
      if (stopped) return;
      if (slot.canvas.width !== slot.px || slot.canvas.height !== slot.px) slot.canvas.width = slot.canvas.height = slot.px;
      const c = slot.canvas.getContext('2d');
      c?.clearRect(0, 0, slot.px, slot.px);
      c?.drawImage(bitmap, 0, 0);
      return;
    }
    slot.frame.dt = 0;
    render(slot.canvas, slot.frame, slot.px);
  }

  // ---------- state ----------

  function targetOf(props: SlotProps): { kind: PieceKind; pose: PiecePose } {
    return pictureOf(props.kind, props.state);
  }

  /** Moves a slot's frame a step toward what it shows; true while it still has somewhere to go */
  function advance(slot: Slot, dt: number, now: number): boolean {
    const f = slot.frame;
    const target = poseFrame(slot.kind, slot.pose);
    f.dt = dt;
    if (slot.pose === 'live') {
      f.t += dt;
      const creep = Math.min(0.97, LIVE_P + ((now - slot.since) / 1000) * 0.012);
      f.p = near(f.p, slot.props.progress ?? creep, 5, dt);
    } else {
      f.p = near(f.p, target.p, 5, dt);
      // A check comes to rest square, where its picture is drawn
      f.a = near(f.a, Math.round(f.a / TURN) * TURN, 5.5, dt);
    }
    f.done = near(f.done, target.done, 5.5, dt);
    f.ok = near(f.ok, target.ok, 7, dt);
    f.bad = near(f.bad, target.bad, 7, dt);
    f.n = near(f.n, target.n, 7, dt);
    if (slot.pose !== 'live' && f.a === Math.round(f.a / TURN) * TURN && settled(slot)) {
      f.a = 0;
      f.t = target.t;
      return false;
    }
    return true;
  }

  /** Jumps a slot to what it shows, for motion that is not `full` */
  function snap(slot: Slot): void {
    const target = poseFrame(slot.kind, slot.pose);
    if (slot.pose === 'live') {
      slot.frame = { ...target, t: slot.frame.t, p: slot.props.progress ?? target.p };
      return;
    }
    slot.frame = target;
  }

  const wantsFrames = (slot: Slot) => slot.pose === 'live' || !settled(slot);

  function setAnimating(slot: Slot, on: boolean): void {
    if (slot.animating === on) return;
    slot.animating = on;
    slot.host.dataset.pieceAnimating = String(on);
  }

  // ---------- the loop ----------

  function kick(): void {
    if (stopped || raf || motion() !== 'loop') return;
    if (![...slots].some((slot) => slot.onScreen && wantsFrames(slot))) return;
    last = performance.now();
    raf = requestAnimationFrame(tick);
  }

  function tick(now: number): void {
    raf = 0;
    if (stopped) return;
    if (motion() !== 'loop') {
      still();
      return;
    }
    // 30 fps on a 60 Hz screen: every other frame, with a little slack for jitter
    if (now - lastDraw < FRAME_MS - 2) {
      raf = requestAnimationFrame(tick);
      return;
    }
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    lastDraw = now;
    let moving = 0;
    let more = false;
    for (const slot of slots) {
      if (stopped) return;
      if (!slot.onScreen || !wantsFrames(slot) || moving >= MAX_ANIMATED) {
        setAnimating(slot, false);
        continue;
      }
      moving += 1;
      const going = advance(slot, dt, now);
      // Its size from the last measure: no layout read inside the loop
      slot.px ||= pxOf(slot);
      slot.dirty = false;
      if (going) render(slot.canvas, slot.frame, slot.px);
      else draw(slot);
      setAnimating(slot, going);
      more ||= going;
    }
    host.stats.frames += 1;
    host.stats.animating = moving;
    if (more && !stopped) raf = requestAnimationFrame(tick);
    else host.stats.animating = 0;
  }

  /** Motion is not `full`, or the tab is hidden: every piece still, drawn once as it is */
  function still(): void {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    host.stats.animating = 0;
    for (const slot of slots) {
      setAnimating(slot, false);
      snap(slot);
      if (document.hidden) slot.dirty = true;
      else if (slot.onScreen) draw(slot);
      else slot.dirty = true;
    }
  }

  // ---------- what the page tells us ----------

  const visibility = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const slot = byHost.get(entry.target);
      if (!slot) continue;
      slot.onScreen = entry.isIntersecting;
      if (slot.onScreen && slot.dirty && !document.hidden) draw(slot);
      if (!slot.onScreen) setAnimating(slot, false);
    }
    kick();
  });

  const onMotion = new MutationObserver(() => (motion() === 'loop' ? kick() : still()));
  onMotion.observe(root, { attributes: true, attributeFilter: ['data-motion'] });
  reduce?.addEventListener('change', onMotionChange);
  function onMotionChange(): void {
    if (motion() === 'loop') kick();
    else still();
  }

  const stopTheme = watchPieceTheme(() => {
    const next = currentPiecePalette();
    if (!next || JSON.stringify(next) === JSON.stringify(palette)) return;
    palette = next;
    theme = next.dark ? 'dark' : 'light';
    engine.setPalette(next);
    cache.clear();
    for (const slot of slots) {
      if (slot.onScreen && !document.hidden) draw(slot);
      else slot.dirty = true;
    }
  });

  function onVisibility(): void {
    if (document.hidden) {
      still();
      releaseTimer ??= setTimeout(() => end('released'), RELEASE_AFTER_MS);
      return;
    }
    clearTimeout(releaseTimer);
    releaseTimer = undefined;
    for (const slot of slots) if (slot.onScreen && slot.dirty) draw(slot);
    kick();
  }
  document.addEventListener('visibilitychange', onVisibility);

  // ---------- the watchdog ----------

  let longTasks: PerformanceObserver | null = null;
  try {
    longTasks = new PerformanceObserver((list) => {
      for (const task of list.getEntries()) {
        if (task.duration <= LONG_TASK_MS || task.startTime < startEnd) continue;
        const end = task.startTime + task.duration;
        if (!draws.some(([a, b]) => a < end && b > task.startTime)) continue;
        strikes += 1;
        if (strikes >= LONG_TASK_STRIKES) trip(`${strikes} long tasks over ${LONG_TASK_MS} ms fell on its draws`);
      }
    });
    longTasks.observe({ type: 'longtask', buffered: false });
  } catch {
    // no long task timing in this browser: the single-render limit still holds
    longTasks = null;
  }

  function trip(reason: string): void {
    if (stopped) return;
    // The `3d` flag keeps 3D on whatever happens: e2e on SwiftShader, and support
    if (host.flag === '3d') {
      console.warn(`Step pieces: ${reason} (kept in 3D by the ${host.flag} flag)`);
      return;
    }
    markSessionStatic(reason);
    end('tripped');
  }

  // ---------- context loss ----------

  const canvas = engine.canvas;
  function onLost(event: Event): void {
    // Asked for, so the browser restores the context when the GPU is back
    event.preventDefault();
    if (stopped) return;
    end('lost');
    canvas.addEventListener('webglcontextrestored', () => host.restored(), { once: true });
  }
  canvas.addEventListener('webglcontextlost', onLost);

  function end(reason: RuntimeEnd): void {
    if (stopped) return;
    stopped = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    clearTimeout(releaseTimer);
    visibility.disconnect();
    onMotion.disconnect();
    reduce?.removeEventListener('change', onMotionChange);
    stopTheme();
    longTasks?.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    canvas.removeEventListener('webglcontextlost', onLost);
    for (const slot of slots) setAnimating(slot, false);
    slots.clear();
    byHost.clear();
    cache.clear();
    host.stats.animating = 0;
    // A lost context is left as it is until its restore event; anything else is given back now. A
    // restored one is never reused: the loader builds a new engine on a new canvas.
    if (reason !== 'lost') engine.dispose();
    else
      canvas.addEventListener(
        'webglcontextrestored',
        () => {
          try {
            engine.dispose();
          } catch {
            // its context is gone anyway
          }
        },
        { once: true },
      );
    host.ended(reason);
  }

  return {
    attach(slotHost, slotCanvas, props) {
      const { kind, pose } = targetOf(props);
      const slot: Slot = {
        host: slotHost,
        canvas: slotCanvas,
        props,
        kind,
        pose,
        frame: poseFrame(kind, pose),
        since: performance.now(),
        onScreen: true,
        dirty: true,
        animating: false,
        px: 0,
      };
      if (pose === 'live') slot.frame.p = props.progress ?? LIVE_P;
      slots.add(slot);
      byHost.set(slotHost, slot);
      slotHost.dataset.pieceAnimating = 'false';
      visibility.observe(slotHost);
      // Drawn in the same task the canvas replaces the picture, so the swap shows no blank frame
      if (!document.hidden) draw(slot);
      kick();
      return {
        update(next) {
          if (!slots.has(slot)) return;
          const target = targetOf(next);
          const changedPiece = target.kind !== slot.kind;
          slot.props = next;
          if (target.kind === slot.kind && target.pose === slot.pose) return;
          slot.kind = target.kind;
          slot.pose = target.pose;
          if (changedPiece) {
            // Another piece altogether: it starts from its own pose rather than easing out of the last
            slot.frame = poseFrame(target.kind, target.pose);
            slot.since = performance.now();
          }
          if (target.pose === 'live' && changedPiece) slot.frame.p = next.progress ?? LIVE_P;
          if (motion() !== 'loop') snap(slot);
          if (slot.onScreen && !document.hidden) draw(slot);
          else slot.dirty = true;
          kick();
        },
        detach() {
          if (!slots.delete(slot)) return;
          byHost.delete(slotHost);
          visibility.unobserve(slotHost);
          delete slotHost.dataset.pieceAnimating;
        },
      };
    },
  };
}
