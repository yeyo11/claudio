/**
 * Whether the step pieces are drawn in 3D or shown as their pictures (plan chat-3d-steps §3.6). The
 * decision is a pure function of what the browser reports, so its table is a unit test; the probe
 * that reads the browser is apart from it.
 *
 * The probe's WebGL2 context is the one the engine draws with, handed over rather than thrown away,
 * so a document never holds two.
 */

export type PiecesMode = 'static' | '3d';

export interface PiecesEnv {
  /** `localStorage['claudio-chat-pieces']`: `static` or `3d` wins over everything (e2e and support) */
  flag: string | null;
  /** jsdom, or any page with no real browser behind it */
  jsdom: boolean;
  webgl2: boolean;
  /** `WEBGL_debug_renderer_info`'s renderer string, when the browser gives it */
  gpu: string | null;
  cores: number | undefined;
  memory: number | undefined;
  /** The watchdog or two context losses turned this tab static (§3.4) */
  sessionStatic: boolean;
  /**
   * The desktop shell's display server. Not read since S0's soak allowed 3D on Wayland Electron:
   * kept so a regression there can turn it static in one line.
   */
  sessionType: string | undefined;
}

export const PIECES_FLAG = 'claudio-chat-pieces';
const SESSION_STATIC = 'claudio-chat-pieces-static';

/** The terminal's list (apps/web/src/components/terminal/terminal-model.ts): renderers that are software */
export const SOFTWARE_GL = /swiftshader|llvmpipe|softpipe|virgl|software/i;

export function choosePieces(env: PiecesEnv): PiecesMode {
  if (env.flag === 'static' || env.flag === '3d') return env.flag;
  if (env.jsdom || !env.webgl2) return 'static';
  if (env.sessionStatic) return 'static';
  if (env.gpu && SOFTWARE_GL.test(env.gpu)) return 'static';
  if ((env.cores !== undefined && env.cores <= 2) || (env.memory !== undefined && env.memory <= 2)) return 'static';
  return '3d';
}

/**
 * How a live piece moves at a motion level: it loops only at `full` while the tab is seen. Under
 * `subtle`, `off` and reduced motion (which lib/motion turns into `off`) it is drawn once, still
 * and lit.
 */
export function pieceMotion(level: string | undefined, hidden: boolean): 'loop' | 'still' {
  return level === 'full' && !hidden ? 'loop' : 'still';
}

/** The context the engine asks for: small, never blocking the page's own compositing */
export const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: true,
  antialias: true,
  depth: true,
  stencil: false,
  premultipliedAlpha: true,
  preserveDrawingBuffer: false,
  powerPreference: 'low-power',
};

export interface GlCanvas {
  canvas: HTMLCanvasElement;
  context: WebGL2RenderingContext;
}

/** A fresh offscreen canvas and its WebGL2 context, or null when the browser gives none */
export function createGlCanvas(): GlCanvas | null {
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('webgl2', CONTEXT_ATTRIBUTES);
    return context ? { canvas, context } : null;
  } catch {
    return null;
  }
}

function rendererOf(context: WebGL2RenderingContext): string | null {
  try {
    const info = context.getExtension('WEBGL_debug_renderer_info');
    const name: unknown = info ? context.getParameter(info.UNMASKED_RENDERER_WEBGL) : context.getParameter(context.RENDERER);
    return typeof name === 'string' ? name : null;
  } catch {
    return null;
  }
}

/** Gives a context back at once rather than waiting for the collector */
export function releaseGlCanvas(gl: GlCanvas): void {
  try {
    gl.context.getExtension('WEBGL_lose_context')?.loseContext();
  } catch {
    // already gone
  }
}

function readFlag(): string | null {
  try {
    return localStorage.getItem(PIECES_FLAG);
  } catch {
    return null;
  }
}

export function sessionIsStatic(): boolean {
  try {
    return sessionStorage.getItem(SESSION_STATIC) !== null;
  } catch {
    return false;
  }
}

/** Turns the tab static until it closes, and says why in the console */
export function markSessionStatic(reason: string): void {
  console.warn(`Step pieces: showing pictures for the rest of this session: ${reason}`);
  try {
    sessionStorage.setItem(SESSION_STATIC, reason);
  } catch {
    // not kept across a reload; still static for this page
  }
}

export interface PiecesDecision {
  mode: PiecesMode;
  flag: string | null;
  /** The probe's context when the answer is 3D, for the engine to draw with */
  gl: GlCanvas | null;
}

/** Reads the browser and decides. Without a document (a test, the server) the answer is static. */
export function decidePieces(): PiecesDecision {
  if (typeof document === 'undefined' || typeof navigator === 'undefined') return { mode: 'static', flag: null, gl: null };
  const flag = readFlag();
  const jsdom = /jsdom/i.test(navigator.userAgent);
  const sessionStatic = sessionIsStatic();
  // No context is made when the answer is already known to be static
  const gl = jsdom || flag === 'static' || (sessionStatic && flag !== '3d') ? null : createGlCanvas();
  const nav = navigator as Navigator & { deviceMemory?: number };
  const bridge = (window as Window & { claudioDesktop?: { sessionType?: string } }).claudioDesktop;
  const mode = choosePieces({
    flag,
    jsdom,
    webgl2: gl !== null,
    gpu: gl ? rendererOf(gl.context) : null,
    cores: nav.hardwareConcurrency || undefined,
    memory: nav.deviceMemory,
    sessionStatic,
    sessionType: bridge?.sessionType,
  });
  // Under the `3d` flag a browser with no WebGL2 at all still has nothing to draw with
  if (mode === '3d' && gl) return { mode, flag, gl };
  if (gl) releaseGlCanvas(gl);
  return { mode: 'static', flag, gl: null };
}
