import { CELL_PALETTE, PAPER, PHYSICS, VIRUS } from '../config';
import { lerp } from '../math';
import type { EjectileState } from '../sim/types';
import type { World } from '../sim/world';
import { massToRadius } from '../sim/world';
import { Background } from './background';
import { Camera } from './camera';
import { JellySystem } from './jelly';
import { mixHex } from './color';
import { PelletSprites, pelletHueIndex, PELLET_VARIANTS } from './pellets';
import { handTable, traceHand } from './hand';
import { ParticlePool } from './particles';
import { SwallowSystem, type SwallowSpawn } from './swallow';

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
    );

    const zoom = this.camera.zoom;
    const halfW = this.width / zoom / 2;
    const halfH = this.height / zoom / 2;
    const left = this.camera.x - halfW - 40;
    const right = this.camera.x + halfW + 40;
    const top = this.camera.y - halfH - 40;
    const bottom = this.camera.y + halfH + 40;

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
    for (const p of poses) {
      const r = massToRadius(p.displayMass);
      if (p.x + r < left || p.x - r > right || p.y + r < top || p.y - r > bottom) continue;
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
      );
    }

    this.drawMergeGhosts(ctx);
    this.particles.draw(ctx);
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

  private drawViruses(
    world: World,
    left: number,
    right: number,
    top: number,
    bottom: number,
  ): void {
    const ctx = this.ctx;
    const r = massToRadius(VIRUS.mass);
    const bristles = 18;
    for (const v of world.viruses) {
      if (v.x + r < left || v.x - r > right || v.y + r < top || v.y - r > bottom) continue;
      const seed = (v.id * 1103515245 + 12345) >>> 0;
      const table = handTable(v.id);

      ctx.save();
      ctx.translate(v.x, v.y);
      traceHand(ctx, r * 0.72, table);
      ctx.fillStyle = VIRUS.color;
      ctx.fill();
      ctx.strokeStyle = VIRUS.border;
      ctx.lineWidth = 3;
      ctx.lineJoin = 'round';
      ctx.stroke();

      for (let i = 0; i < bristles; i++) {
        const jitter = ((seed >> (i % 16)) & 15) / 15;
        const ang = (i / bristles) * Math.PI * 2 + jitter * 0.18;
        const tip = r * (1.05 + ((seed + i * 97) % 7) * 0.04);
        const base = r * 0.62;
        const half = 0.11 + ((seed + i) % 5) * 0.012;
        const tx = Math.cos(ang) * tip;
        const ty = Math.sin(ang) * tip;
        const bx1 = Math.cos(ang - half) * base;
        const by1 = Math.sin(ang - half) * base;
        const bx2 = Math.cos(ang + half) * base;
        const by2 = Math.sin(ang + half) * base;
        ctx.beginPath();
        ctx.moveTo(bx1, by1);
        ctx.lineTo(tx, ty);
        ctx.lineTo(bx2, by2);
        ctx.closePath();
        ctx.fillStyle = i % 3 === 0 ? mixHex(VIRUS.color, PAPER.ink, 0.3) : VIRUS.color;
        ctx.fill();
        ctx.strokeStyle = VIRUS.border;
        ctx.lineWidth = 1.5;
        ctx.stroke();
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
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}
