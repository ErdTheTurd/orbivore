import { ARROWS, CELL_PALETTE, FONT_STACK, PAPER, PHYSICS, TEAM, VIRUS } from '../config';
import { lerp } from '../math';
import { splitBotLabel } from '../sim/names';
import type { BeaconState, EjectileState, OwnerPowers } from '../sim/types';
import { MAGNET_RADIUS } from '../shop/catalog';
import type { World } from '../sim/world';
import { massToRadius } from '../sim/world';
import { ownerBeacons } from '../net/protocol';
import { Background } from './background';
import { Camera } from './camera';
import { JellySystem } from './jelly';
import { mixHex } from './color';
import { PelletSprites, pelletHueIndex, PELLET_VARIANTS } from './pellets';
import { handTable, traceHand } from './hand';
import { ParticlePool } from './particles';
import { SwallowSystem, type SwallowSpawn } from './swallow';

/** Public snapshot of a drawn off-screen arrow (for tests / HUD hooks). */
export interface OffscreenArrowInfo {
  ownerId: number;
  name: string;
  isBot: boolean;
  dangerous: boolean;
  /** Screen-space tip of the arrow. */
  sx: number;
  sy: number;
  /** Unit vector from view center toward the target. */
  dirX: number;
  dirY: number;
  alpha: number;
}

interface MergeGhost {
  sx: number;
  sy: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  fromR: number;
  toR: number;
  color: number;
  life: number;
  maxLife: number;
}

const FRAME_SAMPLES = 120;

/** Screen-space box in CSS pixels. */
interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const HUD_OBSTACLE_SELECTOR =
  '.hud .leaderboard, .hud .mass-chip, .hud .room-chip, .hud .fps-chip, .hud .mute-btn, .touch-btn, .joy-zone';
/** Edge-slide search: angular step (rad) and number of steps each side. */
const ARROW_SLIDE_STEP = 0.035;
const ARROW_SLIDE_STEPS = 36;

interface ArrowAnim {
  ownerId: number;
  sx: number;
  sy: number;
  alpha: number;
  ang: number;
  color: string;
  dangerous: boolean;
  isBot: boolean;
  name: string;
  size: number;
  targetSx: number;
  targetSy: number;
  targetAlpha: number;
  targetAng: number;
  dirX: number;
  dirY: number;
}

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly camera = new Camera();
  readonly particles = new ParticlePool();
  readonly jelly = new JellySystem();
  readonly swallow = new SwallowSystem();
  readonly background = new Background();
  readonly pellets = new PelletSprites();

  width = 0;
  height = 0;
  dpr = 1;
  fps = 60;
  /** Latest frame dt in seconds (rAF-derived). */
  frameDt = 1 / 60;
  /** Ring of recent frame times (ms) for consistency checks. */
  readonly frameMsRing: number[] = [];
  private frames = 0;
  private fpsAccum = 0;
  private alpha = 1;
  private reducedMotion = false;
  private mergeGhosts: MergeGhost[] = [];
  private arrows = new Map<number, ArrowAnim>();
  private arrowPulseT = 0;
  /** Last drawn arrow infos (for tests). */
  private lastArrows: OffscreenArrowInfo[] = [];
  private hudRects: Rect[] = [];
  private hudAge = Number.POSITIVE_INFINITY;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!ctx) throw new Error('Canvas2D unavailable');
    this.ctx = ctx;
  }

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
    this.particles.setReducedMotion(v);
    this.jelly.setReducedMotion(v);
    this.swallow.setReducedMotion(v);
    this.background.setReducedMotion(v);
    this.camera.setReducedMotion(v);
  }

  setTeamMode(v: boolean): void {
    this.background.setTeamMode(v);
  }

  spawnSwallow(s: SwallowSpawn): void {
    this.swallow.spawn(s);
    const dx = s.preyX - s.eaterX;
    const dy = s.preyY - s.eaterY;
    if (s.kind === 'pellet') {
      this.jelly.dimple(s.eaterId, dx, dy, 0.55);
    } else {
      const amount = s.kind === 'self' ? 1.05 : 0.85;
      this.jelly.gulp(s.eaterId, dx, dy, amount, s.kind === 'self' ? 0.22 : 0.18, false);
    }
    const color = CELL_PALETTE[s.color % CELL_PALETTE.length] ?? CELL_PALETTE[0];
    const crumbs = s.kind === 'pellet' ? (Math.random() < 0.45 ? 2 : 0) : s.kind === 'self' ? 8 : 6;
    if (crumbs) {
      this.particles.spawnCrumbs(s.preyX, s.preyY, color, crumbs, s.kind === 'pellet' ? 90 : 140);
    }
  }

  setAlpha(alpha: number): void {
    this.alpha = this.reducedMotion ? 1 : clamp01(alpha);
  }

  resize(cssW: number, cssH: number): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = cssW;
    this.height = cssH;
    this.canvas.width = Math.floor(cssW * this.dpr);
    this.canvas.height = Math.floor(cssH * this.dpr);
    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    // Prefer crisp strokes over blurry scale
    this.ctx.imageSmoothingEnabled = true;
  }

  spawnMergeGhost(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    fromMass: number,
    toMass: number,
    color: number,
  ): void {
    if (this.reducedMotion) return;
    this.mergeGhosts.push({
      sx: fromX,
      sy: fromY,
      x: fromX,
      y: fromY,
      tx: toX,
      ty: toY,
      fromR: massToRadius(fromMass),
      toR: massToRadius(Math.max(toMass * 0.35, fromMass * 0.2)),
      color,
      life: 0,
      maxLife: 0.28,
    });
  }

  /** Records the unclamped rAF interval so stalls show up in frame telemetry. */
  recordFrame(rawDt: number): void {
    this.frameDt = rawDt;
    this.frameMsRing.push(rawDt * 1000);
    if (this.frameMsRing.length > FRAME_SAMPLES) this.frameMsRing.shift();
  }

  update(world: World, dt: number): void {
    this.frames++;
    this.fpsAccum += dt;
    if (this.fpsAccum >= 0.5) {
      this.fps = this.frames / this.fpsAccum;
      this.frames = 0;
      this.fpsAccum = 0;
    }

    const a = this.alpha;
    const pcs = world.playerCells();
    if (pcs.length) {
      let mx = 0;
      let my = 0;
      let m = 0;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const c of pcs) {
        const x = lerp(c.prevX, c.x, a);
        const y = lerp(c.prevY, c.y, a);
        const dm = lerp(c.prevDisplayMass, c.displayMass, a);
        const r = massToRadius(dm);
        mx += x * c.mass;
        my += y * c.mass;
        m += c.mass;
        minX = Math.min(minX, x - r);
        maxX = Math.max(maxX, x + r);
        minY = Math.min(minY, y - r);
        maxY = Math.max(maxY, y + r);
      }
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      this.camera.followPieces(cx, cy, m, maxX - minX, maxY - minY, this.width, this.height);
    }

    this.camera.update(dt);
    this.background.update(dt);
    this.jelly.sync(world.cells);
    const zoom = this.camera.zoom;
    const halfW = this.width / zoom / 2;
    const halfH = this.height / zoom / 2;
    this.jelly.update(world.cells, dt, {
      left: this.camera.x - halfW - 80,
      right: this.camera.x + halfW + 80,
      top: this.camera.y - halfH - 80,
      bottom: this.camera.y + halfH + 80,
    });
    this.particles.update(dt);
    this.swallow.update(dt, (id) => {
      const c = world.cells.find((cell) => cell.id === id);
      if (!c) return null;
      const x = lerp(c.prevX, c.x, a);
      const y = lerp(c.prevY, c.y, a);
      const dm = lerp(c.prevDisplayMass, c.displayMass, a);
      return { x, y, r: massToRadius(dm) };
    });

    for (const g of this.mergeGhosts) {
      g.life += dt;
      const t = clamp01(g.life / g.maxLife);
      const ease = t * t * (3 - 2 * t);
      g.x = lerp(g.sx, g.tx, ease);
      g.y = lerp(g.sy, g.ty, ease);
    }
    this.mergeGhosts = this.mergeGhosts.filter((g) => g.life < g.maxLife);
  }

  /** Frame-time consistency: avg / p95 / max ms and a simple jitter score. */
  frameStats(): { avg: number; p95: number; max: number; jitter: number; samples: number } {
    const samples = this.frameMsRing.slice();
    if (!samples.length) return { avg: 0, p95: 0, max: 0, jitter: 0, samples: 0 };
    const sorted = samples.slice().sort((a, b) => a - b);
    const avg = samples.reduce((s, v) => s + v, 0) / samples.length;
    const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]!;
    const max = sorted[sorted.length - 1]!;
    let varSum = 0;
    for (const v of samples) varSum += (v - avg) * (v - avg);
    const jitter = Math.sqrt(varSum / samples.length);
    return { avg, p95, max, jitter, samples: samples.length };
  }

  draw(world: World): void {
    const ctx = this.ctx;
    const a = this.alpha;
    // Background clears the full device-pixel canvas, then leaves world+DPR transform set.
    this.background.draw(
      ctx,
      this.camera.x,
      this.camera.y,
      this.width,
      this.height,
      this.camera.zoom,
      this.dpr,
      world.width,
      world.height,
    );

    const zoom = this.camera.zoom;
    const halfW = this.width / zoom / 2;
    const halfH = this.height / zoom / 2;
    const left = this.camera.x - halfW - 40;
    const right = this.camera.x + halfW + 40;
    const top = this.camera.y - halfH - 40;
    const bottom = this.camera.y + halfH + 40;

    // Soft hotspot washes (paper ochre) so clusters read as destinations.
    for (const h of world.hotspots) {
      if (h.x + h.radius < left || h.x - h.radius > right || h.y + h.radius < top || h.y - h.radius > bottom) {
        continue;
      }
      ctx.save();
      ctx.globalAlpha = this.reducedMotion ? 0.07 : 0.1;
      ctx.fillStyle = PAPER.ochre;
      ctx.beginPath();
      ctx.arc(h.x, h.y, h.radius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    for (const f of world.food) {
      if (f.x < left || f.x > right || f.y < top || f.y > bottom) continue;
      const fr = Math.max(6.5, massToRadius(f.mass) * 1.35);
      this.pellets.draw(ctx, pelletHueIndex(f.hue), f.id % PELLET_VARIANTS, f.x, f.y, fr);
    }

    for (const e of world.ejectiles) {
      const ex = lerp(e.prevX, e.x, a);
      const ey = lerp(e.prevY, e.y, a);
      if (ex < left || ex > right || ey < top || ey > bottom) continue;
      this.drawEjectile(ctx, e, ex, ey);
    }

    this.drawViruses(world, left, right, top, bottom);

    // Prey ghosts sit under living cells so they slip beneath the eater's rim.
    this.swallow.draw(ctx);

    const poses = world.cells.map((c) => ({
      cell: c,
      x: lerp(c.prevX, c.x, a),
      y: lerp(c.prevY, c.y, a),
      displayMass: lerp(c.prevDisplayMass, c.displayMass, a),
    }));
    poses.sort((a, b) => a.displayMass - b.displayMass);
    const powersBy = new Map<number, OwnerPowers>();
    for (const o of world.owners) if (o.powers) powersBy.set(o.id, o.powers);
    const offscreen = (x: number, y: number, rad: number) =>
      x + rad < left || x - rad > right || y + rad < top || y - rad > bottom;
    for (const p of poses) {
      const r = massToRadius(p.displayMass);
      const pw = powersBy.get(p.cell.ownerId);
      if (pw && pw.magnet > 0 && !offscreen(p.x, p.y, r + MAGNET_RADIUS)) {
        this.drawMagnetRing(ctx, p.x, p.y, r, pw.magnet);
      }
      if (offscreen(p.x, p.y, r)) continue;
      this.jelly.drawCell(
        ctx,
        {
          id: p.cell.id,
          x: p.x,
          y: p.y,
          displayMass: p.displayMass,
          color: p.cell.color,
          name: p.cell.name,
          mass: p.cell.mass,
        },
        true,
        pw && pw.ghost > 0 ? 0.55 : 1,
      );
      if ((p.cell.spawnProtect ?? 0) > 0) {
        this.drawProtectRing(ctx, p.x, p.y, r, p.cell.spawnProtect);
      }
      if (pw && pw.shield > 0) this.drawShieldRing(ctx, p.x, p.y, r, pw.shield);
    }

    this.drawMergeGhosts(ctx);
    this.particles.draw(ctx);
    this.drawEdgeHints(world, left, right, top, bottom);
    this.drawOffscreenArrows(world);
    this.drawMinimap(world);
  }

  /** Test / HUD hook: arrows currently targeting off-screen owners. */
  getOffscreenArrows(): OffscreenArrowInfo[] {
    return this.lastArrows.map((a) => ({ ...a }));
  }

  private drawProtectRing(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    r: number,
    protect: number,
  ): void {
    const t = Math.min(1, protect / 3.6);
    ctx.save();
    ctx.globalAlpha = 0.35 + 0.35 * t;
    ctx.strokeStyle = PAPER.ink;
    ctx.lineWidth = 2.2;
    ctx.setLineDash(this.reducedMotion ? [] : [7, 6]);
    ctx.beginPath();
    ctx.arc(x, y, r + 7 + (1 - t) * 4, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /** Bubble Shield: a wobbly teal outline with a paper highlight, fading out in the last second. */
  private drawShieldRing(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, left: number): void {
    const fade = Math.min(1, left / 1);
    const t = this.reducedMotion ? 0 : performance.now() / 1000;
    const rr = r + 9;
    ctx.save();
    ctx.globalAlpha = 0.25 + 0.6 * fade;
    ctx.strokeStyle = PAPER.teal;
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    const steps = 36;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const wob = 1 + 0.025 * Math.sin(a * 3 + t * 2.2) + 0.015 * Math.sin(a * 5 - t * 1.6);
      const px = x + Math.cos(a) * rr * wob;
      const py = y + Math.sin(a) * rr * wob;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.stroke();
    ctx.strokeStyle = PAPER.card;
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(x, y, rr - 5, -2.5, -1.7);
    ctx.stroke();
    ctx.restore();
  }

  /** Magnet: faint dashed cornflower ring hinting at the pull reach. */
  private drawMagnetRing(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, left: number): void {
    const fade = Math.min(1, left / 1);
    ctx.save();
    ctx.globalAlpha = 0.18 + 0.2 * fade;
    ctx.strokeStyle = PAPER.cornflower;
    ctx.lineWidth = 2;
    ctx.setLineDash([10, 9]);
    if (!this.reducedMotion) ctx.lineDashOffset = -(performance.now() / 40) % 19;
    ctx.beginPath();
    ctx.arc(x, y, r + MAGNET_RADIUS, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  /** Soft edge ticks toward the nearest hotspot / bur when they sit off-screen. */
  private drawEdgeHints(world: World, left: number, right: number, top: number, bottom: number): void {
    const ctx = this.ctx;
    const zoom = this.camera.zoom;
    const marks: { x: number; y: number; kind: 'hot' | 'bur' }[] = [];
    for (const h of world.hotspots) {
      if (h.x >= left && h.x <= right && h.y >= top && h.y <= bottom) continue;
      marks.push({ x: h.x, y: h.y, kind: 'hot' });
    }
    for (const v of world.viruses) {
      if (v.x >= left && v.x <= right && v.y >= top && v.y <= bottom) continue;
      const d = Math.hypot(v.x - this.camera.x, v.y - this.camera.y);
      if (d > 2800) continue;
      marks.push({ x: v.x, y: v.y, kind: 'bur' });
    }
    if (!marks.length) return;

    ctx.save();
    // Screen space
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const pad = 18;
    for (const m of marks) {
      const sx = (m.x - this.camera.x) * zoom + this.width / 2;
      const sy = (m.y - this.camera.y) * zoom + this.height / 2;
      const cx = Math.max(pad, Math.min(this.width - pad, sx));
      const cy = Math.max(pad, Math.min(this.height - pad, sy));
      if (Math.abs(cx - sx) < 2 && Math.abs(cy - sy) < 2) continue;
      ctx.globalAlpha = m.kind === 'hot' ? 0.45 : 0.32;
      ctx.fillStyle = m.kind === 'hot' ? PAPER.ochre : VIRUS.color;
      ctx.beginPath();
      ctx.arc(cx, cy, m.kind === 'hot' ? 5 : 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = PAPER.ink;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    }
    ctx.restore();
  }

  private minimapRect(): Rect {
    const size = Math.min(148, this.width * 0.22);
    const x0 = 14;
    const y0 = this.height - size - 74;
    return { x0, y0, x1: x0 + size, y1: y0 + size };
  }

  private drawMinimap(world: World): void {
    const ctx = this.ctx;
    const map = this.minimapRect();
    const { x0, y0 } = map;
    const mapW = map.x1 - map.x0;
    const mapH = map.y1 - map.y0;
    const sx = mapW / world.width;
    const sy = mapH / world.height;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // Paper card
    ctx.fillStyle = PAPER.card;
    ctx.strokeStyle = PAPER.ink;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    roundBlob(ctx, x0, y0, mapW, mapH, 10);
    ctx.fill();
    ctx.stroke();

    // Arena wash
    ctx.save();
    ctx.beginPath();
    roundBlob(ctx, x0 + 4, y0 + 4, mapW - 8, mapH - 8, 7);
    ctx.clip();
    ctx.fillStyle = PAPER.sheet;
    ctx.fillRect(x0, y0, mapW, mapH);

    // Hotspots as soft ochre discs
    for (const h of world.hotspots) {
      ctx.globalAlpha = 0.35;
      ctx.fillStyle = PAPER.ochre;
      ctx.beginPath();
      ctx.arc(x0 + h.x * sx, y0 + h.y * sy, Math.max(3, h.radius * sx * 0.55), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Ink burs
    ctx.fillStyle = VIRUS.color;
    for (const v of world.viruses) {
      ctx.beginPath();
      ctx.arc(x0 + v.x * sx, y0 + v.y * sy, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // Other cells
    for (const c of world.cells) {
      const color = CELL_PALETTE[c.color % CELL_PALETTE.length] ?? CELL_PALETTE[0];
      ctx.fillStyle = color;
      ctx.globalAlpha = c.isPlayer ? 1 : 0.7;
      const r = c.isPlayer ? 3.4 : Math.max(1.4, Math.min(2.6, Math.sqrt(c.mass) * 0.18));
      ctx.beginPath();
      ctx.arc(x0 + c.x * sx, y0 + c.y * sy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Camera frustum
    const zoom = this.camera.zoom || 1;
    const halfW = this.width / zoom / 2;
    const halfH = this.height / zoom / 2;
    const fx = x0 + (this.camera.x - halfW) * sx;
    const fy = y0 + (this.camera.y - halfH) * sy;
    ctx.strokeStyle = PAPER.ink;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(fx, fy, (halfW * 2) * sx, (halfH * 2) * sy);
    ctx.restore();

    ctx.fillStyle = PAPER.inkSoft;
    ctx.font = `700 10px ${FONT_STACK}`;
    ctx.textAlign = 'left';
    ctx.fillText('map', x0 + 8, y0 + 14);
    ctx.restore();
  }

  private drawEjectile(ctx: CanvasRenderingContext2D, e: EjectileState, x: number, y: number): void {
    const r = Math.max(PHYSICS.ejectVisualMinRadius, massToRadius(e.mass) * 1.45);
    const idx = e.color % CELL_PALETTE.length;
    this.pellets.draw(ctx, idx, e.id % PELLET_VARIANTS, x, y, r);
  }

  private drawMergeGhosts(ctx: CanvasRenderingContext2D): void {
    for (const g of this.mergeGhosts) {
      const t = clamp01(g.life / g.maxLife);
      const ease = t * t * (3 - 2 * t);
      const r = lerp(g.fromR, g.toR, ease);
      const color = CELL_PALETTE[g.color % CELL_PALETTE.length] ?? CELL_PALETTE[0];
      ctx.save();
      ctx.globalAlpha = 0.85 * (1 - ease);
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.arc(g.x, g.y, Math.max(2, r), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  /** Ink burs — torn blotchy stars, not agar-style green spikes. */
  private drawViruses(
    world: World,
    left: number,
    right: number,
    top: number,
    bottom: number,
  ): void {
    const ctx = this.ctx;
    const r = massToRadius(VIRUS.mass);
    for (const v of world.viruses) {
      if (v.x + r < left || v.x - r > right || v.y + r < top || v.y - r > bottom) continue;
      const seed = (v.id * 1103515245 + 12345) >>> 0;
      const lobes = 7 + (seed % 3);

      ctx.save();
      ctx.translate(v.x, v.y);
      ctx.rotate(((seed % 360) * Math.PI) / 180);

      // Soft ochre wash under the bur
      ctx.beginPath();
      ctx.fillStyle = 'rgba(239, 178, 74, 0.28)';
      ctx.arc(0, 0, r * 0.95, 0, Math.PI * 2);
      ctx.fill();

      // Irregular ink blot body
      ctx.beginPath();
      for (let i = 0; i <= lobes * 2; i++) {
        const t = i / (lobes * 2);
        const ang = t * Math.PI * 2;
        const bulge = i % 2 === 0 ? 1.05 + ((seed >> (i % 8)) & 7) * 0.03 : 0.62 + ((seed + i) % 5) * 0.025;
        const rr = r * bulge * 0.78;
        const x = Math.cos(ang) * rr;
        const y = Math.sin(ang) * rr;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.fillStyle = mixHex(VIRUS.color, VIRUS.wash, 0.18);
      ctx.fill();
      ctx.strokeStyle = VIRUS.ink;
      ctx.lineWidth = 2.6;
      ctx.lineJoin = 'round';
      ctx.stroke();

      // Inner torn hole
      ctx.beginPath();
      const table = handTable(v.id + 17);
      traceHand(ctx, r * 0.28, table);
      ctx.fillStyle = PAPER.paper;
      ctx.fill();
      ctx.strokeStyle = VIRUS.ink;
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // A few ink flecks
      for (let i = 0; i < 5; i++) {
        const ang = ((seed + i * 47) % 360) * (Math.PI / 180);
        const d = r * (0.35 + ((seed + i * 13) % 5) * 0.06);
        ctx.beginPath();
        ctx.fillStyle = i % 2 ? VIRUS.ink : mixHex(VIRUS.color, VIRUS.ink, 0.4);
        ctx.arc(Math.cos(ang) * d, Math.sin(ang) * d, 2 + (i % 3), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  worldFromPointer(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return this.camera.screenToWorld(
      clientX - rect.left,
      clientY - rect.top,
      this.width,
      this.height,
    );
  }

  /**
   * Hand-drawn edge arrows toward off-screen cells. Uses low-rate beacons when
   * present (online), otherwise aggregates living cells (solo / fresh frames).
   */
  private drawOffscreenArrows(world: World): void {
    const dt = Math.min(0.05, Math.max(0.001, this.frameDt));
    this.arrowPulseT += dt;
    this.hudAge += dt;
    if (this.hudAge >= ARROWS.hudRefresh) {
      this.hudRects = [...this.measureHudRects(), this.minimapRect()];
      this.hudAge = 0;
    }
    const localId = world.localOwnerId;
    const local = world.playerCentroid();
    const localMass = local?.mass ?? PLAYER_START_FALLBACK;
    const zoom = this.camera.zoom || 1;
    const halfW = this.width / zoom / 2;
    const halfH = this.height / zoom / 2;
    const margin = 36 / zoom;

    const beacons = this.collectBeacons(world, localId);
    const scored: {
      ownerId: number;
      x: number;
      y: number;
      mass: number;
      dist: number;
      name: string;
      color: string;
      isBot: boolean;
      dangerous: boolean;
    }[] = [];

    for (const b of beacons) {
      if (b.ownerId === localId) continue;
      const onScreen =
        b.x >= this.camera.x - halfW - margin &&
        b.x <= this.camera.x + halfW + margin &&
        b.y >= this.camera.y - halfH - margin &&
        b.y <= this.camera.y + halfH + margin;
      if (onScreen) continue;
      const owner = world.owners.find((o) => o.id === b.ownerId);
      const isBot = !(owner?.isPlayer ?? false);
      const colorIdx =
        world.mode === 'teams' && owner?.team != null
          ? owner.team === TEAM.blue
            ? TEAM.blue
            : TEAM.red
          : (owner?.color ?? 0);
      const color = CELL_PALETTE[colorIdx % CELL_PALETTE.length] ?? CELL_PALETTE[0]!;
      const dist = Math.hypot(b.x - this.camera.x, b.y - this.camera.y);
      const dangerous = b.mass > localMass * PHYSICS.eatRatio;
      scored.push({
        ownerId: b.ownerId,
        x: b.x,
        y: b.y,
        mass: b.mass,
        dist,
        name: owner?.name ?? 'Orb',
        color,
        isBot,
        dangerous,
      });
    }
    // Nearest first; humans win tiny distance ties so a far player isn't buried under bots.
    scored.sort((a, b) => a.dist - b.dist || Number(a.isBot) - Number(b.isBot));
    const keep = scored.slice(0, ARROWS.max);
    const keepIds = new Set(keep.map((k) => k.ownerId));

    const pad = ARROWS.pad;
    const easeK = this.reducedMotion ? 1 : 1 - Math.exp(-ARROWS.ease * dt);
    const fadeK = this.reducedMotion ? 1 : 1 - Math.exp(-ARROWS.fade * dt);

    for (const t of keep) {
      const rawSx = (t.x - this.camera.x) * zoom + this.width / 2;
      const rawSy = (t.y - this.camera.y) * zoom + this.height / 2;
      const edge = projectToEdge(rawSx, rawSy, this.width, this.height, pad);
      const ang = Math.atan2(rawSy - this.height / 2, rawSx - this.width / 2);
      const distAlpha = clamp01(1.15 - t.dist / 5200);
      const size = (9 + Math.min(10, Math.sqrt(t.mass) * 0.55)) * ARROWS.scale;
      const anchor = this.placeArrow(edge.x, edge.y, Math.cos(ang), Math.sin(ang), size);
      let anim = this.arrows.get(t.ownerId);
      if (!anim) {
        anim = {
          ownerId: t.ownerId,
          sx: anchor.x,
          sy: anchor.y,
          alpha: 0,
          ang,
          color: t.color,
          dangerous: t.dangerous,
          isBot: t.isBot,
          name: t.name,
          size,
          targetSx: anchor.x,
          targetSy: anchor.y,
          targetAlpha: 0,
          targetAng: ang,
          dirX: Math.cos(ang),
          dirY: Math.sin(ang),
        };
        this.arrows.set(t.ownerId, anim);
      }
      anim.targetSx = anchor.x;
      anim.targetSy = anchor.y;
      anim.targetAng = ang;
      anim.targetAlpha = (t.isBot ? ARROWS.botAlpha : 1) * (0.45 + 0.55 * distAlpha);
      anim.color = t.color;
      anim.dangerous = t.dangerous;
      anim.isBot = t.isBot;
      anim.name = t.name;
      anim.size = size;
      anim.dirX = Math.cos(ang);
      anim.dirY = Math.sin(ang);
    }

    for (const [id, anim] of this.arrows) {
      if (!keepIds.has(id)) anim.targetAlpha = 0;
      anim.sx += (anim.targetSx - anim.sx) * easeK;
      anim.sy += (anim.targetSy - anim.sy) * easeK;
      anim.ang = lerpAngle(anim.ang, anim.targetAng, easeK);
      anim.alpha += (anim.targetAlpha - anim.alpha) * fadeK;
      anim.dirX = Math.cos(anim.ang);
      anim.dirY = Math.sin(anim.ang);
      if (anim.alpha < 0.02 && anim.targetAlpha <= 0) this.arrows.delete(id);
    }

    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const infos: OffscreenArrowInfo[] = [];
    for (const anim of this.arrows.values()) {
      if (anim.alpha < 0.03) continue;
      this.strokeArrow(ctx, anim);
      infos.push({
        ownerId: anim.ownerId,
        name: anim.name,
        isBot: anim.isBot,
        dangerous: anim.dangerous,
        sx: anim.sx,
        sy: anim.sy,
        dirX: anim.dirX,
        dirY: anim.dirY,
        alpha: anim.alpha,
      });
    }
    this.lastArrows = infos;
    ctx.restore();
  }

  private collectBeacons(world: World, localId: number): BeaconState[] {
    if (world.beacons.length) return world.beacons.filter((b) => b.ownerId !== localId);
    return ownerBeacons(world).filter((b) => b.ownerId !== localId);
  }

  /** Hand-drawn HUD panel rects in canvas CSS pixels (cached; re-measured on a timer). */
  private measureHudRects(): Rect[] {
    const origin = this.canvas.getBoundingClientRect();
    const out: Rect[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(HUD_OBSTACLE_SELECTOR)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      out.push({
        x0: r.left - origin.left,
        y0: r.top - origin.top,
        x1: r.right - origin.left,
        y1: r.bottom - origin.top,
      });
    }
    return out;
  }

  /** Keeps the arrow's tip on the edge but slides it along the rim until it clears the HUD. */
  private placeArrow(sx: number, sy: number, ux: number, uy: number, s: number): { x: number; y: number } {
    const rects = this.hudRects;
    if (!rects.length || arrowClear(sx, sy, ux, uy, s, rects)) return { x: sx, y: sy };
    const cx = this.width / 2;
    const cy = this.height / 2;
    const far = Math.hypot(this.width, this.height);
    const phi0 = Math.atan2(sy - cy, sx - cx);
    for (let k = 1; k <= ARROW_SLIDE_STEPS; k++) {
      for (const dir of [1, -1]) {
        const phi = phi0 + dir * k * ARROW_SLIDE_STEP;
        const p = projectToEdge(
          cx + Math.cos(phi) * far,
          cy + Math.sin(phi) * far,
          this.width,
          this.height,
          ARROWS.pad,
        );
        if (arrowClear(p.x, p.y, ux, uy, s, rects)) return p;
      }
    }
    return { x: sx, y: sy };
  }

  private strokeArrow(ctx: CanvasRenderingContext2D, anim: ArrowAnim): void {
    const pulse =
      anim.dangerous && !this.reducedMotion
        ? 0.85 + 0.15 * Math.sin(this.arrowPulseT * 5.5)
        : 1;
    const s = anim.size * pulse;
    const tipX = anim.sx;
    const tipY = anim.sy;
    // Tip points outward (toward the off-screen target).
    const ux = anim.dirX;
    const uy = anim.dirY;
    const px = -uy;
    const py = ux;
    const back = s * 1.35;
    const spread = s * 0.72;
    // Slight hand wobble on the flanks so it isn't a perfect triangle.
    const wob = this.reducedMotion ? 0 : Math.sin(anim.ownerId * 1.7 + tipX * 0.02) * 1.1;
    const bx = tipX - ux * back;
    const by = tipY - uy * back;
    const lx = bx + px * spread + ux * wob * 0.2;
    const ly = by + py * spread + uy * wob * 0.2;
    const rx = bx - px * spread - ux * wob * 0.2;
    const ry = by - py * spread - uy * wob * 0.2;

    ctx.save();
    ctx.globalAlpha = anim.alpha;
    traceChip(ctx, tipX - ux * s * 0.6, tipY - uy * s * 0.6, s * 1.2, anim.ownerId);
    ctx.fillStyle = PAPER.card;
    ctx.globalAlpha = anim.alpha * 0.9;
    ctx.fill();
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = PAPER.ink;
    ctx.globalAlpha = anim.alpha * 0.4;
    ctx.stroke();

    ctx.globalAlpha = anim.alpha;
    ctx.beginPath();
    ctx.moveTo(tipX, tipY);
    ctx.lineTo(lx, ly);
    ctx.lineTo(bx + ux * s * 0.25, by + uy * s * 0.25);
    ctx.lineTo(rx, ry);
    ctx.closePath();
    ctx.fillStyle = anim.color;
    ctx.fill();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = anim.dangerous ? 3.2 : 2.8;
    ctx.strokeStyle = anim.dangerous ? PAPER.danger : PAPER.ink;
    ctx.stroke();

    if (ARROWS.showNames && anim.size >= 12 && anim.alpha > 0.35) {
      const label = splitBotLabel(anim.name).base.slice(0, 10);
      ctx.font = `600 11px ${FONT_STACK}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const labelDist = s * 1.75 + 12;
      const nx = tipX - ux * labelDist;
      const ny = tipY - uy * labelDist;
      ctx.lineWidth = 3;
      ctx.strokeStyle = PAPER.card;
      ctx.strokeText(label, nx, ny);
      ctx.fillStyle = PAPER.ink;
      ctx.globalAlpha = anim.alpha * (anim.isBot ? 0.65 : 0.85);
      ctx.fillText(label, nx, ny);
    }
    ctx.restore();
  }
}

const PLAYER_START_FALLBACK = 18;

/** Project a screen point onto the padded view rectangle edge (from center). */
function projectToEdge(
  sx: number,
  sy: number,
  w: number,
  h: number,
  pad: number,
): { x: number; y: number } {
  const cx = w * 0.5;
  const cy = h * 0.5;
  const dx = sx - cx;
  const dy = sy - cy;
  const hw = Math.max(1, cx - pad);
  const hh = Math.max(1, cy - pad);
  const scale = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh, 1e-6);
  return { x: cx + dx * scale, y: cy + dy * scale };
}

/** Soft paper disc behind an arrow; a slight per-arrow wobble keeps it hand-cut. */
function traceChip(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, seed: number): void {
  const n = 18;
  ctx.beginPath();
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * Math.PI * 2;
    const k = 1 + 0.035 * Math.sin(seed * 2.3 + i * 1.7);
    const x = cx + Math.cos(a) * r * k;
    const y = cy + Math.sin(a) * r * k;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

/** Conservative box around an arrow: triangle, chip, and name label. */
function arrowBounds(tx: number, ty: number, ux: number, uy: number, s: number): Rect {
  const back = s * 1.35;
  const spread = s * 0.72;
  const px = -uy;
  const py = ux;
  const bx = tx - ux * back;
  const by = ty - uy * back;
  const chipX = tx - ux * s * 0.6;
  const chipY = ty - uy * s * 0.6;
  const chipR = s * 1.2;
  const labelDist = s * 1.75 + 12;
  const labelX = tx - ux * labelDist;
  const labelY = ty - uy * labelDist;
  const labelHalf = ARROWS.showNames ? 34 : 0;
  const xs = [tx, bx + px * spread, bx - px * spread, chipX - chipR, chipX + chipR, labelX - labelHalf, labelX + labelHalf];
  const ys = [ty, by + py * spread, by - py * spread, chipY - chipR, chipY + chipR, labelY - labelHalf, labelY + labelHalf];
  return {
    x0: Math.min(...xs),
    y0: Math.min(...ys),
    x1: Math.max(...xs),
    y1: Math.max(...ys),
  };
}

function arrowClear(tx: number, ty: number, ux: number, uy: number, s: number, rects: Rect[]): boolean {
  const b = arrowBounds(tx, ty, ux, uy, s);
  for (const r of rects) {
    if (b.x0 < r.x1 && b.x1 > r.x0 && b.y0 < r.y1 && b.y1 > r.y0) return false;
  }
  return true;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function roundBlob(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

