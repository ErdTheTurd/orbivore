import { CELL_PALETTE } from '../config';
import { angleOf, lerp } from '../math';
import type { CellState } from '../sim/types';
import { massToRadius } from '../sim/world';

const SEGMENTS = 28;

export interface JellyBody {
  cellId: number;
  offsets: Float32Array;
  velocities: Float32Array;
  stretch: number;
  jiggle: number;
}

/** Soft-body rim simulation per cell — pooled and reused. */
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
    b.jiggle = Math.min(1.8, b.jiggle + amount);
    for (let i = 0; i < SEGMENTS; i++) {
      b.velocities[i]! += (Math.random() - 0.5) * amount * 40;
    }
  }

  update(cells: CellState[], dt: number): void {
    for (const c of cells) {
      const b = this.bodies.get(c.id);
      if (!b) continue;
      const speed = Math.hypot(c.vx, c.vy);
      const targetStretch = this.reducedMotion ? 0 : Math.min(0.42, speed / 620);
      b.stretch = lerp(b.stretch, targetStretch, 1 - Math.pow(0.001, dt));
      b.jiggle = Math.max(0, b.jiggle - dt * 1.35);

      if (this.reducedMotion) {
        b.offsets.fill(0);
        b.velocities.fill(0);
        continue;
      }

      const heading = angleOf(c.vx, c.vy);
      for (let i = 0; i < SEGMENTS; i++) {
        const ang = (i / SEGMENTS) * Math.PI * 2;
        // Stretch along velocity: front pushes out, sides pull in
        const align = Math.cos(ang - heading);
        const target = align * b.stretch * massToRadius(c.displayMass) * 0.72;
        // Spring toward target + noise jiggle
        const o = b.offsets[i]!;
        const force = (target - o) * 38 - b.velocities[i]! * 6.5;
        b.velocities[i]! += force * dt;
        // Continuous micro wobble
        b.velocities[i]! += Math.sin(performance.now() * 0.008 + i * 1.7 + c.id) * b.jiggle * 12 * dt;
        b.offsets[i]! += b.velocities[i]! * dt;
      }
    }
  }

  drawCell(
    ctx: CanvasRenderingContext2D,
    cell: CellState,
    showName: boolean,
    alpha = 1,
  ): void {
    const b = this.bodies.get(cell.id);
    const r = massToRadius(cell.displayMass);
    const color = CELL_PALETTE[cell.color % CELL_PALETTE.length] ?? '#26d0ce';

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cell.x, cell.y);

    // Soft glow
    const glow = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 1.35);
    glow.addColorStop(0, hexAlpha(color, 0.35));
    glow.addColorStop(0.55, hexAlpha(color, 0.12));
    glow.addColorStop(1, hexAlpha(color, 0));
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.35, 0, Math.PI * 2);
    ctx.fill();

    // Jelly path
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

    const body = ctx.createRadialGradient(-r * 0.25, -r * 0.3, r * 0.1, 0, 0, r);
    body.addColorStop(0, mixWhite(color, 0.45));
    body.addColorStop(0.45, color);
    body.addColorStop(1, shade(color, 0.72));
    ctx.fillStyle = body;
    ctx.fill();

    // Rim
    ctx.strokeStyle = hexAlpha('#ffffff', 0.22);
    ctx.lineWidth = Math.max(1.5, r * 0.045);
    ctx.stroke();

    // Specular
    ctx.beginPath();
    ctx.ellipse(-r * 0.28, -r * 0.32, r * 0.28, r * 0.16, -0.5, 0, Math.PI * 2);
    ctx.fillStyle = hexAlpha('#ffffff', 0.28);
    ctx.fill();

    // Inner pupil-ish core for character
    ctx.beginPath();
    ctx.arc(r * 0.12, r * 0.05, Math.max(2.5, r * 0.14), 0, Math.PI * 2);
    ctx.fillStyle = hexAlpha('#071018', 0.22);
    ctx.fill();

    if (showName && r > 14) {
      ctx.fillStyle = hexAlpha('#e8f4f8', 0.92);
      ctx.font = `600 ${Math.max(11, Math.min(22, r * 0.42))}px Outfit, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = Math.max(2, r * 0.06);
      ctx.strokeStyle = hexAlpha('#071018', 0.45);
      ctx.strokeText(cell.name, 0, 0);
      ctx.fillText(cell.name, 0, 0);
    }

    ctx.restore();
  }
}

function hexAlpha(hex: string, a: number): string {
  const { r, g, b } = parseHex(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function parseHex(hex: string): { r: number; g: number; b: number } {
  const h = hex.replace('#', '');
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

function mixWhite(hex: string, t: number): string {
  const { r, g, b } = parseHex(hex);
  return `rgb(${Math.round(lerp(r, 255, t))},${Math.round(lerp(g, 255, t))},${Math.round(lerp(b, 255, t))})`;
}

function shade(hex: string, t: number): string {
  const { r, g, b } = parseHex(hex);
  return `rgb(${Math.round(r * t)},${Math.round(g * t)},${Math.round(b * t)})`;
}
