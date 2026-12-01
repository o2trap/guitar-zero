/**
 * Highway3D — the Guitar Zero note highway (Three.js, no React).
 *
 * Look: one wide dark track receding to a vanishing point over a scrolling
 * neon grid floor. Chords are glowing rounded "cards" (label drawn on a
 * CanvasTexture) coloured by chord family, with a flat sustain trail behind
 * them whose length is proportional to the chord's duration. Glow is faked
 * with additive sprites/strips — no post-processing (iPad friendly).
 *
 * Strum markers (the scored targets, `LevelChart.strums`) are glowing chevrons
 * across the track; chord-change strums are wider double chevrons. They are
 * drawn with two pooled InstancedMeshes, so dense Pro charts (~6 strums/s)
 * cost two draw calls.
 *
 * Usage: `highway.setLevel(level)`, then per frame
 * `highway.update(clock.now(), beatPhase)`. On each judgement call
 * `markJudged(strumIndex, j)` (InputMatcher's `MatchResult.index`, an index
 * into `level.strums`) so hit markers pop / missed ones grey out, then `flash(j)`.
 *
 * If WebGL is unavailable the constructor does not throw: `available` is false
 * and every method is a no-op. Check `isWebGLAvailable()` up-front to show a
 * fallback UI.
 */
import {
  AdditiveBlending,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DoubleSide,
  Fog,
  Group,
  InstancedMesh,
  LineSegments,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  NormalBlending,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  PointsMaterial,
  Scene,
  ShaderMaterial,
  SRGBColorSpace,
  Texture,
  Vector3,
  WebGLRenderer,
  type Material,
  type Object3D,
} from 'three';
import type { ChordEvent, Judgement, LevelChart, StrumNote } from '../types';
import { chordFamilyColor, chordQuality, hexToRgb } from './chordColors';
import { HIGHWAY_PALETTES, paletteFor, type FloorStyle, type HighwayPalette, type HorizonStyle } from './highwayThemes';
import type { ChangeJudgement } from './scoring';
import {
  lowerBound,
  makeLayout,
  placeEvent,
  placeStrum,
  speed,
  visibleRange,
  type CardPlacement,
  type HighwayLayout,
  type StrumPlacement,
} from './highwayLayout';

export interface HighwayOptions {
  colorBlind: boolean;
  reducedMotion: boolean;
  /** Theme key from `HIGHWAY_THEMES` (see highwayThemes.ts). Unknown keys fall back to 'neon'. */
  theme: string;
  /** Seconds of song visible ahead of the hit line. Default 2.5. */
  lookahead?: number;
}

type Theme = HighwayPalette;

const FLOOR_MODE: Record<FloorStyle, number> = { grid: 0, lines: 1, dots: 2, waves: 3 };
const HORIZON_MODE: Record<HorizonStyle, number> = { rings: 0, sun: 1, aurora: 2, line: 3 };

/** Theme keys accepted by `HighwayOptions.theme`. */
export const HIGHWAY_THEMES: readonly string[] = Object.keys(HIGHWAY_PALETTES);

/** True if a WebGL2 context can be created (Three r170 requires WebGL2). */
export function isWebGLAvailable(): boolean {
  try {
    if (typeof document === 'undefined') return false;
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

// ---------- dimensions (world units) ----------
const TRACK_W = 6.4;
const CARD_W = 3.4;
const CARD_H = 1.5;
const CARD_TILT = 0.38; // radians leaning back from vertical
const TRAIL_W = 1.3;
const POP_MS = 160;
const MAX_PARTICLES = 320;
const SPEED_LINES = 90;
const PYLONS_PER_SIDE = 14;
const PYLON_SPACING = 6;
const CHEVRON_PERIOD = 4;
const GRID_CELL = 2.5;
const LABEL_FONT = 'Orbitron, sans-serif';
const MAX_MARKERS = 96; // per marker mesh; 2.5 s lookahead × 6 strums/s ≈ 15 visible
const MARKER_TILT = 0.55; // radians tilted up from flat, toward the camera
const MARKER_W = 3.8;
const MARKER_D = 0.75;
const CHANGE_W = TRACK_W * 0.94;
const CHANGE_D = 1.05;
const MISS_GREY = new Color(0.12, 0.12, 0.15);

interface CardLook {
  texture: CanvasTexture;
  cardMat: MeshBasicMaterial;
  missMat: MeshBasicMaterial;
  glowMat: MeshBasicMaterial;
  trailMat: MeshBasicMaterial;
  trailLitMat: MeshBasicMaterial;
  color: Color;
}

interface Slot {
  group: Group;
  card: Mesh;
  glow: Mesh;
  trail: Mesh;
  eventIdx: number;
  frame: number;
}

interface PlayEvent {
  time: number;
  duration: number;
  chord: string;
  /** Internal index of the strum at the card's start time, or -1. */
  strum: number;
}

interface PlayStrum {
  time: number;
  chord: string;
  isChange: boolean;
  orig: number;
}

const isChordPlayable = (chord: string | undefined) => !!chord && chord !== 'N';

type JudgedState = 0 | 1 | 2; // 0 none, 1 hit, 2 miss

const MULT_EDGE: Record<number, number> = { 1: 0.15, 2: 0.42, 4: 0.7, 8: 1 };

export class Highway3D {
  /** False when WebGL could not be initialised; all methods are then no-ops. */
  readonly available: boolean;

  private readonly canvas: HTMLCanvasElement;
  private opts: HighwayOptions;
  private theme: Theme;
  private layout: HighwayLayout;

  private renderer!: WebGLRenderer;
  private scene!: Scene;
  private camera!: PerspectiveCamera;
  private disposed = false;
  private contextLost = false;
  private resizeObserver: ResizeObserver | null = null;

  // shared resources
  private readonly geometries: BufferGeometry[] = [];
  private readonly materials: Material[] = [];
  private readonly textures: Texture[] = [];
  private readonly looks = new Map<string, CardLook>();
  private cardGeo!: PlaneGeometry;
  private glowGeo!: PlaneGeometry;
  private trailGeo!: PlaneGeometry;
  private glowTex!: CanvasTexture;
  private trailTex!: CanvasTexture;
  private dotTex!: CanvasTexture;
  private missTrailMat!: MeshBasicMaterial;

  // scene parts
  private trackMat!: ShaderMaterial;
  private floorMat!: ShaderMaterial;
  private horizonMat!: ShaderMaterial;
  private wallMat!: ShaderMaterial;
  private hitBarMat!: MeshBasicMaterial;
  private hitGlowMat!: MeshBasicMaterial;
  private pylons!: InstancedMesh;
  private pylonMat!: MeshBasicMaterial;
  private speedLines!: LineSegments;
  private speedMat!: ShaderMaterial;
  private particles!: Points;
  private particleGeo!: BufferGeometry;
  private markers!: InstancedMesh;
  private changeMarkers!: InstancedMesh;

  // chart
  private events: PlayEvent[] = [];
  private maxDuration = 0;
  private strums: PlayStrum[] = [];
  private judged: JudgedState[] = [];
  private hitAt: number[] = [];
  private changeMissed: boolean[] = [];
  private origToIdx = new Map<number, number>();
  private readonly splace: StrumPlacement = { visible: false, z: 0, approach: 0 };

  // card pool
  private readonly pool: Slot[] = [];
  private readonly slotByEvent = new Map<number, Slot>();
  private frame = 0;
  private readonly place: CardPlacement = {
    visible: false, cardVisible: false, headZ: 0, trailNearZ: 0, trailFarZ: 0, trailLength: 0, approach: 0,
  };

  // particles (CPU side)
  private readonly pPos = new Float32Array(MAX_PARTICLES * 3);
  private readonly pVel = new Float32Array(MAX_PARTICLES * 3);
  private readonly pCol = new Float32Array(MAX_PARTICLES * 3);
  private readonly pBase = new Float32Array(MAX_PARTICLES * 3);
  private readonly pLife = new Float32Array(MAX_PARTICLES);
  private readonly pMax = new Float32Array(MAX_PARTICLES);
  private pNext = 0;
  private pAlive = 0;

  // fx state
  private lastWall = 0;
  private flashLevel = 0;
  private readonly flashColor = new Color();
  private missPulse = 0;
  private edge = MULT_EDGE[1];
  private edgeTarget = MULT_EDGE[1];
  private comboGlow = 0;
  private overdriveOn = false;
  private od = 0;
  private shakeAmt = 0;
  private readonly lastHitColor = new Color();
  private lastHitColorAt = -1e9;

  // theme colours (linear) and scratch
  private cAccent = new Color();
  private cAccent2 = new Color();
  private cOver = new Color();
  private cOver2 = new Color();
  private cGrid = new Color();
  private readonly curAccent = new Color();
  private readonly curAccent2 = new Color();
  private readonly tmpColor = new Color();
  private readonly tmpMat = new Matrix4();
  private readonly camBase = new Vector3(0, 4.6, 6.4);
  private readonly camTarget = new Vector3(0, 0, -11);

  constructor(canvas: HTMLCanvasElement, opts: HighwayOptions) {
    this.canvas = canvas;
    this.opts = { ...opts };
    this.theme = paletteFor(opts.theme);
    this.layout = makeLayout({ lookahead: opts.lookahead });

    let ok = false;
    try {
      this.renderer = new WebGLRenderer({
        canvas,
        antialias: (globalThis.devicePixelRatio || 1) < 1.5,
        alpha: false,
        powerPreference: 'high-performance',
      });
      ok = true;
    } catch (err) {
      console.warn('[Highway3D] WebGL unavailable:', err);
    }
    this.available = ok;
    if (!ok) return;

    this.renderer.outputColorSpace = SRGBColorSpace;
    this.scene = new Scene();
    this.camera = new PerspectiveCamera(50, 1, 0.1, 300);
    this.applyThemeColors();
    this.buildShared();
    this.buildBackground();
    this.buildTrack();
    this.buildHitLine();
    this.buildMarkers();
    this.buildParticles();
    this.buildSpeedLines();

    canvas.addEventListener('webglcontextlost', this.onContextLost, false);
    canvas.addEventListener('webglcontextrestored', this.onContextRestored, false);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(canvas);
    }
    this.resize();
    this.lastWall = nowMs();

    // Re-draw card labels once the Orbitron webfont is ready.
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (fonts?.load) {
      fonts
        .load(`700 64px ${LABEL_FONT}`)
        .then(() => { if (!this.disposed) this.redrawLabels(); })
        .catch(() => undefined);
    }
  }

  // ======================= public API =======================

  /**
   * Show a level: chord cards (name, colour, sustain) from `level.chords`,
   * scored strum markers from `level.strums`. Clears all judgements.
   */
  setLevel(level: Pick<LevelChart, 'chords' | 'strums'>): void {
    this.setChart(level.chords, level.strums);
  }

  /**
   * Lower-level form of `setLevel`. Chords labelled 'N' get no card. If
   * `strums` is omitted, one chord-change strum is derived per chord.
   * Order of either array does not matter; indices given to `markJudged`
   * refer to the `strums` array as passed.
   */
  setChart(chords: readonly ChordEvent[], strums?: readonly StrumNote[]): void {
    if (!this.alive()) return;
    const src: readonly StrumNote[] =
      strums ?? chords.filter((c) => isChordPlayable(c.chord)).map((c) => ({ time: c.time, chord: c.chord, isChange: true }));
    this.strums = src
      .map((n, orig) => ({ time: n.time, chord: n.chord, isChange: !!n.isChange, orig }))
      .filter((n) => Number.isFinite(n.time))
      .sort((a, b) => a.time - b.time || a.orig - b.orig);
    this.judged = new Array<JudgedState>(this.strums.length).fill(0);
    this.hitAt = new Array<number>(this.strums.length).fill(-1e9);
    this.changeMissed = new Array<boolean>(this.strums.length).fill(false);
    this.origToIdx = new Map(this.strums.map((n, i) => [n.orig, i]));

    this.events = chords
      .filter((e) => isChordPlayable(e.chord) && Number.isFinite(e.time))
      .map((e) => ({ time: e.time, duration: Math.max(0, e.duration || 0), chord: e.chord, strum: -1 }))
      .sort((a, b) => a.time - b.time);
    // Link each card to the strum at its start (within 60 ms) so it can pop / grey with it.
    for (const e of this.events) {
      const k = lowerBound(this.strums, e.time - 0.06);
      if (k < this.strums.length && Math.abs(this.strums[k].time - e.time) <= 0.06) e.strum = k;
    }
    this.maxDuration = this.events.reduce((m, e) => Math.max(m, e.duration), 0);
    for (const sl of this.slotByEvent.values()) this.releaseSlot(sl);
    this.slotByEvent.clear();
    for (const e of this.events) this.lookFor(e.chord); // pre-build textures
    for (const n of this.strums) this.lookFor(n.chord);
  }

  /** Clear hit/miss marks (e.g. on restart / seek back). */
  resetJudgements(): void {
    if (!this.alive()) return;
    this.judged.fill(0);
    this.hitAt.fill(-1e9);
    this.changeMissed.fill(false);
  }

  /**
   * Mark a strum (index into `level.strums`, i.e. InputMatcher's
   * `MatchResult.index`) as hit or missed. Hit markers pop at the hit line
   * (and the chord card, if this strum starts it); missed ones turn grey.
   * Pass `change` (MatchResult.change): a 'missed' change (e.g. wrong chord on an
   * on-time strum) greys the chord card even though the marker pops.
   * Call before `flash()` to tint the particle burst with the chord colour.
   */
  markJudged(index: number, j: Judgement, change: ChangeJudgement | null = null): void {
    if (!this.alive()) return;
    const i = this.origToIdx.get(index);
    if (i === undefined) return;
    this.judged[i] = j === 'miss' ? 2 : 1;
    this.changeMissed[i] = change === 'missed';
    if (j !== 'miss') {
      this.hitAt[i] = nowMs();
      this.lastHitColor.copy(this.lookFor(this.strums[i].chord).color);
      this.lastHitColorAt = nowMs();
    }
  }

  /** Per-frame update + render. `beatPhase` is 0..1 within the current beat (0 = on the beat). */
  update(songTime: number, beatPhase: number): void {
    if (!this.alive()) return;
    const wall = nowMs();
    const dt = Math.min(0.1, Math.max(0, (wall - this.lastWall) / 1000));
    this.lastWall = wall;
    const rm = this.opts.reducedMotion;
    const phase = Number.isFinite(beatPhase) ? beatPhase - Math.floor(beatPhase) : 0;
    const pulse = rm ? 0.25 * Math.pow(1 - phase, 2) : Math.pow(1 - phase, 3);
    const t = Number.isFinite(songTime) ? songTime : 0;
    const sp = speed(this.layout);
    const scroll = t * sp;

    // --- fx easing ---
    this.flashLevel = Math.max(0, this.flashLevel - dt * 4);
    this.missPulse = Math.max(0, this.missPulse - dt * 3);
    this.edge += (this.edgeTarget - this.edge) * Math.min(1, dt * 4);
    const odTarget = this.overdriveOn ? 1 : 0;
    this.od += (odTarget - this.od) * Math.min(1, dt * (rm ? 10 : 3));
    this.shakeAmt *= Math.exp(-dt * 7);

    this.curAccent.copy(this.cAccent).lerp(this.cOver, this.od);
    this.curAccent2.copy(this.cAccent2).lerp(this.cOver2, this.od);

    // --- background ---
    const fu = this.floorMat.uniforms;
    fu.uScroll.value = scroll % GRID_CELL;
    fu.uPulse.value = pulse;
    fu.uBoost.value = this.od * (rm ? 0.6 : 0.6 + 0.8 * pulse);
    (fu.uColor.value as Color).copy(this.cGrid).lerp(this.cOver, this.od * 0.7);
    const hu = this.horizonMat.uniforms;
    hu.uPulse.value = pulse;
    hu.uPhase.value = phase;
    hu.uRings.value = rm ? 0 : 1;
    // Aurora curtains drift slowly; frozen with reduced motion.
    if (!rm) hu.uTime.value = wall / 1000;
    hu.uOverdrive.value = this.od;
    (hu.uColor.value as Color).copy(this.curAccent2);
    (hu.uColor2.value as Color).copy(this.curAccent);
    this.updatePylons(scroll, pulse, rm);

    // --- track ---
    const tu = this.trackMat.uniforms;
    tu.uScroll.value = scroll % CHEVRON_PERIOD;
    tu.uEdge.value = this.edge;
    tu.uPulse.value = pulse;
    tu.uMiss.value = this.missPulse;
    tu.uOverdrive.value = this.od;
    (tu.uAccent.value as Color).copy(this.curAccent);
    (tu.uAccent2.value as Color).copy(this.curAccent2);
    const wu = this.wallMat.uniforms;
    wu.uIntensity.value = 0.12 + this.edge * 0.6 + pulse * 0.1 + this.comboGlow * 0.08 + this.od * (0.45 + 0.5 * pulse);
    (wu.uColor.value as Color).copy(this.curAccent);

    // --- hit line ---
    this.hitBarMat.color.copy(this.curAccent).lerp(this.flashColor, this.flashLevel);
    this.hitGlowMat.color.copy(this.curAccent).lerp(this.flashColor, this.flashLevel);
    this.hitGlowMat.opacity = 0.18 + 0.1 * pulse + 0.8 * this.flashLevel + 0.22 * this.od;

    // --- speed lines ---
    const showLines = !rm && this.od > 0.02;
    this.speedLines.visible = showLines;
    if (showLines) {
      this.speedMat.uniforms.uTime.value = wall / 1000;
      this.speedMat.uniforms.uOpacity.value = this.od;
      (this.speedMat.uniforms.uColor.value as Color).copy(this.curAccent2).lerp(this.curAccent, 0.3);
    }

    // --- cards ---
    for (const look of this.looks.values()) look.glowMat.opacity = 0.45 + 0.35 * pulse;
    this.updateCards(t, wall);
    this.updateMarkers(t, wall);

    // --- particles ---
    this.updateParticles(dt);

    // --- camera ---
    this.camera.position.copy(this.camBase);
    if (!rm && this.shakeAmt > 0.001) {
      const a = this.shakeAmt * 0.22;
      this.camera.position.x += (Math.random() * 2 - 1) * a;
      this.camera.position.y += (Math.random() * 2 - 1) * a;
    }
    this.camera.lookAt(this.camTarget);

    if (!this.contextLost) this.renderer.render(this.scene, this.camera);
  }

  /** Hit-line flash. Perfect: bright flash + particle burst. Good: smaller. Miss: red-ish dim pulse. */
  flash(j: Judgement): void {
    if (!this.alive()) return;
    const rm = this.opts.reducedMotion;
    if (j === 'miss') {
      this.flashColor.set(this.theme.miss);
      this.flashLevel = Math.max(this.flashLevel, 0.55);
      this.missPulse = 1;
      return;
    }
    this.flashColor.set(j === 'perfect' ? this.theme.perfect : this.theme.good);
    this.flashLevel = j === 'perfect' ? 1 : 0.7;
    const tint = nowMs() - this.lastHitColorAt < 100 ? this.lastHitColor : this.curAccent;
    if (j === 'perfect') this.emit(rm ? 0 : 42, tint, 1);
    else this.emit(rm ? 0 : 12, tint, 0.6);
  }

  /** Track edge glow intensifies with the multiplier (1/2/4/8). */
  setCombo(combo: number, multiplier: number): void {
    if (!this.alive()) return;
    this.edgeTarget = MULT_EDGE[multiplier] ?? (multiplier >= 8 ? 1 : multiplier >= 4 ? 0.7 : multiplier >= 2 ? 0.42 : 0.15);
    this.comboGlow = Math.min(1, Math.max(0, combo) / 50);
  }

  /**
   * Overdrive / Zero Mode visuals: colour shift to the theme's overdrive colours, beat-pulsing
   * track edges and walls, brighter grid/horizon and speed lines. With reducedMotion the colour
   * shift is quick and the edges glow steadily (no pulse, no speed lines).
   */
  setOverdrive(on: boolean): void {
    if (!this.alive()) return;
    this.overdriveOn = on;
  }

  /** Camera shake, intensity 0..1. Ignored when reducedMotion is on. */
  shake(intensity: number): void {
    if (!this.alive() || this.opts.reducedMotion) return;
    this.shakeAmt = Math.max(this.shakeAmt, Math.min(1, Math.max(0, intensity)));
  }

  /** Update options at runtime (e.g. settings changed mid-session). */
  setOptions(partial: Partial<HighwayOptions>): void {
    if (!this.alive()) return;
    const prev = this.opts;
    this.opts = { ...prev, ...partial };
    if (partial.lookahead !== undefined) this.layout = makeLayout({ lookahead: partial.lookahead });
    if (partial.theme !== undefined && partial.theme !== prev.theme) {
      this.theme = paletteFor(this.opts.theme);
      this.applyThemeColors();
      this.scene.background = new Color(this.theme.bg);
      (this.scene.fog as Fog).color.set(this.theme.bg);
      (this.trackMat.uniforms.uBase.value as Color).set(this.theme.track);
      this.floorMat.uniforms.uMode.value = FLOOR_MODE[this.theme.floor] ?? 0;
      this.horizonMat.uniforms.uMode.value = HORIZON_MODE[this.theme.horizon] ?? 0;
    }
    if (partial.colorBlind !== undefined && partial.colorBlind !== prev.colorBlind) {
      // Rebuild looks; slots pick up the new materials on the next update.
      this.disposeLooks();
      for (const e of this.events) this.lookFor(e.chord);
    }
  }

  /** Seconds of song visible ahead of the hit line. */
  setLookahead(seconds: number): void {
    this.setOptions({ lookahead: seconds });
  }

  /** Match the canvas's CSS size (devicePixelRatio capped at 2). Called automatically via ResizeObserver. */
  resize(): void {
    if (!this.alive()) return;
    const w = Math.max(1, this.canvas.clientWidth || this.canvas.width || 1);
    const h = Math.max(1, this.canvas.clientHeight || this.canvas.height || 1);
    this.renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1));
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    this.camera.aspect = aspect;
    // Keep the whole track width (plus margin) visible at the hit line, even in portrait.
    const dist = this.camBase.distanceTo(new Vector3(0, 0, 0));
    const needHalfW = TRACK_W / 2 + 0.7;
    const vfovForWidth = 2 * Math.atan(needHalfW / (dist * aspect)) * (180 / Math.PI);
    this.camera.fov = Math.min(80, Math.max(50, vfovForWidth));
    this.camera.updateProjectionMatrix();
  }

  /** Free every GPU resource. The instance is unusable afterwards. */
  dispose(): void {
    if (!this.available || this.disposed) return;
    this.disposed = true;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.canvas.removeEventListener('webglcontextlost', this.onContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.disposeLooks();
    const geos = new Set<BufferGeometry>(this.geometries);
    const mats = new Set<Material>(this.materials);
    this.scene.traverse((o: Object3D) => {
      const m = o as Mesh;
      if (m.geometry) geos.add(m.geometry);
      if (m.material) (Array.isArray(m.material) ? m.material : [m.material]).forEach((x) => mats.add(x));
    });
    geos.forEach((g) => g.dispose());
    mats.forEach((m) => m.dispose());
    this.textures.forEach((t) => t.dispose());
    this.scene.clear();
    this.pool.length = 0;
    this.slotByEvent.clear();
    this.renderer.renderLists.dispose();
    this.renderer.dispose();
  }

  // ======================= internals =======================

  private alive(): boolean {
    return this.available && !this.disposed;
  }

  private readonly onContextLost = (e: Event) => {
    e.preventDefault();
    this.contextLost = true;
  };

  private readonly onContextRestored = () => {
    this.contextLost = false;
  };

  private applyThemeColors(): void {
    const th = this.theme;
    this.cAccent = new Color(th.accent);
    this.cAccent2 = new Color(th.accent2);
    this.cOver = new Color(th.overdrive);
    this.cOver2 = new Color(th.overdrive2);
    this.cGrid = new Color(th.grid);
    this.curAccent.copy(this.cAccent);
    this.curAccent2.copy(this.cAccent2);
    this.flashColor.copy(this.cAccent);
  }

  private track<T extends BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMatl<T extends Material>(m: T): T {
    this.materials.push(m);
    return m;
  }

  private trackTex<T extends Texture>(t: T): T {
    this.textures.push(t);
    return t;
  }

  private buildShared(): void {
    this.scene.background = new Color(this.theme.bg);
    this.scene.fog = new Fog(this.theme.bg, this.layout.trackLength * 0.55, this.layout.trackLength * 1.2);

    this.cardGeo = this.track(new PlaneGeometry(CARD_W, CARD_H));
    this.cardGeo.translate(0, CARD_H / 2, 0);
    this.glowGeo = this.track(new PlaneGeometry(CARD_W * 1.7, CARD_H * 2.3));
    this.glowGeo.translate(0, CARD_H / 2, -0.03);
    this.trailGeo = this.track(new PlaneGeometry(1, 1));
    this.trailGeo.rotateX(-Math.PI / 2);
    this.trailGeo.translate(0, 0, -0.5); // spans z ∈ [-1, 0]

    this.glowTex = this.trackTex(makeGlowTexture());
    this.trailTex = this.trackTex(makeTrailTexture());
    this.dotTex = this.trackTex(makeDotTexture());

    this.missTrailMat = this.trackMatl(
      new MeshBasicMaterial({
        map: this.trailTex, color: 0x3a3a48, transparent: true, opacity: 0.35,
        blending: AdditiveBlending, depthWrite: false, toneMapped: false,
      }),
    );
  }

  private buildBackground(): void {
    const L = this.layout.trackLength;

    // Grid floor
    const floorGeo = this.track(new PlaneGeometry(260, 260));
    floorGeo.rotateX(-Math.PI / 2);
    this.floorMat = this.trackMatl(
      new ShaderMaterial({
        uniforms: {
          uScroll: { value: 0 },
          uPulse: { value: 0 },
          uColor: { value: this.cGrid.clone() },
          uCell: { value: GRID_CELL },
          uFar: { value: L * 1.5 },
          uMode: { value: FLOOR_MODE[this.theme.floor] ?? 0 },
          uBoost: { value: 0 },
        },
        vertexShader: VS_WORLD,
        fragmentShader: FS_FLOOR,
        transparent: true,
        depthWrite: false,
      }),
    );
    const floor = new Mesh(floorGeo, this.floorMat);
    floor.position.set(0, -0.35, -100);
    floor.renderOrder = 0;
    this.scene.add(floor);

    // Horizon glow + beat rings
    const horizonGeo = this.track(new PlaneGeometry(400, 120));
    this.horizonMat = this.trackMatl(
      new ShaderMaterial({
        uniforms: {
          uPulse: { value: 0 },
          uPhase: { value: 0 },
          uRings: { value: 1 },
          uColor: { value: this.cAccent2.clone() },
          uColor2: { value: this.cAccent.clone() },
          uMode: { value: HORIZON_MODE[this.theme.horizon] ?? 0 },
          uTime: { value: 0 },
          uOverdrive: { value: 0 },
        },
        vertexShader: VS_UV,
        fragmentShader: FS_HORIZON,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        fog: false,
      }),
    );
    const horizon = new Mesh(horizonGeo, this.horizonMat);
    horizon.position.set(0, 0, -L - 25);
    horizon.renderOrder = 1;
    this.scene.add(horizon);

    // Side pylons (instanced glow bars scrolling past)
    const pylonGeo = this.track(new BoxGeometry(0.14, 1, 0.14));
    pylonGeo.translate(0, 0.5, 0);
    this.pylonMat = this.trackMatl(
      new MeshBasicMaterial({
        color: this.cAccent2.clone(), transparent: true, opacity: 0.55,
        blending: AdditiveBlending, depthWrite: false, toneMapped: false,
      }),
    );
    this.pylons = new InstancedMesh(pylonGeo, this.pylonMat, PYLONS_PER_SIDE * 2);
    this.pylons.frustumCulled = false;
    this.pylons.renderOrder = 1;
    this.scene.add(this.pylons);
  }

  private buildTrack(): void {
    const L = this.layout.trackLength;
    const trackGeo = this.track(new PlaneGeometry(TRACK_W, L + 4));
    trackGeo.rotateX(-Math.PI / 2);
    trackGeo.translate(0, 0, -(L + 4) / 2 + 4); // z ∈ [-L, 4]
    this.trackMat = this.trackMatl(
      new ShaderMaterial({
        uniforms: {
          uScroll: { value: 0 },
          uEdge: { value: this.edge },
          uPulse: { value: 0 },
          uMiss: { value: 0 },
          uOverdrive: { value: 0 },
          uBase: { value: new Color(this.theme.track) },
          uAccent: { value: this.cAccent.clone() },
          uAccent2: { value: this.cAccent2.clone() },
          uWidth: { value: TRACK_W },
          uLength: { value: L },
          uPeriod: { value: CHEVRON_PERIOD },
        },
        vertexShader: VS_WORLD,
        fragmentShader: FS_TRACK,
        transparent: true,
        depthWrite: false,
      }),
    );
    const track = new Mesh(trackGeo, this.trackMat);
    track.renderOrder = 2;
    this.scene.add(track);

    // Glow walls along both edges (additive gradient strips)
    const wallGeo = this.track(new PlaneGeometry(L + 4, 0.9));
    wallGeo.rotateY(Math.PI / 2);
    wallGeo.translate(0, 0.45, -(L + 4) / 2 + 4);
    this.wallMat = this.trackMatl(
      new ShaderMaterial({
        uniforms: {
          uColor: { value: this.cAccent.clone() },
          uIntensity: { value: 0.4 },
          uLength: { value: L },
        },
        vertexShader: VS_WORLD_UV,
        fragmentShader: FS_WALL,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        side: DoubleSide,
      }),
    );
    for (const sx of [-1, 1]) {
      const wall = new Mesh(wallGeo, this.wallMat);
      wall.position.x = (sx * TRACK_W) / 2;
      wall.renderOrder = 3;
      this.scene.add(wall);
    }
  }

  private buildHitLine(): void {
    const barGeo = this.track(new BoxGeometry(TRACK_W + 0.2, 0.07, 0.12));
    this.hitBarMat = this.trackMatl(new MeshBasicMaterial({ color: this.cAccent.clone(), toneMapped: false, fog: false }));
    const bar = new Mesh(barGeo, this.hitBarMat);
    bar.position.set(0, 0.04, 0);
    bar.renderOrder = 5;
    this.scene.add(bar);

    const glowGeo = this.track(new PlaneGeometry(TRACK_W + 1.6, 1.6));
    glowGeo.rotateX(-Math.PI / 2);
    this.hitGlowMat = this.trackMatl(
      new MeshBasicMaterial({
        map: this.glowTex, color: this.cAccent.clone(), transparent: true, opacity: 0.35,
        blending: AdditiveBlending, depthWrite: false, toneMapped: false, fog: false,
      }),
    );
    const glow = new Mesh(glowGeo, this.hitGlowMat);
    glow.position.set(0, 0.02, 0);
    glow.renderOrder = 5;
    this.scene.add(glow);

    // Upright soft glow on the bar for a cheap "bloom".
    const upGeo = this.track(new PlaneGeometry(TRACK_W + 2.4, 0.9));
    const up = new Mesh(upGeo, this.hitGlowMat);
    up.position.set(0, 0.05, 0.05);
    up.renderOrder = 5;
    this.scene.add(up);
  }

  private buildParticles(): void {
    this.particleGeo = this.track(new BufferGeometry());
    this.particleGeo.setAttribute('position', new BufferAttribute(this.pPos, 3));
    this.particleGeo.setAttribute('color', new BufferAttribute(this.pCol, 3));
    const mat = this.trackMatl(
      new PointsMaterial({
        size: 0.32, map: this.dotTex, vertexColors: true, transparent: true,
        blending: AdditiveBlending, depthWrite: false, sizeAttenuation: true, toneMapped: false, fog: false,
      }),
    );
    for (let i = 0; i < MAX_PARTICLES; i++) this.pPos[i * 3 + 1] = -100;
    this.particles = new Points(this.particleGeo, mat);
    this.particles.frustumCulled = false;
    this.particles.renderOrder = 8;
    this.particles.visible = false;
    this.scene.add(this.particles);
  }

  private buildSpeedLines(): void {
    const n = SPEED_LINES;
    const pos = new Float32Array(n * 2 * 3);
    const seed = new Float32Array(n * 2);
    const end = new Float32Array(n * 2);
    let s = 1337;
    const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n; i++) {
      const side = rnd() < 0.5 ? -1 : 1;
      const x = side * (TRACK_W / 2 + 0.8 + rnd() * 9);
      const y = 0.2 + rnd() * 7;
      const sd = rnd();
      for (let k = 0; k < 2; k++) {
        const v = i * 2 + k;
        pos[v * 3] = x;
        pos[v * 3 + 1] = y;
        pos[v * 3 + 2] = 0;
        seed[v] = sd;
        end[v] = k;
      }
    }
    const geo = this.track(new BufferGeometry());
    geo.setAttribute('position', new BufferAttribute(pos, 3));
    geo.setAttribute('aSeed', new BufferAttribute(seed, 1));
    geo.setAttribute('aEnd', new BufferAttribute(end, 1));
    this.speedMat = this.trackMatl(
      new ShaderMaterial({
        uniforms: {
          uTime: { value: 0 },
          uLen: { value: this.layout.trackLength + 10 },
          uSpeed: { value: 70 },
          uOpacity: { value: 0 },
          uColor: { value: this.cOver.clone() },
        },
        vertexShader: VS_SPEED,
        fragmentShader: FS_SPEED,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
      }),
    );
    this.speedLines = new LineSegments(geo, this.speedMat);
    this.speedLines.frustumCulled = false;
    this.speedLines.renderOrder = 8;
    this.speedLines.visible = false;
    this.scene.add(this.speedLines);
  }

  // ---------- cards ----------

  private lookFor(chord: string): CardLook {
    let look = this.looks.get(chord);
    if (look) return look;
    const hex = chordFamilyColor(chord, this.opts.colorBlind);
    const minor = chordQuality(chord) === 'minor';
    const texture = new CanvasTexture(drawCardCanvas(chord, hex, minor));
    texture.colorSpace = SRGBColorSpace;
    texture.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    const color = new Color(hex);
    // Cards write depth (alpha-tested) so strum markers behind a nearer card are hidden.
    const cardMat = new MeshBasicMaterial({
      map: texture, transparent: true, depthWrite: true, alphaTest: 0.1, toneMapped: false, blending: NormalBlending,
    });
    const missMat = new MeshBasicMaterial({
      map: texture, color: 0x5a5a66, transparent: true, opacity: 0.55, depthWrite: false, toneMapped: false,
    });
    const glowMat = new MeshBasicMaterial({
      map: this.glowTex, color, transparent: true, opacity: 0.6,
      blending: AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    const trailMat = new MeshBasicMaterial({
      map: this.trailTex, color, transparent: true, opacity: 0.45,
      blending: AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    const trailLitMat = trailMat.clone();
    trailLitMat.opacity = 1;
    look = { texture, cardMat, missMat, glowMat, trailMat, trailLitMat, color };
    this.looks.set(chord, look);
    return look;
  }

  private redrawLabels(): void {
    for (const [chord, look] of this.looks) {
      const hex = chordFamilyColor(chord, this.opts.colorBlind);
      look.texture.image = drawCardCanvas(chord, hex, chordQuality(chord) === 'minor');
      look.texture.needsUpdate = true;
    }
  }

  private disposeLooks(): void {
    for (const look of this.looks.values()) {
      look.texture.dispose();
      look.cardMat.dispose();
      look.missMat.dispose();
      look.glowMat.dispose();
      look.trailMat.dispose();
      look.trailLitMat.dispose();
    }
    this.looks.clear();
  }

  private acquireSlot(): Slot {
    const free = this.pool.find((s) => s.eventIdx < 0);
    if (free) return free;
    const group = new Group();
    const glow = new Mesh(this.glowGeo, this.missTrailMat);
    glow.renderOrder = 6;
    const card = new Mesh(this.cardGeo, this.missTrailMat);
    card.renderOrder = 7;
    group.add(glow, card);
    group.rotation.x = -CARD_TILT;
    const trail = new Mesh(this.trailGeo, this.missTrailMat);
    trail.renderOrder = 4;
    trail.position.y = 0.015;
    trail.scale.x = TRAIL_W;
    const slot: Slot = { group, card, glow, trail, eventIdx: -1, frame: -1 };
    group.visible = false;
    trail.visible = false;
    this.scene.add(group, trail);
    this.pool.push(slot);
    return slot;
  }

  private releaseSlot(s: Slot): void {
    s.eventIdx = -1;
    s.group.visible = false;
    s.trail.visible = false;
  }

  private updateCards(songTime: number, wall: number): void {
    const frame = ++this.frame;
    const { start, end } = visibleRange(this.events, songTime, this.layout, this.maxDuration);
    for (let i = start; i < end; i++) {
      const ev = this.events[i];
      // A card follows the judgement of the strum that starts it; cards without
      // one are treated as consumed when they reach the hit line.
      const state: JudgedState = ev.strum < 0 ? 0 : this.changeMissed[ev.strum] ? 2 : this.judged[ev.strum];
      const p = placeEvent(ev, songTime, this.layout, state === 1 || ev.strum < 0, this.place);
      const popT = ev.strum >= 0 ? (wall - this.hitAt[ev.strum]) / POP_MS : -1;
      const popping = state === 1 && popT >= 0 && popT < 1;
      if (!p.visible && !popping) continue;

      let slot = this.slotByEvent.get(i);
      if (!slot) {
        slot = this.acquireSlot();
        slot.eventIdx = i;
        this.slotByEvent.set(i, slot);
      }
      slot.frame = frame;
      const look = this.lookFor(ev.chord);

      // Card
      if (popping) {
        const s = 1 + 0.45 * popT;
        slot.group.visible = true;
        slot.group.position.set(0, 0, Math.min(p.headZ, 0));
        slot.group.scale.set(s, s, s);
        slot.card.material = look.cardMat;
        slot.glow.material = look.glowMat;
        slot.glow.visible = true;
      } else if (p.cardVisible && state !== 1) {
        slot.group.visible = true;
        slot.group.position.set(0, 0, p.headZ);
        slot.group.scale.set(1, 1, 1);
        slot.card.material = state === 2 ? look.missMat : look.cardMat;
        slot.glow.material = look.glowMat;
        slot.glow.visible = state !== 2;
      } else {
        slot.group.visible = false;
      }

      // Sustain trail
      if (p.trailLength > 0.01) {
        slot.trail.visible = true;
        slot.trail.position.z = p.trailNearZ;
        slot.trail.scale.z = p.trailLength;
        slot.trail.material = state === 2 ? this.missTrailMat : p.headZ >= 0 ? look.trailLitMat : look.trailMat;
      } else {
        slot.trail.visible = false;
      }
    }
    for (const [idx, slot] of this.slotByEvent) {
      if (slot.frame !== frame) {
        this.releaseSlot(slot);
        this.slotByEvent.delete(idx);
      }
    }
  }

  // ---------- strum markers ----------

  private buildMarkers(): void {
    const geo = this.track(new PlaneGeometry(1, 1));
    geo.rotateX(-Math.PI / 2 + MARKER_TILT);
    geo.translate(0, 0.06 + Math.sin(MARKER_TILT) * 0.5, 0);
    const make = (tex: CanvasTexture) => {
      const mat = this.trackMatl(
        new MeshBasicMaterial({
          map: this.trackTex(tex), transparent: true, blending: AdditiveBlending,
          depthWrite: false, toneMapped: false,
        }),
      );
      const mesh = new InstancedMesh(geo, mat, MAX_MARKERS);
      mesh.frustumCulled = false;
      mesh.renderOrder = 8;
      for (let k = 0; k < MAX_MARKERS; k++) mesh.setColorAt(k, WHITE); // create instanceColor up-front
      mesh.count = 0;
      this.scene.add(mesh);
      return mesh;
    };
    this.markers = make(makeChevronTexture(false));
    this.changeMarkers = make(makeChevronTexture(true));
  }

  private updateMarkers(songTime: number, wall: number): void {
    const { start, end } = visibleRange(this.strums, songTime, this.layout, 0);
    let n = 0;
    let c = 0;
    for (let i = start; i < end; i++) {
      const st = this.strums[i];
      const state = this.judged[i];
      const popT = (wall - this.hitAt[i]) / POP_MS;
      const popping = state === 1 && popT >= 0 && popT < 1;
      if (state === 1 && !popping) continue; // hit markers vanish once their pop ends
      const p = placeStrum(st.time, songTime, this.layout, state === 1, this.splace);
      if (!p.visible && !popping) continue;
      const mesh = st.isChange ? this.changeMarkers : this.markers;
      const k = st.isChange ? c : n;
      if (k >= MAX_MARKERS) continue;
      let w = st.isChange ? CHANGE_W : MARKER_W;
      let d = st.isChange ? CHANGE_D : MARKER_D;
      const col = this.tmpColor.copy(this.lookFor(st.chord).color).lerp(WHITE, st.isChange ? 0.4 : 0.2);
      let z = p.z;
      if (popping) {
        w *= 1 + 0.5 * popT;
        d *= 1 + 0.8 * popT;
        z = Math.min(z, 0);
        col.lerp(WHITE, 0.6).multiplyScalar(1 - popT);
      } else if (state === 2) {
        col.copy(MISS_GREY);
      } else {
        // Brighten as it approaches so near markers read clearly.
        col.multiplyScalar(0.55 + 0.45 * p.approach);
      }
      this.tmpMat.makeScale(w, d, d);
      this.tmpMat.setPosition(0, 0, z);
      mesh.setMatrixAt(k, this.tmpMat);
      mesh.setColorAt(k, col);
      if (st.isChange) c++;
      else n++;
    }
    this.markers.count = n;
    this.changeMarkers.count = c;
    for (const m of [this.markers, this.changeMarkers]) {
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    }
  }

  // ---------- background helpers ----------

  private updatePylons(scroll: number, pulse: number, rm: boolean): void {
    const span = PYLONS_PER_SIDE * PYLON_SPACING;
    const off = scroll % PYLON_SPACING;
    this.pylonMat.color.copy(this.curAccent2);
    this.pylonMat.opacity = 0.18 + 0.22 * pulse;
    let k = 0;
    for (let side = -1; side <= 1; side += 2) {
      for (let i = 0; i < PYLONS_PER_SIDE; i++) {
        const z = -span + i * PYLON_SPACING + off + 4;
        const variance = 0.5 + 0.5 * Math.sin(i * 1.7 + side * 0.9);
        const h = 0.8 + variance * 2.2 + (rm ? 0 : pulse * 1.4 * variance);
        this.tmpMat.makeScale(1, h, 1);
        this.tmpMat.setPosition(side * (TRACK_W / 2 + 1.6 + (i % 2) * 0.9), -0.35, z);
        this.pylons.setMatrixAt(k++, this.tmpMat);
      }
    }
    this.pylons.instanceMatrix.needsUpdate = true;
  }

  // ---------- particles ----------

  private emit(count: number, color: Color, power: number): void {
    for (let n = 0; n < count; n++) {
      const i = this.pNext;
      this.pNext = (this.pNext + 1) % MAX_PARTICLES;
      const o = i * 3;
      this.pPos[o] = (Math.random() - 0.5) * CARD_W;
      this.pPos[o + 1] = 0.3 + Math.random() * 0.6;
      this.pPos[o + 2] = (Math.random() - 0.5) * 0.4;
      const ang = Math.random() * Math.PI * 2;
      const sp = (2 + Math.random() * 5) * power;
      this.pVel[o] = Math.cos(ang) * sp * 0.9;
      this.pVel[o + 1] = 2 + Math.random() * 5 * power;
      this.pVel[o + 2] = Math.sin(ang) * sp * 0.5 + 1.5;
      // Mix chord colour with white for a hot core.
      this.tmpColor.copy(color).lerp(WHITE, Math.random() * 0.5);
      this.pBase[o] = this.tmpColor.r;
      this.pBase[o + 1] = this.tmpColor.g;
      this.pBase[o + 2] = this.tmpColor.b;
      const life = 0.45 + Math.random() * 0.45;
      this.pLife[i] = life;
      this.pMax[i] = life;
    }
    if (count > 0) {
      this.pAlive = MAX_PARTICLES;
      this.particles.visible = true;
    }
  }

  private updateParticles(dt: number): void {
    if (this.pAlive === 0) return;
    let alive = 0;
    const drag = Math.exp(-dt * 2.5);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const o = i * 3;
      if (this.pLife[i] <= 0) {
        this.pCol[o] = this.pCol[o + 1] = this.pCol[o + 2] = 0;
        continue;
      }
      alive++;
      this.pLife[i] -= dt;
      const k = Math.max(0, this.pLife[i] / this.pMax[i]);
      this.pVel[o] *= drag;
      this.pVel[o + 1] = this.pVel[o + 1] * drag - 9 * dt;
      this.pVel[o + 2] *= drag;
      this.pPos[o] += this.pVel[o] * dt;
      this.pPos[o + 1] += this.pVel[o + 1] * dt;
      this.pPos[o + 2] += this.pVel[o + 2] * dt;
      this.pCol[o] = this.pBase[o] * k;
      this.pCol[o + 1] = this.pBase[o + 1] * k;
      this.pCol[o + 2] = this.pBase[o + 2] * k;
    }
    this.pAlive = alive;
    this.particles.visible = alive > 0;
    this.particleGeo.attributes.position.needsUpdate = true;
    this.particleGeo.attributes.color.needsUpdate = true;
  }
}

const WHITE = new Color(1, 1, 1);

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

// ======================= canvas textures =======================

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** Card face: dark glass with a neon rim; minor chords get a dashed inner rim (non-colour cue). */
function drawCardCanvas(label: string, hex: string, minor: boolean): HTMLCanvasElement {
  const W = 512;
  const H = Math.round((W * CARD_H) / CARD_W);
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const pad = 22;
  const r = 44;

  // Body
  roundRectPath(ctx, pad, pad, W - pad * 2, H - pad * 2, r);
  const grad = ctx.createLinearGradient(0, pad, 0, H - pad);
  grad.addColorStop(0, hexA(hex, 0.38));
  grad.addColorStop(0.55, 'rgba(12,8,26,0.9)');
  grad.addColorStop(1, 'rgba(6,4,14,0.92)');
  ctx.fillStyle = grad;
  ctx.fill();

  // Neon rim (glow pass + crisp pass)
  ctx.save();
  ctx.shadowColor = hex;
  ctx.shadowBlur = 22;
  ctx.lineWidth = 9;
  ctx.strokeStyle = hex;
  ctx.stroke();
  ctx.restore();
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,0.85)';
  ctx.stroke();

  if (minor) {
    ctx.save();
    roundRectPath(ctx, pad + 16, pad + 16, W - (pad + 16) * 2, H - (pad + 16) * 2, r - 14);
    ctx.setLineDash([16, 12]);
    ctx.lineWidth = 3;
    ctx.strokeStyle = hexA(hex, 0.9);
    ctx.stroke();
    ctx.restore();
  }

  // Label
  const text = label;
  let size = 112;
  ctx.font = `700 ${size}px ${LABEL_FONT}`;
  const maxW = W - pad * 2 - 70;
  const mw = ctx.measureText(text).width;
  if (mw > maxW) {
    size = Math.floor((size * maxW) / mw);
    ctx.font = `700 ${size}px ${LABEL_FONT}`;
  }
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.save();
  ctx.shadowColor = hex;
  ctx.shadowBlur = 28;
  ctx.fillStyle = hex;
  ctx.fillText(text, W / 2, H / 2 + 4);
  ctx.restore();
  ctx.fillStyle = '#ffffff';
  ctx.fillText(text, W / 2, H / 2 + 4);
  return c;
}

function hexA(hex: string, a: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

/** Soft rounded-rect glow (white; tinted by material colour). */
function makeGlowTexture(): CanvasTexture {
  const c = makeCanvas(128, 128);
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
    g.addColorStop(0, 'rgba(255,255,255,0.9)');
    g.addColorStop(0.35, 'rgba(255,255,255,0.45)');
    g.addColorStop(0.7, 'rgba(255,255,255,0.1)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** Horizontal profile for sustain trails: bright core, soft edges. */
function makeTrailTexture(): CanvasTexture {
  const c = makeCanvas(64, 4);
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createLinearGradient(0, 0, 64, 0);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.3, 'rgba(255,255,255,0.35)');
    g.addColorStop(0.45, 'rgba(255,255,255,1)');
    g.addColorStop(0.55, 'rgba(255,255,255,1)');
    g.addColorStop(0.7, 'rgba(255,255,255,0.35)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 4);
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/**
 * Strum marker: a glowing chevron pointing at the player (texture bottom = near
 * side). Change markers get a second, fainter chevron behind the first.
 */
function makeChevronTexture(change: boolean): CanvasTexture {
  const W = 256;
  const H = 96;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const chevron = (y: number, lw: number, alpha: number) => {
      ctx.beginPath();
      ctx.moveTo(14, y - 26);
      ctx.lineTo(W / 2, y);
      ctx.lineTo(W - 14, y - 26);
      ctx.save();
      ctx.shadowColor = 'rgba(255,255,255,1)';
      ctx.shadowBlur = 14;
      ctx.strokeStyle = `rgba(255,255,255,${alpha * 0.55})`;
      ctx.lineWidth = lw * 2.2;
      ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = `rgba(255,255,255,${alpha})`;
      ctx.lineWidth = lw;
      ctx.stroke();
    };
    if (change) {
      chevron(H - 14, 9, 1);
      chevron(H - 44, 6, 0.6);
    } else {
      chevron(H - 22, 8, 1);
    }
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

function makeDotTexture(): CanvasTexture {
  const c = makeCanvas(32, 32);
  const ctx = c.getContext('2d');
  if (ctx) {
    const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.4, 'rgba(255,255,255,0.5)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
  }
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  return t;
}

// ======================= shaders =======================

const VS_WORLD = /* glsl */ `
varying vec3 vWorld;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const VS_UV = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const VS_WORLD_UV = /* glsl */ `
varying vec3 vWorld;
varying vec2 vUv;
void main() {
  vUv = uv;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const FS_FLOOR = /* glsl */ `
uniform float uScroll;
uniform float uPulse;
uniform vec3 uColor;
uniform float uCell;
uniform float uFar;
uniform float uMode;   // 0 grid, 1 scan lines, 2 dots, 3 waves
uniform float uBoost;  // Zero Mode brightness
varying vec3 vWorld;
float gridLine(float v) {
  float g = abs(fract(v - 0.5) - 0.5) / fwidth(v);
  return 1.0 - min(g, 1.0);
}
void main() {
  vec2 p = vec2(vWorld.x, vWorld.z - uScroll) / uCell;
  float line;
  if (uMode < 0.5) {
    line = max(gridLine(p.x), gridLine(p.y));
  } else if (uMode < 1.5) {
    line = max(gridLine(p.y), 0.45 * gridLine(p.x * 0.25));
  } else if (uMode < 2.5) {
    vec2 f = fract(p) - 0.5;
    float w = length(fwidth(p)) * 0.7;
    line = (1.0 - smoothstep(0.045, 0.045 + w, length(f))) * (1.0 - smoothstep(0.3, 0.9, w));
  } else {
    float y = p.y + 0.3 * sin(p.x * 0.8 + p.y * 0.35);
    line = max(gridLine(y), 0.25 * gridLine(p.x * 0.5));
  }
  float depth = -vWorld.z;
  float fade = (1.0 - smoothstep(uFar * 0.25, uFar, depth)) * (1.0 - smoothstep(25.0, 90.0, abs(vWorld.x)));
  float glow = (0.22 + 0.6 * uPulse) * (1.0 + uBoost);
  vec3 col = uColor * line * glow * fade;
  gl_FragColor = vec4(col, line * fade);
  #include <colorspace_fragment>
}`;

const FS_HORIZON = /* glsl */ `
uniform float uPulse;
uniform float uPhase;
uniform float uRings;
uniform vec3 uColor;
uniform vec3 uColor2;
uniform float uMode;      // 0 rings, 1 sun, 2 aurora, 3 vector line
uniform float uTime;
uniform float uOverdrive;
varying vec2 vUv;
void main() {
  // Plane is 400 x 120 centred on the horizon (vUv.y = 0.5 at y = 0).
  vec2 q = vec2((vUv.x - 0.5) * 400.0, (vUv.y - 0.5) * 120.0);
  float band = exp(-abs(q.y) * 0.35) * (0.16 + 0.12 * uPulse);
  float core = exp(-length(q * vec2(0.05, 0.3))) * (0.35 + 0.45 * uPulse);
  float below = step(q.y, 0.0);
  vec3 col = uColor * band + uColor2 * core;
  if (uMode < 0.5) {
    float r = length(q * vec2(1.0, 2.2));
    float ringR = uPhase * 120.0;
    float ring = uRings * exp(-abs(r - ringR) * 0.5) * (1.0 - uPhase) * 0.18;
    col += uColor2 * ring * (1.0 - below * 0.6);
  } else if (uMode < 1.5) {
    // Striped setting sun.
    vec2 c = q - vec2(0.0, 1.5);
    float r = length(c);
    float disc = 1.0 - smoothstep(11.0, 11.6, r);
    float yy = clamp((c.y + 11.0) / 22.0, 0.0, 1.0);
    float cut = 1.0 - (1.0 - step(0.62, yy)) * step(fract(yy * 10.0), 0.5 * (1.0 - yy / 0.62) + 0.12);
    vec3 sun = mix(uColor, uColor2, yy);
    // Kept dim: additive on top of the glow, and Zero Mode brightens everything below.
    col += sun * disc * cut * (0.3 + 0.1 * uPulse) * (1.0 - below) / (1.0 + 0.6 * uOverdrive);
    col += uColor * exp(-max(r - 11.0, 0.0) * 0.2) * 0.1;
  } else if (uMode < 2.5) {
    // Aurora curtains.
    float x = q.x * 0.03;
    float wave = sin(x * 3.0 + uTime * 0.25) * 0.5 + sin(x * 7.3 - uTime * 0.4) * 0.25;
    float h = q.y - (13.0 + wave * 7.0);
    float folds = 0.55 + 0.45 * sin(q.x * 0.3 + wave * 4.0 + uTime * 0.3);
    float curtain = exp(-max(h, 0.0) * 0.08) * smoothstep(-6.0, 0.0, h) * (1.0 - below) * folds;
    col += mix(uColor2, uColor, clamp(q.y / 30.0, 0.0, 1.0)) * curtain * (0.2 + 0.08 * uPulse);
  } else {
    // Vector: one sharp horizon line.
    col = uColor * band * 0.5 + uColor2 * exp(-abs(q.y) * 2.5) * (0.55 + 0.3 * uPulse);
  }
  col *= 1.0 + 0.6 * uOverdrive;
  col *= 1.0 - smoothstep(120.0, 200.0, abs(q.x));
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

const FS_TRACK = /* glsl */ `
uniform float uScroll;
uniform float uEdge;
uniform float uPulse;
uniform float uMiss;
uniform float uOverdrive;
uniform vec3 uBase;
uniform vec3 uAccent;
uniform vec3 uAccent2;
uniform float uWidth;
uniform float uLength;
uniform float uPeriod;
varying vec3 vWorld;
void main() {
  float x = abs(vWorld.x) / (uWidth * 0.5);           // 0 centre .. 1 edge
  float d = clamp(-vWorld.z / uLength, 0.0, 1.0);      // 0 hit line .. 1 far end
  vec3 col = uBase * (0.75 + 0.6 * (1.0 - d));
  // Soft centre lane glow (single wide lane, no fret lanes).
  col += uAccent2 * 0.10 * (1.0 - smoothstep(0.0, 0.6, x));
  // Scrolling chevrons pointing at the player.
  float p = (vWorld.z - uScroll + x * 1.4) / uPeriod;
  float f = fract(p);
  float chev = smoothstep(0.0, 0.04, f) * (1.0 - smoothstep(0.06, 0.16, f));
  col += uAccent2 * chev * (0.10 + 0.12 * uPulse + 0.2 * uOverdrive) * (1.0 - d);
  // Edge glow, stronger with the multiplier.
  float edge = smoothstep(0.80, 1.0, x);
  float rim = smoothstep(0.965, 0.99, x);
  col += uAccent * (edge * (0.12 + 0.8 * uEdge) + rim * (0.45 + 1.1 * uEdge));
  // Zero Mode: edges pulse with the beat, plus two energy lanes.
  float odPulse = uOverdrive * (0.55 + 0.9 * uPulse);
  col += uAccent2 * (edge * 0.6 + rim * 1.4) * odPulse;
  float lanes = 1.0 - smoothstep(0.0, 0.025, abs(x - 0.55));
  col += uAccent * lanes * uOverdrive * 0.3 * (1.0 - d);
  // Glow pool around the hit line.
  col += uAccent * 0.22 * exp(-abs(vWorld.z) * 1.1);
  // Miss: dim red pulse.
  col = mix(col, col * 0.45 + vec3(0.35, 0.02, 0.05) * 0.5, uMiss * 0.7);
  float alpha = 1.0 - smoothstep(0.78, 1.0, d);
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}`;

const FS_WALL = /* glsl */ `
uniform vec3 uColor;
uniform float uIntensity;
uniform float uLength;
varying vec3 vWorld;
varying vec2 vUv;
void main() {
  float up = 1.0 - vUv.y;
  float d = clamp(-vWorld.z / uLength, 0.0, 1.0);
  float a = pow(up, 2.5) * (1.0 - smoothstep(0.6, 1.0, d)) * uIntensity;
  gl_FragColor = vec4(uColor * a, 1.0);
  #include <colorspace_fragment>
}`;

const VS_SPEED = /* glsl */ `
attribute float aSeed;
attribute float aEnd;
uniform float uTime;
uniform float uLen;
uniform float uSpeed;
varying float vA;
void main() {
  float z = mod(aSeed * uLen + uTime * uSpeed * (0.7 + aSeed * 0.6), uLen) - uLen + 6.0;
  z += aEnd * (2.0 + aSeed * 3.0);
  vec3 p = vec3(position.x, position.y, z);
  vA = smoothstep(-uLen + 6.0, -uLen * 0.5, z) * (1.0 - aEnd * 0.85);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const FS_SPEED = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
varying float vA;
void main() {
  gl_FragColor = vec4(uColor * vA * uOpacity, 1.0);
  #include <colorspace_fragment>
}`;
