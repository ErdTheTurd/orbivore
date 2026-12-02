import { CELL_PALETTE } from '../config';
import { angleOf, lerp } from '../math';
import { splitBotLabel } from '../sim/names';
import type { CellState } from '../sim/types';
import { massToRadius } from '../sim/world';

/** Enough verts for smooth AA outlines without looking polygonal. */
const SEGMENTS = 48;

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

function parseHex(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace('#', '');
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

function shade(hex: string, t: number): string {
  const { r, g, b } = parseHex(hex);
  return `rgb(${Math.round(r * t)},${Math.round(g * t)},${Math.round(b * t)})`;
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
    const color = CELL_PALETTE[cell.color % CELL_PALETTE.length] ?? '#3b82f6';
    const border = shade(color, 0.62);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cell.x, cell.y);

    ctx.beginPath();
    for (let i = 0; i <= SEGMENTS; i++) {
      const idx = i % SEGMENTS;
      const ang = (idx / SEGMENTS) * Math.PI * 2;
      const off = b ? b.offsets[idx]! : 0;
      const rr = r + off;
      const x = Math.cos(ang) * rr;
      const y = Math.sin(ang) * rr;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    // Crisp AA: round joins on the stroked rim
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = border;
    ctx.lineWidth = Math.max(3, r * 0.085);
    ctx.stroke();

    if (showName && r > 12) {
      const { base, botTag } = splitBotLabel(cell.name);
      // Slightly smaller base font when the [BOT] tag is present so the label still fits
      const nameSize = Math.max(10, Math.min(botTag ? 17 : 20, r * (botTag ? 0.34 : 0.38)));
      const tagSize = Math.max(8, nameSize * 0.72);
      const massSize = Math.max(9, Math.min(14, r * 0.26));
      const nameY = -massSize * 0.35;
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';

      if (botTag) {
        ctx.textAlign = 'left';
        ctx.font = `700 ${nameSize}px Outfit, system-ui, sans-serif`;
        const baseGap = ' ';
        const baseW = ctx.measureText(base + baseGap).width;
        ctx.font = `700 ${tagSize}px Outfit, system-ui, sans-serif`;
        const tagW = ctx.measureText(botTag).width;
        let x = -(baseW + tagW) / 2;

        ctx.font = `700 ${nameSize}px Outfit, system-ui, sans-serif`;
        ctx.lineWidth = Math.max(3, nameSize * 0.28);
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.strokeText(base + baseGap, x, nameY);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(base + baseGap, x, nameY);
        x += baseW;

        ctx.font = `700 ${tagSize}px Outfit, system-ui, sans-serif`;
        ctx.lineWidth = Math.max(2.5, tagSize * 0.28);
        ctx.strokeStyle = 'rgba(0,0,0,0.7)';
        ctx.strokeText(botTag, x, nameY);
        ctx.fillStyle = 'rgba(255,255,255,0.72)';
        ctx.fillText(botTag, x, nameY);
      } else {
        ctx.textAlign = 'center';
        ctx.font = `700 ${nameSize}px Outfit, system-ui, sans-serif`;
        ctx.lineWidth = Math.max(3, nameSize * 0.28);
        ctx.strokeStyle = 'rgba(0,0,0,0.75)';
        ctx.strokeText(base, 0, nameY);
        ctx.fillStyle = '#ffffff';
        ctx.fillText(base, 0, nameY);
      }

      ctx.textAlign = 'center';
      ctx.font = `600 ${massSize}px Outfit, system-ui, sans-serif`;
      ctx.lineWidth = Math.max(2.5, massSize * 0.26);
      ctx.strokeStyle = 'rgba(0,0,0,0.75)';
      ctx.strokeText(String(Math.floor(cell.mass)), 0, nameSize * 0.55);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(String(Math.floor(cell.mass)), 0, nameSize * 0.55);
    }

    ctx.restore();
  }
}
