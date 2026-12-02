import { CELL_PALETTE, FONT_STACK, PAPER } from '../config';
import { angleOf, lerp } from '../math';
import { mixHex, shadeHex } from './color';
import { HAND_SEGMENTS, handTable, traceHand } from './hand';
import { splitBotLabel } from '../sim/names';
import type { CellState } from '../sim/types';
import { massToRadius } from '../sim/world';

/** Enough verts for smooth AA outlines without looking polygonal. */
const SEGMENTS = HAND_SEGMENTS;

/** Cell outlines wobble more than pellets so the hand-drawn edge reads at normal zoom. */
const CELL_WOBBLE = 2.1;

export interface JellyBody {
  cellId: number;
  offsets: Float32Array;
  velocities: Float32Array;
  stretch: number;
  jiggle: number;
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

/** Understated physical rim wobble — flat fill, darker same-hue border. */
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
          stretch: 0,
          jiggle: 0,
        });
      }
    }
    for (const id of [...this.bodies.keys()]) {
      if (!live.has(id)) this.bodies.delete(id);
    }
  }

  impulse(cellId: number, amount: number): void {
    const b = this.bodies.get(cellId);
    if (!b) return;
    b.jiggle = Math.min(0.9, b.jiggle + amount * 0.55);
    for (let i = 0; i < SEGMENTS; i++) {
      b.velocities[i]! += (Math.random() - 0.5) * amount * 18;
    }
  }

  update(cells: CellState[], dt: number): void {
    for (const c of cells) {
      const b = this.bodies.get(c.id);
      if (!b) continue;
      const speed = Math.hypot(c.vx, c.vy);
      const targetStretch = this.reducedMotion ? 0 : Math.min(0.12, speed / 1200);
      b.stretch = lerp(b.stretch, targetStretch, 1 - Math.pow(0.001, dt));
      b.jiggle = Math.max(0, b.jiggle - dt * 2.2);

      if (this.reducedMotion) {
        b.offsets.fill(0);
        b.velocities.fill(0);
        continue;
      }

      const heading = angleOf(c.vx, c.vy);
      const baseR = massToRadius(c.displayMass);
      for (let i = 0; i < SEGMENTS; i++) {
        const ang = (i / SEGMENTS) * Math.PI * 2;
        const align = Math.cos(ang - heading);
        const target = align * b.stretch * baseR * 0.35;
        const o = b.offsets[i]!;
        const force = (target - o) * 52 - b.velocities[i]! * 9;
        b.velocities[i]! += force * dt;
        b.velocities[i]! += Math.sin(performance.now() * 0.005 + i * 1.3 + c.id) * b.jiggle * 4 * dt;
        b.offsets[i]! += b.velocities[i]! * dt;
      }
    }
  }

  drawCell(ctx: CanvasRenderingContext2D, cell: CellDrawPose, showName: boolean, alpha = 1): void {
    const b = this.bodies.get(cell.id);
    const r = massToRadius(cell.displayMass);
    const color = CELL_PALETTE[cell.color % CELL_PALETTE.length] ?? CELL_PALETTE[0];
    const ink = mixHex(color, PAPER.ink, 0.42);
    const table = handTable(cell.id);
    const offsets = b ? b.offsets : null;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cell.x, cell.y);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    traceHand(ctx, r, table, offsets, 0, SEGMENTS, CELL_WOBBLE);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = Math.max(2.6, r * 0.07);
    ctx.stroke();

    // Heavier pen pressure over one stretch of the rim: varied line weight, no per-segment strokes.
    const heavyFrom = (cell.id * 11) % SEGMENTS;
    traceHand(ctx, r, table, offsets, heavyFrom, Math.floor(SEGMENTS * 0.26), CELL_WOBBLE);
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
