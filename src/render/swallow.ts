import { CELL_PALETTE, PAPER } from '../config';
import { lerp } from '../math';
import { mixHex } from './color';
import { HAND_SEGMENTS, handTable, traceHand } from './hand';
import { massToRadius } from '../sim/world';

export type SwallowKind = 'cell' | 'pellet' | 'self';

export interface SwallowSpawn {
  eaterId: number;
  eaterX: number;
  eaterY: number;
  preyX: number;
  preyY: number;
  preyMass: number;
  color: number;
  kind: SwallowKind;
}

interface Ghost {
  alive: boolean;
  eaterId: number;
  sx: number;
  sy: number;
  x: number;
  y: number;
  tx: number;
  ty: number;
  mass: number;
  color: number;
  life: number;
  maxLife: number;
  kind: SwallowKind;
  stretch: number;
}

interface Gulp {
  cellId: number;
  dirX: number;
  dirY: number;
  bulge: number;
  squash: number;
  life: number;
  maxLife: number;
}

const GHOST_POOL = 48;
const GULP_POOL = 24;
const CELL_LIFE = 0.28;
const SELF_LIFE = 0.38;
const PELLET_LIFE = 0.14;
const MAX_PELLET_GHOSTS = 10;

/**
 * Swallow FX: prey ghosts pull into the eater, eaters bulge and gulp-squash,
 * and crumb pops fire from the contact. Ghosts are pooled and capped.
 */
export class SwallowSystem {
  private ghosts: Ghost[] = [];
  private gulps: Gulp[] = [];
  private reducedMotion = false;
  private pelletActive = 0;

  constructor() {
    for (let i = 0; i < GHOST_POOL; i++) {
      this.ghosts.push({
        alive: false,
        eaterId: 0,
        sx: 0,
        sy: 0,
        x: 0,
        y: 0,
        tx: 0,
        ty: 0,
        mass: 1,
        color: 0,
        life: 0,
        maxLife: CELL_LIFE,
        kind: 'cell',
        stretch: 0,
      });
    }
    for (let i = 0; i < GULP_POOL; i++) {
      this.gulps.push({
        cellId: 0,
        dirX: 1,
        dirY: 0,
        bulge: 0,
        squash: 0,
        life: 0,
        maxLife: 0.28,
      });
    }
  }

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
  }

  private allocGhost(): Ghost | null {
    for (const g of this.ghosts) if (!g.alive) return g;
    return null;
  }

  private allocGulp(): Gulp | null {
    for (const g of this.gulps) if (!g.life || g.life >= g.maxLife) return g;
    return null;
  }

  spawn(s: SwallowSpawn): void {
    if (s.kind === 'pellet') {
      if (this.pelletActive >= MAX_PELLET_GHOSTS) return;
    }
    const g = this.allocGhost();
    if (!g) return;
    const maxLife =
      this.reducedMotion
        ? s.kind === 'pellet'
          ? 0.08
          : 0.12
        : s.kind === 'self'
          ? SELF_LIFE
          : s.kind === 'pellet'
            ? PELLET_LIFE
            : CELL_LIFE;
    g.alive = true;
    g.eaterId = s.eaterId;
    g.sx = s.preyX;
    g.sy = s.preyY;
    g.x = s.preyX;
    g.y = s.preyY;
    g.tx = s.eaterX;
    g.ty = s.eaterY;
    g.mass = Math.max(1, s.preyMass);
    g.color = s.color;
    g.life = 0;
    g.maxLife = maxLife;
    g.kind = s.kind;
    g.stretch = 0;
    if (s.kind === 'pellet') this.pelletActive++;

    const gulp = this.allocGulp();
    if (gulp) {
      const dx = s.preyX - s.eaterX;
      const dy = s.preyY - s.eaterY;
      const len = Math.hypot(dx, dy) || 1;
      gulp.cellId = s.eaterId;
      gulp.dirX = dx / len;
      gulp.dirY = dy / len;
      gulp.bulge = this.reducedMotion ? 0 : s.kind === 'pellet' ? 0.35 : s.kind === 'self' ? 1 : 0.85;
      gulp.squash = this.reducedMotion ? 0 : s.kind === 'pellet' ? 0.08 : 0.18;
      gulp.life = 0;
      gulp.maxLife = s.kind === 'pellet' ? 0.16 : 0.3;
    }
  }

  /** Live gulp state for a cell (bulge direction + squash), or null. */
  gulpFor(cellId: number): { dirX: number; dirY: number; bulge: number; squash: number } | null {
    let best: Gulp | null = null;
    for (const g of this.gulps) {
      if (g.cellId !== cellId || g.life >= g.maxLife) continue;
      if (!best || g.bulge > best.bulge) best = g;
    }
    if (!best || this.reducedMotion) return null;
    const t = best.life / best.maxLife;
    const envelope = t < 0.25 ? t / 0.25 : 1 - (t - 0.25) / 0.75;
    return {
      dirX: best.dirX,
      dirY: best.dirY,
      bulge: best.bulge * envelope,
      squash: best.squash * Math.sin(Math.min(1, t * 2.2) * Math.PI),
    };
  }

  update(
    dt: number,
    eaterPose: (id: number) => { x: number; y: number; r: number } | null,
  ): void {
    for (const g of this.gulps) {
      if (g.life >= g.maxLife) continue;
      g.life += dt;
    }
    for (const g of this.ghosts) {
      if (!g.alive) continue;
      g.life += dt;
      const pose = eaterPose(g.eaterId);
      if (pose) {
        g.tx = pose.x;
        g.ty = pose.y;
      }
      const t = Math.min(1, g.life / g.maxLife);
      // Hang near the rim while stretching, then rush inward (ease-in).
      const ease = t < 0.35 ? t * t * 0.55 : Math.pow((t - 0.35) / 0.65, 2.4) * 0.9 + 0.1;
      g.x = lerp(g.sx, g.tx, Math.min(1, ease));
      g.y = lerp(g.sy, g.ty, Math.min(1, ease));
      // Peak mid-swallow so the teardrop reads clearly, then collapses as it shrinks.
      g.stretch = this.reducedMotion ? 0 : Math.sin(t * Math.PI) * (g.kind === 'pellet' ? 0.4 : g.kind === 'self' ? 0.85 : 0.75);
      if (g.life >= g.maxLife) {
        g.alive = false;
        if (g.kind === 'pellet') this.pelletActive = Math.max(0, this.pelletActive - 1);
      }
    }
  }

  /**
   * Draw ghosts under living cells. Prey uses a radial teardrop (front stretches
   * toward the eater, sides squash) rather than a uniform scale, so the shape
   * visibly deforms as it's swallowed.
   */
  draw(ctx: CanvasRenderingContext2D): void {
    for (const g of this.ghosts) {
      if (!g.alive) continue;
      const t = Math.min(1, g.life / g.maxLife);
      const ease = t * t;
      const baseR = massToRadius(g.mass) * (g.kind === 'pellet' ? 1.2 : 1);
      const r = Math.max(1.5, baseR * (1 - ease * 0.92));
      const color = CELL_PALETTE[g.color % CELL_PALETTE.length] ?? CELL_PALETTE[0];
      const ink = mixHex(color, PAPER.ink, 0.42);
      const dx = g.tx - g.x;
      const dy = g.ty - g.y;
      const ang = Math.atan2(dy, dx);
      const alpha = g.kind === 'self' ? 0.95 * (1 - ease * 0.5) : 0.9 * (1 - ease * 0.35);
      const tear = this.reducedMotion ? 0 : g.stretch;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(g.x, g.y);
      ctx.rotate(ang);

      if (g.kind === 'pellet' || this.reducedMotion || tear < 0.02) {
        ctx.beginPath();
        if (this.reducedMotion) {
          ctx.arc(0, 0, r, 0, Math.PI * 2);
        } else {
          // Mild teardrop even for pellets.
          for (let i = 0; i <= 24; i++) {
            const a = (i / 24) * Math.PI * 2;
            const along = Math.cos(a);
            const rr = r * (1 + along * tear * 0.55 - (1 - Math.abs(along)) * tear * 0.25);
            const x = Math.cos(a) * rr;
            const y = Math.sin(a) * rr;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.closePath();
        }
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = ink;
        ctx.lineWidth = Math.max(1.4, r * 0.18);
        ctx.stroke();
      } else {
        const table = handTable(g.color + 3);
        const segs = r > 18 ? HAND_SEGMENTS : 24;
        const offsets = new Float32Array(HAND_SEGMENTS);
        for (let i = 0; i < HAND_SEGMENTS; i++) {
          const a = (i / HAND_SEGMENTS) * Math.PI * 2;
          const along = Math.cos(a);
          // Teardrop: nose toward eater (+x after rotate), pinched sides, tucked tail.
          offsets[i] =
            along * tear * r * 0.7 -
            (1 - Math.abs(along)) * tear * r * 0.38 -
            Math.max(0, -along) * tear * r * 0.12;
        }
        traceHand(ctx, r, table, offsets, 0, segs === HAND_SEGMENTS ? HAND_SEGMENTS : HAND_SEGMENTS, 2.0);
        // When using 24 logical points, still trace full table but offsets carry the tear.
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = ink;
        ctx.lineWidth = Math.max(2, r * 0.08);
        ctx.stroke();
      }
      ctx.restore();
    }
  }
}
