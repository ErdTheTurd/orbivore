import { CELL_PALETTE, FONT_STACK, PAPER } from '../config';
import { angleOf, lerp } from '../math';
import { mixHex, shadeHex } from './color';
import { HAND_SEGMENTS, handTable, traceHand } from './hand';
import { splitBotLabel } from '../sim/names';
import type { CellState } from '../sim/types';
import { massToRadius } from '../sim/world';

/** Soft-body rim: up to 48 radial springs (matches hand outline tables). */
const SEGMENTS = HAND_SEGMENTS;

/** Hand-ink wobble amp on the deformed rim. */
const CELL_WOBBLE = 1.85;

/** How hard springs pull offsets back to their target (subtle-to-medium). */
const SPRING_K = 68;
const SPRING_DAMP = 10;

export interface JellyBody {
  cellId: number;
  offsets: Float32Array;
  velocities: Float32Array;
  /** Scratch targets recomputed each frame. */
  targets: Float32Array;
  stretch: number;
  jiggle: number;
  bulgeX: number;
  bulgeY: number;
  bulge: number;
  /** Negative = dent (dimple), positive = outward bulge. */
  dent: number;
  squash: number;
  /** Skip spring integration when offscreen. */
  active: boolean;
  /** How many rim points to integrate this frame (24 or 48). */
  activeCount: number;
}

export interface CellDrawPose {
  x: number;
  y: number;
  displayMass: number;
  color: number;
  name: string;
  id: number;
  mass: number;
}

export interface SoftView {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * Soft-body cell edges: radial control points with springs.
 * Deforms for velocity stretch, swallow bulge/dent, pellet dimples,
 * and contact flattening — then the hand-inked outline rides the same rim.
 */
export class JellySystem {
  private bodies = new Map<number, JellyBody>();
  private reducedMotion = false;

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
  }

  sync(cells: CellState[]): void {
    const live = new Set<number>();
    for (const c of cells) {
      live.add(c.id);
      if (!this.bodies.has(c.id)) {
        this.bodies.set(c.id, {
          cellId: c.id,
          offsets: new Float32Array(SEGMENTS),
          velocities: new Float32Array(SEGMENTS),
          targets: new Float32Array(SEGMENTS),
          stretch: 0,
          jiggle: 0,
          bulgeX: 0,
          bulgeY: 0,
          bulge: 0,
          dent: 0,
          squash: 0,
          active: true,
          activeCount: SEGMENTS,
        });
      }
    }
    for (const id of [...this.bodies.keys()]) {
      if (!live.has(id)) this.bodies.delete(id);
    }
  }

  impulse(cellId: number, amount: number): void {
    const b = this.bodies.get(cellId);
    if (!b || this.reducedMotion) return;
    b.jiggle = Math.min(0.9, b.jiggle + amount * 0.55);
    for (let i = 0; i < SEGMENTS; i++) {
      b.velocities[i]! += (Math.random() - 0.5) * amount * 22;
    }
  }

  /**
   * Swallow contact: edge bulges toward the prey (or dents for a pellet),
   * then springs back. Also kicks neighboring rim points for a wobble ripple.
   */
  gulp(cellId: number, dx: number, dy: number, amount: number, squash: number, dent: boolean = false): void {
    const b = this.bodies.get(cellId);
    if (!b || this.reducedMotion) return;
    const len = Math.hypot(dx, dy) || 1;
    b.bulgeX = dx / len;
    b.bulgeY = dy / len;
    if (dent) {
      // Pellet dimple: inward only. Clear leftover bulge so they don't cancel.
      b.dent = Math.min(1.2, Math.max(b.dent, amount));
      b.bulge = Math.min(b.bulge, 0.15);
    } else {
      // Swallow bite: outward bulge. Clear leftover dent so they don't cancel.
      b.bulge = Math.min(1.4, Math.max(b.bulge, amount));
      b.dent = Math.min(b.dent, 0.1);
    }
    b.squash = Math.min(0.34, Math.max(b.squash, squash));
    b.jiggle = Math.min(0.95, b.jiggle + amount * 0.5);

    // Seed offsets toward the target shape so the deform reads on the first frame.
    const ang0 = Math.atan2(b.bulgeY, b.bulgeX);
    const baseR = 40;
    for (let i = 0; i < SEGMENTS; i++) {
      const ang = (i / SEGMENTS) * Math.PI * 2;
      const toward = Math.max(0, Math.cos(ang - ang0));
      const w = toward * toward;
      const seed = dent ? -amount * baseR * 0.35 * w : amount * baseR * 0.4 * w;
      b.offsets[i]! += seed;
      b.velocities[i]! += seed * 8;
      if (w > 0.45) {
        const prev = (i + SEGMENTS - 1) % SEGMENTS;
        const next = (i + 1) % SEGMENTS;
        b.velocities[prev]! += seed * 2;
        b.velocities[next]! += seed * 2;
      }
    }
  }

  /** Small pellet dimple — inward dent on the contact side. */
  dimple(cellId: number, dx: number, dy: number, amount = 0.45): void {
    this.gulp(cellId, dx, dy, amount, 0.05, true);
  }

  /**
   * Integrate soft-body springs. `view` skips offscreen cells; small on-screen
   * cells use 24 active points, larger ones use the full 48.
   */
  update(cells: CellState[], dt: number, view?: SoftView): void {
    // Pairwise contact flatten (visual only) — O(n²) but n is tiny (~dozens).
    const contacts: { a: number; b: number; nx: number; ny: number; depth: number }[] = [];
    if (!this.reducedMotion) {
      for (let i = 0; i < cells.length; i++) {
        const A = cells[i]!;
        const ra = massToRadius(A.displayMass);
        for (let j = i + 1; j < cells.length; j++) {
          const B = cells[j]!;
          const rb = massToRadius(B.displayMass);
          const dx = B.x - A.x;
          const dy = B.y - A.y;
          const d = Math.hypot(dx, dy);
          const overlap = ra + rb - d;
          if (overlap <= 0 || d < 1e-3) continue;
          // Only light contact flattening — deep overlaps are eats, not bumps.
          if (overlap > Math.min(ra, rb) * 0.55) continue;
          contacts.push({
            a: A.id,
            b: B.id,
            nx: dx / d,
            ny: dy / d,
            depth: Math.min(overlap, Math.min(ra, rb) * 0.35),
          });
        }
      }
    }

    for (const c of cells) {
      const b = this.bodies.get(c.id);
      if (!b) continue;
      const baseR = massToRadius(c.displayMass);

      if (view) {
        const pad = baseR + 40;
        b.active = !(c.x + pad < view.left || c.x - pad > view.right || c.y + pad < view.top || c.y - pad > view.bottom);
      } else {
        b.active = true;
      }

      if (this.reducedMotion) {
        b.offsets.fill(0);
        b.velocities.fill(0);
        b.targets.fill(0);
        b.bulge = 0;
        b.dent = 0;
        b.squash = 0;
        b.jiggle = 0;
        b.stretch = 0;
        continue;
      }

      if (!b.active) {
        // Freeze offscreen — cheap, no spring work.
        b.velocities.fill(0);
        continue;
      }

      // Cap control points by on-screen size: tiny cells do not need 48 springs.
      b.activeCount = baseR < 22 ? 24 : SEGMENTS;
      const stride = SEGMENTS / b.activeCount;

      const speed = Math.hypot(c.vx, c.vy);
      const targetStretch = Math.min(0.2, speed / 900);
      b.stretch = lerp(b.stretch, targetStretch, 1 - Math.pow(0.001, dt));
      b.jiggle = Math.max(0, b.jiggle - dt * 2.0);
      b.bulge = Math.max(0, b.bulge - dt * 2.8);
      b.dent = Math.max(0, b.dent - dt * 3.6);
      b.squash = Math.max(0, b.squash - dt * 4.2);

      const heading = angleOf(c.vx, c.vy);
      const bulgeAng = Math.atan2(b.bulgeY, b.bulgeX);

      b.targets.fill(0);
      for (let i = 0; i < SEGMENTS; i++) {
        const ang = (i / SEGMENTS) * Math.PI * 2;
        const align = Math.cos(ang - heading);
        // Velocity stretch along heading; slight side squeeze.
        let t = align * b.stretch * baseR * 0.42 - (1 - Math.abs(align)) * b.stretch * baseR * 0.12;

        // Swallow bulge and pellet dent are mutually exclusive on the contact lobe.
        const toward = Math.cos(ang - bulgeAng);
        const lobe = Math.max(0, toward) * Math.max(0, toward);
        if (b.bulge > b.dent) {
          t += lobe * b.bulge * baseR * 0.38;
          t += lobe * lobe * b.bulge * baseR * 0.1;
          // Opposite rim tucks in slightly during a gulp.
          if (toward < 0) t += toward * toward * b.bulge * baseR * -0.1;
        } else if (b.dent > 0) {
          t -= lobe * b.dent * baseR * 0.36;
        }

        // Gulp squash along the contact axis (non-uniform rim targets).
        if (b.squash > 0) {
          t += alignAlong(ang, bulgeAng) * b.squash * baseR * -0.4;
          t += alignAlong(ang, bulgeAng + Math.PI / 2) * b.squash * baseR * 0.26;
        }

        b.targets[i] = t;
      }

      // Contact flatten: push rim inward on the facing side of each bump.
      for (const hit of contacts) {
        let dir = 0;
        let nx = hit.nx;
        let ny = hit.ny;
        if (hit.a === c.id) {
          dir = 1;
        } else if (hit.b === c.id) {
          dir = 1;
          nx = -nx;
          ny = -ny;
        } else continue;
        const contactAng = Math.atan2(ny, nx);
        const depth = hit.depth * dir;
        for (let i = 0; i < SEGMENTS; i++) {
          const ang = (i / SEGMENTS) * Math.PI * 2;
          const toward = Math.max(0, Math.cos(ang - contactAng));
          if (toward <= 0) continue;
          b.targets[i]! -= toward * toward * depth * 1.15;
        }
      }

      for (let s = 0; s < b.activeCount; s++) {
        const i = Math.round(s * stride) % SEGMENTS;
        const o = b.offsets[i]!;
        const target = b.targets[i]!;
        // Critically-damped-ish spring: snappy enough that a bite reads, not floaty.
        const force = (target - o) * SPRING_K - b.velocities[i]! * SPRING_DAMP;
        b.velocities[i]! += force * dt;
        b.velocities[i]! += Math.sin(performance.now() * 0.006 + i * 1.3 + c.id) * b.jiggle * 5 * dt;
        b.offsets[i]! += b.velocities[i]! * dt;
        // Soft blend toward target so large gulps settle visibly within ~2 frames.
        b.offsets[i]! += (target - b.offsets[i]!) * Math.min(1, dt * 10);
        // Clamp so chaos never goes full jelly.
        if (b.offsets[i]! > baseR * 0.5) b.offsets[i] = baseR * 0.5;
        if (b.offsets[i]! < -baseR * 0.45) b.offsets[i] = -baseR * 0.45;
      }

      // Fill inactive (strided) points by lerping neighbors so the outline stays smooth.
      if (b.activeCount < SEGMENTS) {
        for (let i = 0; i < SEGMENTS; i++) {
          if (i % stride === 0) continue;
          const i0 = Math.floor(i / stride) * stride;
          const i1 = (i0 + stride) % SEGMENTS;
          const f = (i - i0) / stride;
          b.offsets[i] = lerp(b.offsets[i0]!, b.offsets[i1]!, f);
        }
      }
    }
  }

  drawCell(ctx: CanvasRenderingContext2D, cell: CellDrawPose, showName: boolean, alpha = 1): void {
    const b = this.bodies.get(cell.id);
    const r = massToRadius(cell.displayMass);
    const color = CELL_PALETTE[cell.color % CELL_PALETTE.length] ?? CELL_PALETTE[0];
    const ink = mixHex(color, PAPER.ink, 0.42);
    const table = handTable(cell.id);
    const offsets = this.reducedMotion || !b ? null : b.offsets;
    const wobble = this.reducedMotion ? 0 : CELL_WOBBLE;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cell.x, cell.y);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    traceHand(ctx, r, table, offsets, 0, SEGMENTS, wobble);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(2.6, r * 0.07);
    ctx.stroke();

    const heavyFrom = (cell.id * 11) % SEGMENTS;
    traceHand(ctx, r, table, offsets, heavyFrom, Math.floor(SEGMENTS * 0.26), wobble);
    ctx.lineWidth = Math.max(4, r * 0.13);
    ctx.strokeStyle = shadeHex(color, 0.5);
    ctx.globalAlpha = alpha * 0.8;
    ctx.stroke();
    ctx.globalAlpha = alpha;

    if (r > 14) {
      ctx.strokeStyle = mixHex(color, '#ffffff', 0.6);
      ctx.lineWidth = Math.max(2, r * 0.055);
      ctx.globalAlpha = alpha * 0.85;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.7, Math.PI * 1.1, Math.PI * 1.36);
      ctx.stroke();
      if (r > 22) {
        const a = Math.PI * 1.44;
        ctx.beginPath();
        ctx.moveTo(Math.cos(a) * r * 0.58, Math.sin(a) * r * 0.58);
        ctx.lineTo(Math.cos(a + 0.16) * r * 0.8, Math.sin(a + 0.16) * r * 0.8);
        ctx.stroke();
      }
      ctx.globalAlpha = alpha;
    }

    if (showName && r > 12) {
      const { base, botTag } = splitBotLabel(cell.name);
      const nameSize = Math.max(11, Math.min(botTag ? 18 : 21, r * (botTag ? 0.34 : 0.38)));
      const tagSize = Math.max(9, nameSize * 0.7);
      const massSize = Math.max(10, Math.min(15, r * 0.27));
      const nameY = -massSize * 0.35;
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      const nameFont = (px: number) => `700 ${px}px ${FONT_STACK}`;

      if (botTag) {
        ctx.textAlign = 'left';
        ctx.font = nameFont(nameSize);
        const baseGap = ' ';
        const baseW = ctx.measureText(base + baseGap).width;
        ctx.font = nameFont(tagSize);
        const tagW = ctx.measureText(botTag).width;
        let x = -(baseW + tagW) / 2;

        ctx.font = nameFont(nameSize);
        drawLabel(ctx, base + baseGap, x, nameY, nameSize, '#ffffff');
        x += baseW;

        ctx.font = nameFont(tagSize);
        drawLabel(ctx, botTag, x, nameY, tagSize, 'rgba(255,255,255,0.8)');
      } else {
        ctx.textAlign = 'center';
        ctx.font = nameFont(nameSize);
        drawLabel(ctx, base, 0, nameY, nameSize, '#ffffff');
      }

      ctx.textAlign = 'center';
      ctx.font = `600 ${massSize}px ${FONT_STACK}`;
      drawLabel(ctx, String(Math.floor(cell.mass)), 0, nameSize * 0.55, massSize, '#ffffff');
    }

    ctx.restore();
  }
}

function alignAlong(ang: number, axis: number): number {
  return Math.cos(ang - axis);
}

function drawLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  size: number,
  fill: string,
): void {
  ctx.lineWidth = Math.max(2.5, size * 0.3);
  ctx.strokeStyle = 'rgba(43, 38, 34, 0.82)';
  ctx.strokeText(text, x, y);
  ctx.fillStyle = fill;
  ctx.fillText(text, x, y);
}
