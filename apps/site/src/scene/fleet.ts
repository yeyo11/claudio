/**
 * The home page's scene: Claudio's own windows, standing on the devices they run on. One task on one
 * device becomes agents at work on several, a phone is asked for permission, and everything folds
 * into the window where the change is reviewed. What the windows show are the posters of the app's
 * recordings in the page's language, and the window the camera is close to plays its recording, so
 * the scene is the product and not a symbol of it.
 *
 * Nothing in this file knows React: `createFleet` returns what to add to the scene and one `update`
 * per frame, driven by how far the page has scrolled.
 */
import {
  AdditiveBlending,
  CanvasTexture,
  CatmullRomCurve3,
  Color,
  DirectionalLight,
  ExtrudeGeometry,
  Group,
  HemisphereLight,
  LinearMipmapLinearFilter,
  type Material,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  type Object3D,
  type PerspectiveCamera,
  PlaneGeometry,
  Shape,
  Float32BufferAttribute,
  ShapeGeometry,
  SphereGeometry,
  SRGBColorSpace,
  Texture,
  TextureLoader,
  TubeGeometry,
  Vector3,
  VideoTexture,
} from 'three';
import type { Clip, ClipId } from '@/media/manifest.ts';

/** The tokens the scene draws with: no colour is written here */
export interface FleetPalette {
  live: string;
  ok: string;
  warn: string;
  accent: string;
  accent2: string;
  elev: string;
  sunken: string;
  raised: string;
  hover: string;
  muted: string;
  text: string;
  sans: string;
}

export interface Pointer {
  x: number;
  y: number;
}

/** Light pages need a lighter night: the pool and the floor are drawn softer there */
export type FleetTone = 'dark' | 'light';

/**
 * The band of the view, as shares of its height from the top, that the hero's text leaves free at
 * the start of the scroll on a tall window: below the headline and its buttons, above the story.
 */
export interface FreeBand {
  top: number;
  bottom: number;
}

/** Where the opening window went before the hero measured its text: about the lower half */
export const DEFAULT_BAND: FreeBand = { top: 0.45, bottom: 0.95 };

export interface Fleet {
  root: Group;
  /**
   * `progress` is the scroll, 0 to 1; `time` is seconds; `still` draws the opening frame at rest,
   * framed for the hero's still layout; `play` lets the window the camera is close to play its
   * recording; `free` is where the opening window may stand on a tall window.
   */
  update(progress: number, time: number, camera: PerspectiveCamera, width: number, height: number, still: boolean, pointer: Pointer, play: boolean, free?: FreeBand): void;
  /** Stop every recording: the hero left the window, or the tab was hidden */
  pause(): void;
  dispose(): void;
}

/** A window this close fills enough of the view for its recording to be read, as a share of its width */
const NEAR = 0.3;

/** The site's one breakpoint (60rem in src/styles/site.css): below it the still hero puts the scene under the copy */
const NARROW = 960;

/**
 * Where the hero's copy ends on a wide window, as a share of the width: its gutter (`--gutter`,
 * clamp(1.25rem, 4.4vw, 4rem)), the copy (38rem at most) and a little air. The scene keeps its
 * subject right of it, so no window is drawn behind the headline or the command.
 */
function copyEdge(width: number): number {
  const rem = 16;
  const gutter = clamp(0.044 * width, 1.25 * rem, 4 * rem);
  return Math.min(0.66, (gutter + 38 * rem + 1.75 * rem) / Math.max(1, width));
}

/** A part of the view, as shares of its width and height from the top left */
interface Region {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * How far the camera stands from a window of `w` × `h` so that it fits `region`, and where on the
 * view its centre goes. A little margin covers the window's turn and the perspective.
 */
function frameIn(region: Region, w: number, h: number, aspect: number, fov: number): { distance: number; px: number; py: number } {
  const span = 2 * Math.tan((fov * Math.PI) / 360);
  const byWidth = (w * 1.08) / ((region.x1 - region.x0) * span * aspect);
  const byHeight = (h * 1.08) / ((region.y1 - region.y0) * span);
  return { distance: Math.max(byWidth, byHeight), px: (region.x0 + region.x1) / 2, py: (region.y0 + region.y1) / 2 };
}

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ease = (x: number) => x * x * (3 - 2 * x);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

/** A rectangle with round corners, centred, whose texture fills it edge to edge */
function roundedRect(w: number, h: number, r: number): Shape {
  const x = -w / 2;
  const y = -h / 2;
  const s = new Shape();
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

function screenGeometry(w: number, h: number, r: number): ShapeGeometry {
  const g = new ShapeGeometry(roundedRect(w, h, r), 8);
  const pos = g.attributes.position;
  const uv = g.attributes.uv;
  if (pos && uv) for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / w + 0.5, pos.getY(i) / h + 0.5);
  return g;
}

/** The brand's gradient across a shape, corner to corner, as colours of its vertices */
function paintGradient(g: ShapeGeometry, w: number, h: number, from: Color, to: Color): void {
  const pos = g.attributes.position;
  if (!pos) return;
  const colours: number[] = [];
  const c = new Color();
  for (let i = 0; i < pos.count; i++) {
    const t = clamp((pos.getX(i) / w + 0.5) * 0.6 + (0.5 - pos.getY(i) / h) * 0.4);
    c.copy(from).lerp(to, t);
    colours.push(c.r, c.g, c.b);
  }
  g.setAttribute('color', new Float32BufferAttribute(colours, 3));
}

/** A soft round light, for what glows behind a window and under the devices */
function haloTexture(): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const x = c.getContext('2d');
  if (x) {
    const g = x.createRadialGradient(128, 128, 0, 128, 128, 128);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.35)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g;
    x.fillRect(0, 0, 256, 256);
  }
  return new CanvasTexture(c);
}

/** The floor: a field of dots that fades with distance, so depth reads before anything moves */
function floorTexture(): CanvasTexture {
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const x = c.getContext('2d');
  if (x) {
    const step = size / 48;
    for (let i = 0; i < 48; i++)
      for (let j = 0; j < 48; j++) {
        const px = (i + 0.5) * step;
        const py = (j + 0.5) * step;
        const d = Math.hypot(px - size / 2, py - size / 2) / (size / 2);
        const a = clamp(1 - d) ** 1.6;
        if (a < 0.02) continue;
        x.fillStyle = `rgba(255,255,255,${a})`;
        x.beginPath();
        x.arc(px, py, 1.1, 0, Math.PI * 2);
        x.fill();
      }
  }
  const t = new CanvasTexture(c);
  t.anisotropy = 8;
  return t;
}

function labelTexture(text: string, palette: FleetPalette, tone: FleetTone): CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 80;
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  const draw = () => {
    const x = c.getContext('2d');
    if (!x) return;
    x.clearRect(0, 0, c.width, c.height);
    x.font = `600 46px ${palette.sans}`;
    // on a light page the muted grey sits too close to the slab under it: the label takes the text colour
    x.fillStyle = tone === 'light' ? palette.text : palette.muted;
    x.textBaseline = 'middle';
    x.fillText(text, 4, 42);
    t.needsUpdate = true;
  };
  draw();
  // the page's font may arrive after the scene: the label is written again with it
  void document.fonts?.ready.then(draw);
  return t;
}

interface WindowSpec {
  picture: ClipId;
  device: number;
  /** where it stands on its device, and how it is turned */
  x: number;
  z: number;
  turn: number;
  tall?: boolean;
  /** when it rises, when its agent starts and when it ends, in scroll progress */
  appear: number;
  from: number;
  to: number;
  /** what its edge says while it works: an agent at work, or a person being asked */
  tone: 'live' | 'warn';
}

/*
 * The task on the first device, idle until the reader starts to scroll (its screen at rest is an
 * idle chat, so it is not edged as working); then an orchestration that places agents on two more, one of them a
 * teammate's, at work on the shared board and its channel; then the phone, asked for permission
 */
const WINDOWS: readonly WindowSpec[] = [
  { picture: 'chats', device: 0, x: -0.86, z: 0.34, turn: 0.2, appear: -1, from: 0.03, to: 0.26, tone: 'live' },
  { picture: 'orchestrations', device: 0, x: 0.96, z: -0.34, turn: -0.08, appear: 0.09, from: 0.15, to: 0.76, tone: 'live' },
  { picture: 'devices', device: 1, x: -0.98, z: 0.24, turn: 0.12, appear: 0.16, from: 0.27, to: 0.5, tone: 'live' },
  { picture: 'schedules', device: 1, x: 0.98, z: -0.3, turn: -0.12, appear: 0.19, from: 0.31, to: 0.57, tone: 'live' },
  { picture: 'projects-board', device: 2, x: -0.96, z: -0.34, turn: 0.08, appear: 0.2, from: 0.3, to: 0.54, tone: 'live' },
  { picture: 'people', device: 2, x: 0.86, z: 0.34, turn: -0.2, appear: 0.23, from: 0.36, to: 0.62, tone: 'live' },
  { picture: 'phone', device: 3, x: 0, z: 0, turn: -0.1, tall: true, appear: 0.6, from: 0.66, to: 0.8, tone: 'warn' },
];
const RESULT_PICTURE: ClipId = 'changes';
/** How much larger the window of the reviewed change grows at the end, on a wide window */
const RESULT_WIDE = 1.75;
/**
 * Whether a window may play its recording as a texture. Off: a video drawn into WebGL comes out as a
 * green block on some GPUs and drivers (seen on the owner's Chrome on Linux), and a still poster is
 * sharper at this size anyway. The recordings play in the tour and on the features page, as video.
 */
const PLAY_IN_SCENE = false;
/** The turn each layer of the scene is drawn in, from the floor up */
const ORDER = { pool: 0, floor: 1, under: 2, deviceEdge: 3, slab: 4, label: 5, contact: 6, glow: 7, body: 8, edge: 9, screen: 10, link: 11 } as const;

interface DeviceSpec {
  w: number;
  d: number;
  appear: number;
  wide: readonly [number, number];
  narrow: readonly [number, number];
}

/* x and z of each device, on a wide window and on a tall one */
const DEVICES: readonly DeviceSpec[] = [
  { w: 4.2, d: 2.2, appear: -1, wide: [-3.45, 1.3], narrow: [0, 3.5] },
  { w: 4.2, d: 2.2, appear: 0.1, wide: [0, -3.1], narrow: [0, 0] },
  { w: 4.2, d: 2.2, appear: 0.13, wide: [3.45, 1.3], narrow: [0, -3.5] },
  { w: 1.25, d: 1.0, appear: 0.57, wide: [0, 3.9], narrow: [1.3, 5.6] },
];
const LINKS: readonly (readonly [number, number])[] = [
  [0, 1],
  [0, 2],
  [0, 3],
];

const WIN_W = 1.95;
const WIN_H = WIN_W * (800 / 1280);
const PHONE_W = 0.62;
const PHONE_H = PHONE_W * (844 / 390);

/** A window's recording, made the first time the camera comes close to it */
interface Playing {
  video: HTMLVideoElement;
  texture: VideoTexture;
  /** whether it has a frame to draw yet: until then the window keeps its poster */
  ready: boolean;
  wanted: boolean;
}

/** WebM where the browser plays it, the MP4 otherwise */
function videoFor(clip: Clip): HTMLVideoElement {
  const video = document.createElement('video');
  video.muted = true;
  video.defaultMuted = true;
  video.loop = true;
  video.playsInline = true;
  video.preload = 'auto';
  video.src = video.canPlayType('video/webm; codecs="vp9"') ? clip.webm : clip.mp4;
  return video;
}

export function createFleet(palette: FleetPalette, labels: readonly string[], anisotropy: number, clips: (id: ClipId) => Clip | undefined, tone: FleetTone): Fleet {
  const root = new Group();
  const loader = new TextureLoader();
  const textures = new Map<string, Texture>();
  // The recording's poster in the page's language: the first frame of what the window plays
  const picture = (id: ClipId): Texture => {
    let t = textures.get(id);
    if (!t) {
      const poster = clips(id)?.poster;
      t = poster ? loader.load(poster) : new Texture();
      t.colorSpace = SRGBColorSpace;
      t.anisotropy = anisotropy;
      t.minFilter = LinearMipmapLinearFilter;
      textures.set(id, t);
    }
    return t;
  };
  const playing = new Map<ClipId, Playing>();
  const start = (id: ClipId): Playing | undefined => {
    const known = playing.get(id);
    if (known) return known;
    const clip = clips(id);
    if (!clip) return undefined;
    const video = videoFor(clip);
    const texture = new VideoTexture(video);
    texture.colorSpace = SRGBColorSpace;
    const made: Playing = { video, texture, ready: false, wanted: false };
    video.addEventListener('playing', () => (made.ready = true), { once: true });
    playing.set(id, made);
    return made;
  };
  const want = (p: Playing, on: boolean) => {
    if (p.wanted === on) return;
    p.wanted = on;
    if (on) {
      void p.video.play().catch(() => {
        p.wanted = false;
      });
    } else p.video.pause();
  };

  const LIVE = new Color(palette.live);
  const OK = new Color(palette.ok);
  const WARN = new Color(palette.warn);
  // a window's edge at rest: a quiet line that still separates it from the night behind it
  const EDGE = new Color(palette.muted).lerp(new Color(palette.sunken), 0.6);
  const ACCENT = new Color(palette.accent);
  const ACCENT2 = new Color(palette.accent2);
  const halo = haloTexture();

  root.add(new HemisphereLight(new Color(palette.muted), new Color(palette.sunken), 2.3));
  const sun = new DirectionalLight(0xffffff, 1.6);
  sun.position.set(-4, 9, 6);
  root.add(sun);

  const FLOOR_OPACITY = 0.13;
  const poolOpacity = tone === 'light' ? 0.12 : 0.55;
  const floor = new Mesh(
    new PlaneGeometry(46, 46),
    new MeshBasicMaterial({ map: floorTexture(), color: new Color(palette.accent), transparent: true, opacity: FLOOR_OPACITY, depthWrite: false }),
  );
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.06;
  floor.renderOrder = ORDER.floor;
  root.add(floor);
  // the night is darker under the devices, so they stand out of it instead of melting into it; on a
  // light page it is a shade, not a night, or the page would look stained
  const pool = new Mesh(
    new PlaneGeometry(34, 26),
    new MeshBasicMaterial({ map: halo, color: 0x000000, transparent: true, opacity: poolOpacity, depthWrite: false }),
  );
  pool.rotation.x = -Math.PI / 2;
  pool.position.y = -0.065;
  pool.renderOrder = ORDER.pool;
  root.add(pool);

  // ── Devices: a slab each, with its name on it ──
  const slabMaterial = new MeshStandardMaterial({ color: new Color(palette.hover), roughness: 0.55, metalness: 0.1, transparent: true });
  const rimMaterial = new MeshBasicMaterial({ color: new Color(palette.muted).lerp(new Color(palette.sunken), 0.35), transparent: true });
  const devices = DEVICES.map((spec, i) => {
    const group = new Group();
    const slab = new Mesh(new ExtrudeGeometry(roundedRect(spec.w, spec.d, 0.14), { depth: 0.07, bevelEnabled: false, curveSegments: 10 }), slabMaterial.clone());
    slab.rotation.x = -Math.PI / 2;
    slab.position.y = -0.07;
    const rim = new Mesh(new ShapeGeometry(roundedRect(spec.w + 0.035, spec.d + 0.035, 0.155), 10), rimMaterial.clone());
    rim.rotation.x = -Math.PI / 2;
    rim.position.y = -0.071;
    const under = new Mesh(
      new PlaneGeometry(spec.w * 1.9, spec.d * 2.4),
      new MeshBasicMaterial({ map: halo, color: new Color(palette.accent), transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false }),
    );
    under.rotation.x = -Math.PI / 2;
    under.position.y = -0.05;
    const labelWidth = Math.min(1.7, spec.w * 0.8);
    const label = new Mesh(
      new PlaneGeometry(labelWidth, labelWidth * (80 / 512)),
      new MeshBasicMaterial({ map: labelTexture(labels[i] ?? '', palette, tone), transparent: true, depthWrite: false, toneMapped: false }),
    );
    label.rotation.x = -Math.PI / 2;
    label.position.set(-spec.w / 2 + labelWidth / 2 + 0.16, 0.004, spec.d / 2 - 0.2);
    under.renderOrder = ORDER.under;
    rim.renderOrder = ORDER.deviceEdge;
    slab.renderOrder = ORDER.slab;
    label.renderOrder = ORDER.label;
    group.add(under, rim, slab, label);
    root.add(group);
    return { spec, group, slab, rim, under, label, home: new Vector3() };
  });

  // ── Windows ──
  function makeWindow(name: ClipId, tall: boolean) {
    const w = tall ? PHONE_W : WIN_W;
    const h = tall ? PHONE_H : WIN_H;
    const r = tall ? 0.07 : 0.045;
    const group = new Group();
    const body = new Mesh(
      new ExtrudeGeometry(roundedRect(w + 0.016, h + 0.016, r + 0.007), { depth: 0.05, bevelEnabled: false, curveSegments: 8 }),
      new MeshBasicMaterial({ color: EDGE.clone(), transparent: true, toneMapped: false }),
    );
    body.position.z = -0.052;
    const screen = new Mesh(screenGeometry(w, h, r), new MeshBasicMaterial({ map: picture(name), transparent: true, toneMapped: false }));
    // the edge of a window at work: the brand's gradient, as the app's own energy border
    const rimGeometry = new ShapeGeometry(roundedRect(w + 0.05, h + 0.05, r + 0.022), 8);
    paintGradient(rimGeometry, w, h, ACCENT, ACCENT2);
    const rim = new Mesh(rimGeometry, new MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, toneMapped: false }));
    rim.position.z = -0.004;
    const glow = new Mesh(
      new PlaneGeometry(w * 2.1, h * 2.3),
      new MeshBasicMaterial({ map: halo, color: LIVE.clone(), transparent: true, opacity: 0, blending: AdditiveBlending, depthWrite: false }),
    );
    glow.position.z = -0.12;
    // where it touches its device: a soft dark patch instead of a shadow map
    const contact = new Mesh(new PlaneGeometry(w * 1.25, 0.5), new MeshBasicMaterial({ map: halo, color: 0x000000, transparent: true, opacity: 0.5, depthWrite: false }));
    contact.rotation.x = -Math.PI / 2;
    // a hair above the device: lying exactly on its top face, the two fought for each pixel and the
    // shadow blinked on some GPUs
    contact.position.set(0, -h / 2 - 0.1 + 0.008, 0.02);
    (contact.material as MeshBasicMaterial).polygonOffset = true;
    (contact.material as MeshBasicMaterial).polygonOffsetFactor = -2;
    (contact.material as MeshBasicMaterial).polygonOffsetUnits = -2;
    // Everything here blends, and three orders what blends by its distance to the camera: two layers a
    // hair apart (a window's shadow and the device under it) would swap places as the camera leans,
    // and the shadow would blink. Each layer has its turn instead
    contact.renderOrder = ORDER.contact;
    glow.renderOrder = ORDER.glow;
    body.renderOrder = ORDER.body;
    rim.renderOrder = ORDER.edge;
    screen.renderOrder = ORDER.screen;
    group.add(glow, contact, body, rim, screen);
    root.add(group);
    return { group, body, screen, rim, glow, contact, h, w, picture: name };
  }

  const windows = WINDOWS.map((spec) => ({ spec, ...makeWindow(spec.picture, spec.tall === true), home: new Vector3() }));
  const result = makeWindow(RESULT_PICTURE, false);
  result.contact.visible = false;
  const resultAt = new Vector3();

  // ── Links between devices, and what travels along them ──
  const linkMaterial = new MeshBasicMaterial({ color: EDGE.clone(), transparent: true, opacity: 0.9 });
  const dotGeometry = new SphereGeometry(0.045, 12, 10);
  const links = LINKS.map(([a, b]) => {
    const group = new Group();
    const dots = [0, 1, 2].map(() => {
      // On a light floor a see-through mark mixes with the page into slate: there it is drawn opaque
      const dot = new Mesh(dotGeometry, new MeshBasicMaterial({ color: LIVE.clone(), transparent: tone !== 'light', toneMapped: false }));
      dot.renderOrder = ORDER.link;
      group.add(dot);
      return dot;
    });
    root.add(group);
    return { a, b, group, dots, curve: undefined as CatmullRomCurve3 | undefined, tube: undefined as Mesh | undefined };
  });

  let narrow: boolean | undefined;
  function layout(tall: boolean): void {
    if (narrow === tall) return;
    narrow = tall;
    for (const device of devices) {
      const [x, z] = tall ? device.spec.narrow : device.spec.wide;
      device.home.set(x, 0, z);
    }
    for (const win of windows) {
      const device = devices[win.spec.device];
      if (!device) continue;
      win.home.set(device.home.x + win.spec.x, win.h / 2 + 0.1, device.home.z + win.spec.z);
    }
    resultAt.set(0, tall ? 1.5 : 1.25, tall ? 1.4 : 1.3);
    for (const link of links) {
      const from = devices[link.a];
      const to = devices[link.b];
      if (!from || !to) continue;
      if (link.tube) {
        link.group.remove(link.tube);
        link.tube.geometry.dispose();
      }
      const a = from.home.clone().setY(0.02);
      const b = to.home.clone().setY(0.02);
      const mid = a.clone().lerp(b, 0.5).setY(0.02);
      // the link leaves along the floor and bows a little, so two of them never lie on one line
      const side = new Vector3(b.z - a.z, 0, a.x - b.x).normalize().multiplyScalar(0.5);
      link.curve = new CatmullRomCurve3([a, mid.add(side), b]);
      link.tube = new Mesh(new TubeGeometry(link.curve, 48, 0.012, 6, false), linkMaterial);
      link.tube.renderOrder = ORDER.link;
      link.group.add(link.tube);
    }
  }

  const tint = new Color();
  const at = new Vector3();
  const look = new Vector3();
  const eyeA = new Vector3();
  const eyeW = new Vector3();
  const eyeD = new Vector3();
  const lookA = new Vector3();
  const lookW = new Vector3();
  const lookD = new Vector3();
  const toWindow = new Vector3();
  const screens = [...windows, result];

  /** How much of the view's width a window fills from where the camera is, 0 when it is hidden */
  const share = (win: (typeof screens)[number], camera: PerspectiveCamera, aspect: number): number => {
    if (!win.group.visible) return 0;
    win.group.getWorldPosition(toWindow);
    const across = 2 * toWindow.distanceTo(camera.position) * Math.tan((camera.fov * Math.PI) / 360) * aspect;
    return (win.w * win.group.scale.x) / Math.max(0.001, across);
  };

  function pauseAll(): void {
    for (const p of playing.values()) want(p, false);
  }

  return {
    root,
    pause: pauseAll,
    update(progress, time, camera, width, height, still, pointer, play, free = DEFAULT_BAND) {
      // A still scene is the opening frame: one window, nothing behind the text (the hero lays it
      // out beside the copy, or under it on a phone)
      const tall = still ? width < NARROW : height > width * 1.05;
      layout(tall);
      const s = still ? 0 : clamp(progress);
      const out = ease(clamp((s - 0.05) / 0.2));
      const into = ease(clamp((s - 0.82) / 0.13));
      const pulse = 0.5 + 0.5 * Math.sin(time * 3.2);

      for (const device of devices) {
        const k = ease(clamp((s - device.spec.appear) / 0.08));
        const gone = 1 - into;
        device.group.visible = k * gone > 0.002;
        device.group.position.copy(device.home);
        device.group.position.y = -(1 - k) * 0.7;
        (device.slab.material as MeshStandardMaterial).opacity = k * gone;
        (device.rim.material as MeshBasicMaterial).opacity = k * gone;
        (device.label.material as MeshBasicMaterial).opacity = k * gone;
        (device.under.material as MeshBasicMaterial).opacity = 0.34 * k * gone;
      }

      for (const win of windows) {
        const { spec } = win;
        const k = ease(clamp((s - spec.appear) / 0.07));
        const working = clamp((s - spec.from) / 0.025) * (1 - clamp((s - spec.to) / 0.025));
        // a finished window says so on its edge for a moment, then goes quiet
        const done = clamp((s - spec.to) / 0.025) * (1 - clamp((s - spec.to - 0.05) / 0.08));
        const shown = k * (1 - clamp(into * 1.6));
        win.group.visible = shown > 0.002;
        // it folds into the window where the change is reviewed
        win.group.position.copy(win.home).lerp(resultAt, into);
        win.group.position.y += -(1 - k) * 0.45 + working * 0.02 * Math.sin(time * 1.6 + spec.x * 3);
        win.group.rotation.y = spec.turn * (1 - into);
        win.group.scale.setScalar(lerp(1, 0.6, into));
        tint.copy(EDGE).lerp(WARN, spec.tone === 'warn' ? working * 0.8 : 0).lerp(OK, done * 0.55);
        (win.body.material as MeshBasicMaterial).color.copy(tint);
        (win.body.material as MeshBasicMaterial).opacity = shown;
        const bright = lerp(0.88, 1, Math.max(working, done, still ? 1 : 0));
        (win.screen.material as MeshBasicMaterial).color.setScalar(bright);
        (win.screen.material as MeshBasicMaterial).opacity = shown;
        (win.rim.material as MeshBasicMaterial).opacity = spec.tone === 'warn' ? 0 : shown * working * (0.85 + 0.15 * pulse);
        const glow = win.glow.material as MeshBasicMaterial;
        glow.color.copy(spec.tone === 'warn' ? WARN : ACCENT);
        glow.opacity = shown * working * (0.14 + 0.06 * pulse);
        (win.contact.material as MeshBasicMaterial).opacity = 0.5 * shown;
      }

      result.group.visible = into > 0.002;
      result.group.position.copy(resultAt);
      result.group.scale.setScalar(lerp(0.6, tall ? 1.05 : RESULT_WIDE, into));
      (result.screen.material as MeshBasicMaterial).opacity = into;
      (result.body.material as MeshBasicMaterial).opacity = into;
      (result.body.material as MeshBasicMaterial).color.copy(EDGE).lerp(OK, into * 0.35);
      // the last shot is the change alone: the table it came from fades with the devices
      (floor.material as MeshBasicMaterial).opacity = FLOOR_OPACITY * (1 - into);
      (pool.material as MeshBasicMaterial).opacity = poolOpacity * (1 - into);
      (result.rim.material as MeshBasicMaterial).opacity = 0;
      const resultGlow = result.glow.material as MeshBasicMaterial;
      resultGlow.color.copy(OK);
      resultGlow.opacity = into * 0.08;

      for (const link of links) {
        const to = devices[link.b];
        if (!to || !link.curve) continue;
        const drawn = ease(clamp((s - to.spec.appear) / 0.1));
        link.group.visible = drawn * (1 - into) > 0.002;
        linkMaterial.opacity = 0.9 * (1 - into);
        link.tube?.geometry.setDrawRange(0, Math.floor(48 * 6 * 6 * drawn));
        // work goes out to a device while its agents run, and comes back when they are done
        const flowing = clamp((s - to.spec.appear - 0.08) / 0.04) * (1 - clamp((s - 0.78) / 0.04));
        const back = link.b === 3 || s > 0.6;
        link.dots.forEach((dot, i) => {
          const along = (time * 0.32 + i / 3 + link.b * 0.17) % 1;
          const material = dot.material as MeshBasicMaterial;
          const strength = flowing * Math.sin(Math.PI * along);
          material.color.copy(link.b === 3 ? WARN : LIVE);
          if (tone === 'light') {
            // opaque, in the token's own colour: it grows in and out instead of fading
            dot.scale.setScalar(strength);
            dot.visible = strength > 0.05;
          } else {
            material.opacity = strength;
            material.color.lerp(EDGE, 0.15);
            dot.visible = strength > 0.01;
          }
          link.curve?.getPoint(back && link.b !== 3 ? 1 - along : along, dot.position);
          dot.position.y += 0.03;
        });
      }

      // The camera: close on the task, back for every device, close again on the change
      const first = windows[0]?.home ?? at;
      const aspect = width / Math.max(1, height);
      const far = Math.max(1, 1.62 / aspect);
      let px: number;
      let py: number;
      if (still) {
        // On a wide window the copy and the story stand in a column at the left; on a phone the
        // scene has a box of its own under the copy
        // the device under the window reaches out past its left edge and towards the camera, so the
        // window is fitted with room for it: the slab stays clear of the column too
        // On a phone the box's bottom fades into the page (site.css): the window keeps above the fade
        const region = tall ? { x0: 0.06, x1: 0.94, y0: 0.04, y1: 0.8 } : { x0: copyEdge(width) + 0.04, x1: 0.97, y0: 0.12, y1: 0.88 };
        const fit = frameIn(region, WIN_W * (tall ? 1 : 1.3), WIN_H, aspect, camera.fov);
        look.copy(first);
        at.set(-0.9, 0.5, 4.5).normalize().multiplyScalar(fit.distance).add(first);
        px = fit.px;
        py = fit.py;
      } else if (tall) {
        // The opening window stands in the band the headline, its buttons and the story leave free,
        // never larger than it was drawn before the band was measured
        const opening = frameIn({ x0: 0.08, x1: 0.92, y0: free.top, y1: free.bottom }, WIN_W, WIN_H, aspect, camera.fov);
        lookA.copy(first);
        eyeA.copy(first).add(at.set(-0.4, 1.2, 8.6).normalize().multiplyScalar(Math.max(8.7, opening.distance)));
        // While the phone is asked for permission the view leans towards it, which stands nearest
        // the camera, so it is framed above the story at the bottom and not under it
        const asking = ease(clamp((s - 0.56) / 0.08)) * (1 - ease(clamp((s - 0.8) / 0.05)));
        const phone = devices[3]?.home;
        lookW.set(0, 0, 0.9);
        eyeW.set(0, 14.5, 14.5);
        if (phone) {
          at.set(phone.x * 0.3, 0, (phone.z - 0.9) * 0.42).multiplyScalar(asking);
          lookW.add(at);
          eyeW.add(at);
        }
        lookD.copy(resultAt);
        eyeD.copy(resultAt).add(at.set(0.3, 0.6, 8.4));
        px = 0.5;
        py = lerp(lerp(opening.py, 0.5 - 0.03 * asking, out), 0.66, into);
      } else {
        // At both ends the headline and the command are on screen at the left, and the story at the
        // top right: the window in view keeps to the space they leave
        const region = { x0: copyEdge(width), x1: 0.97, y0: 0.4, y1: 0.95 };
        const opening = frameIn(region, WIN_W, WIN_H, aspect, camera.fov);
        const closing = frameIn(region, WIN_W * RESULT_WIDE, WIN_H * RESULT_WIDE, aspect, camera.fov);
        lookA.copy(first);
        eyeA.set(-0.9, 0.5, 4.5).normalize().multiplyScalar(opening.distance).add(first);
        lookW.set(0, 0.4, 0);
        eyeW.set(0, 7.4 * far, 12.4 * far);
        lookD.copy(resultAt);
        eyeD.set(0.7, 0.35, 7.6).normalize().multiplyScalar(closing.distance).add(resultAt);
        px = lerp(lerp(opening.px, 0.5, out), closing.px, into);
        py = lerp(lerp(opening.py, 0.56, out), closing.py, into);
      }
      if (!still) {
        at.copy(eyeA).lerp(eyeW, out).lerp(eyeD, into);
        look.copy(lookA).lerp(lookW, out).lerp(lookD, into);
        // the scene leans a little after the pointer: depth you can feel with the mouse
        at.x += pointer.x * lerp(0.25, 0.9, out) * (1 - into * 0.6);
        at.y += -pointer.y * lerp(0.12, 0.45, out) * (1 - into * 0.6);
      }
      camera.position.copy(at);
      camera.lookAt(look);

      // where on the window the subject sits, as a share of it
      camera.setViewOffset(width, height, (0.5 - px) * width, (0.5 - py) * height, width, height);
      camera.updateProjectionMatrix();

      // The window the camera is close to plays its recording and every other one is paused: at most
      // one video decodes at a time, and none while the camera takes in the whole fleet
      let near: (typeof screens)[number] | undefined;
      if (PLAY_IN_SCENE && play && !still && !tall) {
        let best = NEAR;
        for (const win of screens) {
          const filled = share(win, camera, aspect);
          if (filled > best) {
            best = filled;
            near = win;
          }
        }
      }
      for (const win of screens) {
        const on = win === near;
        const p = on ? start(win.picture) : playing.get(win.picture);
        if (!p) continue;
        want(p, on);
        const material = win.screen.material as MeshBasicMaterial;
        const map = p.ready ? p.texture : picture(win.picture);
        if (material.map !== map) {
          material.map = map;
          material.needsUpdate = true;
        }
      }
    },
    dispose() {
      for (const p of playing.values()) {
        p.video.pause();
        p.video.removeAttribute('src');
        p.video.load();
        p.texture.dispose();
      }
      playing.clear();
      root.traverse((child: Object3D) => {
        if (!(child instanceof Mesh)) return;
        child.geometry.dispose();
        const material = child.material as Material | Material[];
        for (const m of Array.isArray(material) ? material : [material]) {
          (m as MeshBasicMaterial).map?.dispose();
          m.dispose();
        }
      });
      for (const t of textures.values()) t.dispose();
      halo.dispose();
    },
  };
}
