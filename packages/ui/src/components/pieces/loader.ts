/**
 * When the 3D engine loads, and what the pieces show meanwhile (plan chat-3d-steps §3.3). This module
 * is in the chat's own chunk; three.js and the runtime are behind one `import()`, fetched only when a
 * piece is mounted, the policy allows 3D, the tab is seen and the browser is idle.
 *
 * The policy's probe is behind an `import()` too, a small chunk of its own: a browser that ends up
 * static pays for it only at idle time, and the chat's chunk carries only the pictures' URLs.
 *
 * Every piece follows one status: `static` shows its picture, `3d` its canvas. A lost context, the
 * watchdog or a tab hidden for a minute puts every piece back on its picture at once.
 */
import type { GlCanvas, PiecesMode } from './policy.ts';
import type { PiecesRuntime, RuntimeEnd } from './scheduler.ts';

type Policy = typeof import('./policy.ts');

/** What the perf script and the 3D spec read (`window.__claudioPieces`) */
export interface PiecesStats {
  mode: PiecesMode;
  /** Engine starts: the first, and each rebuild after a loss or a release */
  starts: number;
  /** 3D renders, of any piece */
  renders: number;
  /** Frames of the animation loop */
  frames: number;
  /** Pieces moving now */
  animating: number;
  losses: number;
  /** Milliseconds of the last start, from the chunk loaded to the first piece drawn */
  startMs: number | null;
}

export const piecesStats: PiecesStats = { mode: 'static', starts: 0, renders: 0, frames: 0, animating: 0, losses: 0, startMs: null };

/** `idle` may start; `waiting` for idle time or the chunk; `running`; `lost` until the GPU is back; `off` for this page */
type Phase = 'idle' | 'waiting' | 'running' | 'lost' | 'off';

let phase: Phase = 'idle';
let status: PiecesMode = 'static';
let runtime: PiecesRuntime | null = null;
let mounted = 0;
let policy: Policy | null = null;
const lossTimes: number[] = [];
const listeners = new Set<() => void>();
const LOSS_WINDOW_MS = 10 * 60_000;

function setStatus(next: PiecesMode): void {
  piecesStats.mode = next;
  if (status === next) return;
  status = next;
  listeners.forEach((listener) => listener());
}

export function subscribePieces(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const piecesStatus = (): PiecesMode => status;
export const piecesRuntime = (): PiecesRuntime | null => runtime;

const idle = (run: () => void): void => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 1500 });
  else setTimeout(run, 200);
};

function ended(reason: RuntimeEnd, flag: string | null): void {
  runtime = null;
  setStatus('static');
  if (reason === 'released') {
    phase = 'idle';
    return;
  }
  if (reason === 'tripped') {
    phase = 'off';
    return;
  }
  // A lost context: one rebuild is tried once the GPU is back; a second loss soon after ends it
  piecesStats.losses += 1;
  const now = Date.now();
  lossTimes.push(now);
  const recent = lossTimes.filter((at) => now - at < LOSS_WINDOW_MS).length;
  if (recent >= 2 && flag !== '3d') {
    policy?.markSessionStatic(`the WebGL context was lost ${recent} times in 10 minutes`);
    phase = 'off';
    return;
  }
  phase = 'lost';
}

function restored(): void {
  if (phase !== 'lost') return;
  phase = 'idle';
  ensure();
}

/** Starts the engine when everything allows it; a no-op otherwise, so any caller may ask */
function ensure(): void {
  if (phase !== 'idle' || mounted === 0 || typeof document === 'undefined' || document.hidden) return;
  phase = 'waiting';
  // The probe creates a WebGL context, which can take tens of milliseconds: idle time too
  idle(() => {
    if (mounted === 0 || document.hidden) {
      phase = 'idle';
      return;
    }
    /** The probe's context, given back if the engine never takes it */
    let held: GlCanvas | null = null;
    import('./policy.ts')
      .then(async (loaded) => {
        policy = loaded;
        const decision = loaded.decidePieces();
        if (decision.mode !== '3d' || !decision.gl) {
          phase = 'off';
          return;
        }
        const gl = decision.gl;
        held = gl;
        const giveUp = (next: Phase) => {
          loaded.releaseGlCanvas(gl);
          phase = next;
        };
        const { startPiecesRuntime } = await import('./scheduler.ts');
        if (mounted === 0 || document.hidden) return giveUp('idle');
        performance.mark('claudio-pieces:chunk');
        const started = startPiecesRuntime({
          gl,
          flag: decision.flag,
          stats: piecesStats,
          ended: (reason) => ended(reason, decision.flag),
          restored,
        });
        if (!started) return giveUp('off');
        held = null;
        runtime = started;
        phase = 'running';
        setStatus('3d');
      })
      .catch((error: unknown) => {
        console.warn('Step pieces: the 3D engine did not load; showing pictures', error);
        if (held) policy?.releaseGlCanvas(held);
        phase = 'off';
      });
  });
}

if (typeof document !== 'undefined') {
  // A runtime released while the tab was hidden starts again when it is seen
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) ensure();
  });
  (window as Window & { __claudioPieces?: PiecesStats }).__claudioPieces = piecesStats;
}

/** A piece is on the page: the engine may be needed. Returns how to say it left. */
export function mountPiece(): () => void {
  mounted += 1;
  ensure();
  return () => {
    mounted -= 1;
  };
}
