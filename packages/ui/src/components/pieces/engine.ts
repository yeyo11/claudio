/**
 * The step pieces in 3D: the approved prototype (docs/design-system/previews/chat-steps/pieces.js)
 * ported to three's classic `WebGLRenderer` (plan chat-3d-steps §3.2, report chat-steps-s0 §1.2).
 *
 * One renderer on an offscreen canvas of 352 px draws one piece at a time, and each piece is copied
 * into its own small 2D canvas by halving, so scrolling stays the page's. The WebGL canvas is never
 * in the document. Each piece is drawn by its own `render()`, which uploads its own light: never
 * batch several pieces through a renderer that updates light uniforms once per frame (S0 §2.3).
 *
 * The colours come from the `--piece-*` tokens (tokens.ts). The lighting rig (environment panels,
 * key and fill lights) is not a colour of the design but a set of near-white lamps, written as
 * fractions of white so the approved look is kept to the digit.
 *
 * This file and the poses at its end are hashed into assets/manifest.json: a change here means
 * drawing the pictures again (`node scripts/render-pieces.mjs`).
 */
import {
  BoxGeometry,
  CapsuleGeometry,
  CatmullRomCurve3,
  Color,
  DirectionalLight,
  DoubleSide,
  Group,
  LatheGeometry,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  type MeshPhysicalMaterialParameters,
  NeutralToneMapping,
  type Object3D,
  OrthographicCamera,
  PCFShadowMap,
  PlaneGeometry,
  PMREMGenerator,
  PointLight,
  Scene,
  SphereGeometry,
  SRGBColorSpace,
  type Texture,
  TubeGeometry,
  Vector2,
  Vector3,
  WebGLRenderer,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { PieceKind, PiecePose } from './pictures.ts';
import type { PiecePalette } from './tokens.ts';

/** The side of the offscreen canvas, and the largest piece it can copy out */
export const ENGINE_SIZE = 352;

/**
 * One piece's animation state, as the prototype's: `t` its clock in seconds, `p` its progress,
 * `done`/`ok`/`bad` easing from 0 to 1 as it finishes, `n` a check at rest with no verdict, `dt` the
 * frame's seconds and `a` a check's spin.
 */
export interface PieceFrame {
  k: PieceKind;
  t: number;
  p: number;
  done: number;
  ok: number;
  bad: number;
  n: number;
  dt: number;
  a: number;
}

export interface PieceEngine {
  /** The offscreen WebGL canvas, for its context's loss and restore events */
  readonly canvas: HTMLCanvasElement;
  /** Draws one piece and copies it into `target`, resized to `px` × `px` */
  draw(target: HTMLCanvasElement, frame: PieceFrame, px: number): void;
  /** Rebuilds the materials for another theme */
  setPalette(palette: PiecePalette): void;
  /** Frees every GPU resource and the context itself */
  dispose(): void;
}

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ease = (x: number) => x * x * (3 - 2 * x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** A near-white lamp of the lighting rig, as fractions of white in sRGB */
const lamp = (r: number, g: number, b: number) => new Color().setRGB(r, g, b, SRGBColorSpace);

/* where the spill light sits for each piece: x, y, z and its intensity */
const SPILL: Record<PieceKind, readonly [number, number, number, number]> = {
  understand: [0.7, 0.55, 0.7, 2.2],
  build: [0.13, 0.6, -0.16, 2.6],
  fix: [0.74, -0.35, 0.74, 4.2],
  test: [0, 0.42, 0, 1.1],
  help: [0, -0.45, 0, 2.6],
  wait: [0, 0.1, 1.05, 2.4],
  deliver: [0, 0, 0, 5],
};

/* where the eye finds the middle of each piece, so all of them sit on the line of text */
const MID: Record<PieceKind, number> = { understand: 0, build: 0.38, fix: 0.26, test: 0.07, help: 0.4, wait: 0.04, deliver: 0 };

interface Glow {
  m: MeshBasicMaterial;
  set(colour: Color, intensity: number): void;
}

type Updater = (s: PieceFrame) => void;

interface Materials {
  a: MeshPhysicalMaterial;
  b: MeshPhysicalMaterial;
  c: MeshPhysicalMaterial;
  s: MeshPhysicalMaterial;
}

/**
 * Builds the renderer, the scene and its environment on `canvas`, whose WebGL2 `context` the policy
 * already created (one context per document). This is the engine's start: one long task, which the
 * watchdog does not count.
 */
export function createPieceEngine(canvas: HTMLCanvasElement, context: WebGL2RenderingContext, palette: PiecePalette): PieceEngine {
  const R = new WebGLRenderer({ canvas, context, antialias: true, alpha: true, powerPreference: 'low-power' });
  R.setPixelRatio(1);
  R.setSize(ENGINE_SIZE, ENGINE_SIZE, false);
  R.setClearColor(0, 0);
  R.toneMapping = NeutralToneMapping;
  R.toneMappingExposure = 1.12;
  R.shadowMap.enabled = true;
  R.shadowMap.type = PCFShadowMap;

  const cam = new OrthographicCamera(-1.86, 1.86, 1.86, -1.86, 0.1, 40);
  cam.position.set(8, 6.6, 8);
  cam.lookAt(0, 0, 0);
  const root = new Scene();

  // The studio the pieces reflect: bright panels around a dark room, baked once into an environment map
  const env = new Scene();
  env.background = lamp(0.024, 0.031, 0.059);
  const panel = (x: number, y: number, z: number, w: number, h: number, c: Color, i: number) => {
    const m = new Mesh(new PlaneGeometry(w, h), new MeshBasicMaterial({ color: c.multiplyScalar(i), side: DoubleSide }));
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    env.add(m);
  };
  panel(-2, 9, -3, 7, 3, lamp(1, 1, 1), 4);
  panel(-10, 4, 1, 1.4, 9, lamp(0.933, 0.945, 0.973), 8);
  panel(10, 5, -2, 1.2, 9, lamp(0.953, 0.961, 0.98), 9);
  panel(5, 0.5, 11, 9, 1.2, lamp(0.667, 0.698, 0.761), 2.6);
  panel(-3, 1, -11, 10, 1.5, lamp(0.553, 0.592, 0.675), 3);
  const pmrem = new PMREMGenerator(R);
  const environment: Texture = pmrem.fromScene(env, 0.05).texture;
  pmrem.dispose();
  disposeTree(env);
  root.environment = environment;

  const key = new DirectionalLight(lamp(1, 1, 1), 1.5);
  key.position.set(-4.2, 8, 2.2);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -2.4, right: 2.4, top: 2.4, bottom: -2.4, near: 1, far: 20 });
  key.shadow.radius = 6;
  key.shadow.bias = -0.0006;
  key.shadow.normalBias = 0.025;
  root.add(key);

  const near = (
    [
      [lamp(1, 1, 1), 15, -1.9, 2.7, -1.5],
      [lamp(0.902, 0.922, 0.961), 9, 2.7, 1.5, 1.0],
      [lamp(0.725, 0.761, 0.831), 5, -0.4, 1.2, 2.9],
    ] as const
  ).map(([c, p, x, y, z]) => {
    const l = new PointLight(c, p, 0, 2);
    l.position.set(x, y, z);
    root.add(l);
    return { l, p };
  });
  const spill = new PointLight(lamp(1, 1, 1), 0, 2.6, 2);
  root.add(spill);

  // The palette's colours, kept as objects the glows and the check's tone mix in place
  const LIGHT = new Color();
  const MARK = new Color();
  const INLAY = new Color();
  const FAIL = new Color();
  const WAIT = new Color();
  let dark = true;
  let M: Materials;
  /** How far the piece being drawn is at rest: its glows fade to the inlay as it finishes */
  let rest = 0;
  const G: Partial<Record<PieceKind, { o: Group; up: Updater }>> = {};

  const glow = (c: Color = LIGHT): Glow => {
    const m = new MeshBasicMaterial({ color: c.clone(), toneMapped: false, transparent: true });
    return {
      m,
      set(col, i) {
        m.color.copy(col).multiplyScalar(lerp(0.35, 1, clamp(i))).lerp(INLAY, rest);
        m.opacity = lerp(clamp(i * 1.6), 0.55, rest);
      },
    };
  };
  const mixc = new Color();
  /** A check's colour: the work light while it runs, then the inlay, then its verdict */
  const tone = (s: PieceFrame): Color => {
    const v = Math.max(s.ok, s.bad);
    const c = v < 0.5 ? mixc.copy(LIGHT).lerp(INLAY, v * 2) : mixc.copy(INLAY).lerp(s.bad > s.ok ? FAIL : MARK, v * 2 - 1);
    return c.lerp(INLAY, clamp(s.n));
  };

  /* helpers: x, y horizontal, z up, as the drawings were modelled */
  const at = <T extends Object3D>(m: T, x: number, y: number, z: number): T => {
    m.position.set(x, z, -y);
    return m;
  };
  function box(o: Object3D, x: number, y: number, z: number, w: number, d: number, h: number, m: Material, r = 0.03): Mesh {
    const g = r ? new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2.1, h / 2.1, d / 2.1)) : new BoxGeometry(w, h, d);
    const e = new Mesh(g, m);
    e.castShadow = !m.transparent;
    e.receiveShadow = true;
    o.add(at(e, x, y, z));
    return e;
  }
  const cyl = (o: Object3D, z: number, r: number, h: number, m: Material): Mesh => {
    const pts = (
      [
        [0, -h / 2],
        [r - 0.025, -h / 2],
        [r, -h / 2 + 0.025],
        [r, h / 2 - 0.025],
        [r - 0.025, h / 2],
        [0, h / 2],
      ] as const
    ).map(([a, b]) => new Vector2(a, b));
    const e = new Mesh(new LatheGeometry(pts, 96), m);
    e.castShadow = e.receiveShadow = true;
    o.add(at(e, 0, 0, z));
    return e;
  };

  const B: Record<PieceKind, (o: Group) => Updater> = {
    // stacked sheets, the light running through them
    understand(o) {
      box(o, 0, 0, -0.86, 2.05, 2.05, 0.08, M.a);
      const L: Glow[] = [];
      for (let i = 1; i < 4; i++) {
        const z = -0.86 + i * 0.52;
        const g = glow();
        box(o, 0, 0, z, 2.05, 2.05, 0.05, M.s, 0.02);
        [1.3, 0.9, 1.1].forEach((w, k) => {
          box(o, -0.78 + w / 2, -0.56 + k * 0.4, z + 0.032, w, 0.07, 0.008, M.b, 0).castShadow = false;
          box(o, -0.78 + w / 2, -0.56 + k * 0.4, z + 0.042, w, 0.11, 0.01, g.m, 0);
        });
        box(o, 0, -1.028, z, 2.05, 0.015, 0.034, g.m, 0);
        box(o, 1.028, 0, z, 0.015, 2.05, 0.034, g.m, 0);
        L.push(g);
      }
      return (s) => {
        const p = lerp(2 - 1 * Math.cos(s.t * 1.5), 3, s.done);
        L.forEach((g, i) => g.set(LIGHT, Math.max(0, 1 - Math.abs(i + 1 - p) * 1.05) * lerp(1, 0.8, s.done)));
      };
    },
    // blocks rising
    build(o) {
      box(o, 0, 0, -0.72, 2.3, 2.3, 0.2, M.a);
      box(o, 0, 0, -0.57, 2.08, 2.08, 0.12, M.c);
      const g = glow();
      const D = (
        [
          [-0.62, -0.62, 0.7, 0.7, 0.5, M.b],
          [0.38, -0.62, 1.12, 0.7, 0.24, M.a],
          [-0.62, 0.4, 0.7, 1.14, 0.26, M.a],
          [0.13, 0.16, 0.62, 0.66, 1.05, M.b],
          [0.72, 0.16, 0.44, 0.66, 0.62, M.a],
          [0.38, 0.78, 1.12, 0.4, 0.36, M.b],
        ] as const
      ).map(([x, y, w, d, h, m]) => ({ h, e: box(o, x, y, 0, w, d, 1, m) }));
      const cap = box(o, 0.13, 0.16, 0, 0.58, 0.62, 0.02, g.m, 0);
      const ord = [0, 2, 1, 5, 4, 3];
      return (s) => {
        D.forEach((b, i) => {
          const n = ord.indexOf(i);
          const q = ease(clamp(lerp(s.p * 1.7 - n * 0.14, 1, s.done)));
          const h = b.h * (0.1 + 0.9 * q) + 0.015 * Math.sin(s.t * 2.6 + n) * (1 - s.done);
          b.e.scale.y = h;
          b.e.position.y = -0.51 + h / 2;
          if (i === 3) cap.position.y = -0.5 + h;
        });
        g.set(LIGHT, 1);
      };
    },
    // the lifted tile
    fix(o) {
      box(o, 0, 0, -0.63, 2.3, 2.3, 0.16, M.c);
      const g = glow();
      const g2 = glow();
      let lifted: Mesh | undefined;
      for (let i = 0; i < 3; i++)
        for (let j = 0; j < 3; j++) {
          const x = (i - 1) * 0.74;
          const y = (j - 1) * 0.74;
          if (i === 2 && j === 0) {
            box(o, x, y, -0.54, 0.62, 0.62, 0.02, g.m, 0);
            lifted = box(o, x, y, 0, 0.67, 0.67, 0.44, M.b);
            box(lifted, 0, 0, 0.226, 0.34, 0.34, 0.012, g2.m, 0).castShadow = false;
          } else box(o, x, y, -0.33, 0.68, 0.68, 0.44, M.a);
        }
      const m = lifted as Mesh;
      return (s) => {
        const hov = 0.42 + 0.07 * Math.sin(s.t * 2.4);
        m.position.y = lerp(hov, -0.33, ease(s.done));
        m.rotation.y = (1 - s.done) * 0.22 * Math.sin(s.t * 1.3);
        g.set(LIGHT, 1 - s.done * 0.9);
        g2.set(INLAY, 0.9);
      };
    },
    // the dial, ok or fail
    test(o) {
      const d = new Group();
      o.add(at(d, 0, 0, 0.14));
      cyl(d, -0.3, 1.32, 0.22, M.a);
      cyl(d, -0.17, 1.16, 0.06, M.c);
      cyl(d, -0.07, 0.74, 0.18, M.b);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * Math.PI * 2;
        const e = box(d, 1.24 * Math.cos(a), 1.24 * Math.sin(a), -0.186, 0.12, 0.03, 0.014, M.b, 0);
        e.rotation.y = a;
        e.castShadow = false;
      }
      const N = 220;
      const g = glow();
      const pts = Array.from({ length: N + 1 }, (_, i) => {
        const a = (i / N) * Math.PI * 2;
        return new Vector3(0.95 * Math.cos(a), 0, -0.95 * Math.sin(a));
      });
      const geo = new TubeGeometry(new CatmullRomCurve3(pts), N, 0.038, 10, false);
      const arc = new Mesh(geo, g.m);
      const ends = [new Mesh(new SphereGeometry(0.038, 12, 10), g.m), new Mesh(new SphereGeometry(0.038, 12, 10), g.m)] as const;
      const sp = new Group();
      sp.add(arc, ...ends);
      d.add(at(sp, 0, 0, -0.115));
      const seg = (p: readonly [number, number], q: readonly [number, number], m: Material) => {
        const a = new Vector3(p[0], 0, -p[1]);
        const b = new Vector3(q[0], 0, -q[1]);
        const c = new Mesh(new CapsuleGeometry(0.042, a.distanceTo(b), 6, 14), m);
        c.position.copy(a).add(b).multiplyScalar(0.5);
        c.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), b.sub(a).normalize());
        return c;
      };
      const gi = glow();
      const ok = new Group();
      const no = new Group();
      const r = (x: number, y: number): [number, number] => {
        const a = Math.PI / 4;
        return [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)];
      };
      ok.add(seg(r(-0.27, -0.02), r(-0.08, -0.22), gi.m), seg(r(-0.08, -0.22), r(0.3, 0.2), gi.m));
      no.add(seg(r(-0.21, -0.21), r(0.21, 0.21), gi.m), seg(r(-0.21, 0.21), r(0.21, -0.21), gi.m));
      [ok, no].forEach((x) => d.add(at(x, 0, 0, 0.045)));
      return (s) => {
        const L = clamp(lerp(0.1 + 0.82 * s.p, s.bad > 0.5 ? 0.72 : 1, s.done), 0.02, 1);
        const n = Math.max(1, Math.round(L * N));
        geo.setDrawRange(0, n * 60);
        s.a += s.dt * 2.1 * (1 - s.done);
        sp.rotation.y = s.a;
        ends[0].position.copy(pts[0] as Vector3);
        ends[1].position.copy(pts[n] as Vector3);
        const c = tone(s);
        g.set(c, 1);
        gi.set(c, s.done);
        const v = ease(s.done);
        ok.visible = s.ok > 0.02;
        no.visible = s.bad > 0.02;
        ok.scale.setScalar(0.5 + 0.5 * v);
        no.scale.setScalar(0.5 + 0.5 * v);
      };
    },
    // the hub with four satellites
    help(o) {
      box(o, 0, 0, -0.72, 2.3, 2.3, 0.09, M.s, 0.03);
      box(o, 0, 0, -0.26, 0.78, 0.78, 0.84, M.b);
      const top = glow();
      box(o, 0, 0, 0.168, 0.68, 0.68, 0.012, top.m, 0);
      const Q = (
        [
          [-0.84, -0.84],
          [0.84, -0.84],
          [0.84, 0.84],
          [-0.84, 0.84],
        ] as const
      ).map(([x, y]) => {
        box(o, x, y, -0.48, 0.46, 0.46, 0.38, M.a);
        const r = glow();
        const c = glow();
        const k = glow();
        const a = Math.atan2(y, x);
        const l = box(o, x * 0.62, y * 0.62, -0.665, 0.6, 0.018, 0.01, r.m, 0);
        l.rotation.y = a;
        const m = box(o, 0, 0, -0.655, 0.17, 0.05, 0.03, k.m, 0);
        m.rotation.y = a;
        box(o, x, y, -0.284, 0.2, 0.2, 0.012, c.m, 0);
        r.set(INLAY, 0.25);
        return { x, y, m, c, k };
      });
      return (s) => {
        top.set(LIGHT, 1);
        Q.forEach((q, i) => {
          const t = (s.t * 0.55 + i * 0.25) % 1;
          const k = 0.5 + 0.38 * ease(t);
          q.m.position.set(q.x * k, -0.655, -q.y * k);
          q.k.set(LIGHT, Math.sin(Math.PI * t) * (1 - s.done));
          q.c.set(mixc.copy(INLAY).lerp(LIGHT, Math.max(0, Math.cos((t - 0.95) * Math.PI * 2)) * (1 - s.done)), 1);
        });
      };
    },
    // the two doors, lit by the wait colour
    wait(o) {
      box(o, 0, 0, -0.72, 2.3, 2.3, 0.16, M.a);
      box(o, -0.36, 0, 0.1, 0.42, 1.5, 1.46, M.b);
      box(o, 0.36, 0, 0.1, 0.42, 1.5, 1.46, M.s);
      const g = glow(WAIT);
      box(o, -0.36, -0.757, 0.1, 0.05, 0.014, 1.3, g.m, 0);
      box(o, 0.36, -0.757, 0.1, 0.05, 0.014, 1.3, g.m, 0);
      return (s) => g.set(WAIT, 0.62 + 0.38 * Math.sin(s.t * 2));
    },
    // the lid closing
    deliver(o) {
      box(o, 0, 0, -0.44, 1.7, 1.7, 0.84, M.a);
      const g = glow();
      const g2 = glow();
      box(o, 0, 0, -0.005, 1.6, 1.6, 0.05, g.m, 0);
      const l = new Group();
      o.add(l);
      box(l, 0, 0, 0.28, 1.7, 1.7, 0.52, M.b);
      box(l, 0, 0, 0.545, 1.1, 1.1, 0.02, M.c, 0.008);
      const c = box(l, 0, 0, 0.562, 0.36, 0.36, 0.012, g2.m, 0);
      c.rotation.y = Math.PI / 4;
      return (s) => {
        l.position.y = 0.42 * (1 - ease(clamp(Math.max(s.done, s.p * 0.75))));
        g.set(LIGHT, 1);
        g2.set(INLAY, 0.8);
      };
    },
  };

  function build(): void {
    const P = (c: string, r: number, m: number, o: MeshPhysicalMaterialParameters = {}) =>
      new MeshPhysicalMaterial({ color: new Color(c), roughness: r, metalness: m, clearcoat: 0.5, clearcoatRoughness: 0.25, ...o });
    const S = (c: string, op: number) =>
      P(c, 0.55, 0, { transparent: true, opacity: op, clearcoat: 0, specularIntensity: 0.25, side: DoubleSide, depthWrite: false });
    const k = current.colours;
    M = dark
      ? { a: P(k.body, 0.48, 0.55), b: P(k.face, 0.4, 0.5), c: P(k.base, 0.55, 0.5), s: S(k.glass, 0.34) }
      : { a: P(k.body, 0.42, 0.05), b: P(k.face, 0.36, 0.02), c: P(k.base, 0.45, 0.08), s: S(k.glass, 0.4) };
    root.environmentIntensity = dark ? 0.62 : 0.72;
    key.intensity = dark ? 1.5 : 1.35;
    near.forEach(({ l, p }) => (l.intensity = p * (dark ? 1 : 0.62)));
    for (const kind of Object.keys(B) as PieceKind[]) {
      const o = new Group();
      o.visible = false;
      G[kind] = { o, up: B[kind](o) };
      root.add(o);
    }
  }

  function clearPieces(): void {
    for (const kind of Object.keys(G) as PieceKind[]) {
      const g = G[kind];
      if (!g) continue;
      root.remove(g.o);
      disposeTree(g.o);
      delete G[kind];
    }
  }

  let current = palette;
  function applyPalette(next: PiecePalette): void {
    current = next;
    dark = next.dark;
    LIGHT.set(next.colours.light);
    MARK.set(next.colours.mark);
    INLAY.set(next.colours.inlay);
    FAIL.set(next.colours.fail);
    WAIT.set(next.colours.wait);
  }
  applyPalette(palette);
  build();

  const half = new Map<number, HTMLCanvasElement>();
  const scratch = (n: number): HTMLCanvasElement => {
    let c = half.get(n);
    if (!c) {
      c = document.createElement('canvas');
      c.width = c.height = n;
      half.set(n, c);
    }
    return c;
  };

  return {
    canvas,
    draw(target, s, px) {
      const k = s.k;
      const g = G[k];
      if (!g) return;
      g.o.visible = true;
      const q = SPILL[k];
      spill.position.set(q[0], q[1], q[2]);
      spill.color.copy(k === 'wait' ? WAIT : k === 'test' ? tone(s) : LIGHT);
      spill.intensity = q[3] * (dark ? 1 : 0.6);
      rest = ease(clamp(s.done));
      spill.intensity *= 1 - rest * (s.bad > 0.5 ? 0.45 : 1);
      // A check keeps its colour as it finishes: its verdict is the colour
      if (k === 'test') rest = 0;
      g.up(s);
      cam.top = 1.86 - MID[k];
      cam.bottom = -1.86 - MID[k];
      cam.updateProjectionMatrix();
      R.toneMappingExposure = dark ? lerp(1.12, 1.75, ease(clamp(s.done)) * (k === 'test' ? 0.5 : 1)) : 0.98;
      R.render(root, cam);
      g.o.visible = false;

      const n = Math.max(24, Math.min(ENGINE_SIZE, Math.round(px)));
      if (target.width !== n || target.height !== n) target.width = target.height = n;
      const c = target.getContext('2d');
      if (!c) return;
      c.clearRect(0, 0, n, n);
      c.imageSmoothingQuality = 'high';
      // Halving step by step keeps the thin lines a single big downscale would drop
      let src: HTMLCanvasElement = R.domElement;
      let w = ENGINE_SIZE;
      while (w / 2 > n) {
        const h = scratch(w / 2);
        const x = h.getContext('2d');
        if (!x) break;
        x.clearRect(0, 0, w / 2, w / 2);
        x.drawImage(src, 0, 0, w / 2, w / 2);
        src = h;
        w /= 2;
      }
      c.drawImage(src, 0, 0, n, n);
    },
    setPalette(next) {
      applyPalette(next);
      clearPieces();
      build();
    },
    dispose() {
      clearPieces();
      disposeTree(root);
      environment.dispose();
      R.dispose();
      R.forceContextLoss();
      half.clear();
    },
  };
}

function disposeTree(node: Object3D): void {
  node.traverse((child) => {
    if (!(child instanceof Mesh)) return;
    child.geometry.dispose();
    const material = child.material as Material | Material[];
    for (const m of Array.isArray(material) ? material : [material]) m.dispose();
  });
}

/**
 * The still pose each picture is drawn from (the static images, and a finished piece's bitmap): the
 * live one halfway through its work, the finished ones at rest.
 */
export function poseFrame(k: PieceKind, pose: PiecePose): PieceFrame {
  const at = { k, t: 1.7, dt: 0, a: 0, n: 0 };
  switch (pose) {
    case 'live':
      return { ...at, p: 0.55, done: 0, ok: 0, bad: 0 };
    case 'ok':
      return { ...at, p: 1, done: 1, ok: 1, bad: 0 };
    case 'bad':
      return { ...at, p: 1, done: 1, ok: 0, bad: 1 };
    case 'done':
      // A check at rest has no verdict: its dial goes to the inlay, with no mark
      return k === 'test' ? { ...at, p: 1, done: 1, ok: 0, bad: 0, n: 1 } : { ...at, p: 1, done: 1, ok: 1, bad: 0 };
  }
}
