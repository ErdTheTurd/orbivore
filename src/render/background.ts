import { COLORS, WORLD } from '../config';

/** Subtle drifting bioluminescent field — distinct from generic flat fills. */
export class Background {
  private t = 0;
  private reducedMotion = false;
  private readonly blobs: { x: number; y: number; r: number; phase: number; hue: number }[] = [];

  constructor() {
    for (let i = 0; i < 18; i++) {
      this.blobs.push({
        x: Math.random() * WORLD.width,
        y: Math.random() * WORLD.height,
        r: 180 + Math.random() * 420,
        phase: Math.random() * Math.PI * 2,
        hue: 165 + Math.random() * 55,
      });
    }
  }

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
  }

  update(dt: number): void {
    if (!this.reducedMotion) this.t += dt;
  }

  draw(
    ctx: CanvasRenderingContext2D,
    camX: number,
    camY: number,
    viewW: number,
    viewH: number,
    zoom: number,
  ): void {
    // Fill in screen space
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const g = ctx.createLinearGradient(0, 0, viewW, viewH);
    g.addColorStop(0, COLORS.bgDeep);
    g.addColorStop(0.55, COLORS.bgMid);
    g.addColorStop(1, '#122a38');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, viewW, viewH);

    // Soft vignette
    const vig = ctx.createRadialGradient(
      viewW * 0.5,
      viewH * 0.45,
      Math.min(viewW, viewH) * 0.15,
      viewW * 0.5,
      viewH * 0.5,
      Math.max(viewW, viewH) * 0.72,
    );
    vig.addColorStop(0, 'rgba(0,0,0,0)');
    vig.addColorStop(1, 'rgba(2,8,14,0.55)');
    ctx.fillStyle = vig;
    ctx.fillRect(0, 0, viewW, viewH);

    // World-space grid + blobs
    ctx.setTransform(zoom, 0, 0, zoom, viewW / 2 - camX * zoom, viewH / 2 - camY * zoom);

    const pad = 800;
    const left = camX - viewW / zoom / 2 - pad;
    const top = camY - viewH / zoom / 2 - pad;
    const right = camX + viewW / zoom / 2 + pad;
    const bottom = camY + viewH / zoom / 2 + pad;

    for (const b of this.blobs) {
      if (b.x + b.r < left || b.x - b.r > right || b.y + b.r < top || b.y - b.r > bottom) continue;
      const pulse = this.reducedMotion ? 1 : 0.85 + 0.15 * Math.sin(this.t * 0.35 + b.phase);
      const grd = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r * pulse);
      grd.addColorStop(0, `hsla(${b.hue}, 55%, 45%, 0.10)`);
      grd.addColorStop(0.55, `hsla(${b.hue}, 50%, 35%, 0.04)`);
      grd.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grd;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r * pulse, 0, Math.PI * 2);
      ctx.fill();
    }

    // Sparse grid
    ctx.strokeStyle = 'rgba(120, 170, 190, 0.05)';
    ctx.lineWidth = 1 / zoom;
    const step = 140;
    const x0 = Math.floor(left / step) * step;
    const y0 = Math.floor(top / step) * step;
    ctx.beginPath();
    for (let x = x0; x <= right; x += step) {
      ctx.moveTo(x, top);
      ctx.lineTo(x, bottom);
    }
    for (let y = y0; y <= bottom; y += step) {
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
    }
    ctx.stroke();

    // Arena border
    ctx.strokeStyle = 'rgba(38, 208, 206, 0.28)';
    ctx.lineWidth = 6;
    ctx.strokeRect(20, 20, WORLD.width - 40, WORLD.height - 40);
  }
}
