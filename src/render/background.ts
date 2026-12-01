import { COLORS, WORLD } from '../config';

/** Soft off-white arena with a shimmer-free screen-space grid. */
export class Background {
  private reducedMotion = false;

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
  }

  update(_dt: number): void {
    /* static */
  }

  draw(
    ctx: CanvasRenderingContext2D,
    camX: number,
    camY: number,
    viewW: number,
    viewH: number,
    zoom: number,
    dpr = 1,
  ): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    // Soft vertical wash — still flat, just not a dead slab
    const g = ctx.createLinearGradient(0, 0, 0, viewH);
    g.addColorStop(0, '#f5f6f3');
    g.addColorStop(0.55, COLORS.arena);
    g.addColorStop(1, '#eceee9');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, viewW, viewH);

    // Screen-space grid aligned to device pixels → no shimmer while panning/zooming
    const worldStep = 50;
    const screenStep = worldStep * zoom;
    if (screenStep >= 6) {
      const originX = viewW / 2 - camX * zoom;
      const originY = viewH / 2 - camY * zoom;
      // Fade lines slightly when zoomed so they stay soft, not harsh
      const fade = this.reducedMotion
        ? 1
        : Math.min(1, Math.max(0.35, (screenStep - 6) / 18));
      ctx.save();
      ctx.beginPath();
      ctx.strokeStyle = COLORS.grid;
      ctx.globalAlpha = fade;
      // Hairline in CSS pixels, snapped after DPR scale in caller; keep 1 CSS px
      ctx.lineWidth = Math.max(1, 1 / Math.max(dpr, 1));

      const x0 = originX % screenStep;
      const startX = x0 > 0 ? x0 - screenStep : x0;
      for (let x = startX; x <= viewW + screenStep; x += screenStep) {
        const sx = Math.round(x * dpr) / dpr;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, viewH);
      }
      const y0 = originY % screenStep;
      const startY = y0 > 0 ? y0 - screenStep : y0;
      for (let y = startY; y <= viewH + screenStep; y += screenStep) {
        const sy = Math.round(y * dpr) / dpr;
        ctx.moveTo(0, sy);
        ctx.lineTo(viewW, sy);
      }
      ctx.stroke();
      ctx.restore();
    }

    // World border in camera space
    ctx.setTransform(zoom, 0, 0, zoom, viewW / 2 - camX * zoom, viewH / 2 - camY * zoom);
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 4;
    ctx.strokeRect(12, 12, WORLD.width - 24, WORLD.height - 24);
  }
}
