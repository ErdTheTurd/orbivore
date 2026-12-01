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

  /**
   * Clears the full device-pixel canvas, paints the wash + grid in CSS space,
   * then leaves the context in world space (with DPR baked into the transform).
   */
  draw(
    ctx: CanvasRenderingContext2D,
    camX: number,
    camY: number,
    viewW: number,
    viewH: number,
    zoom: number,
    dpr = 1,
  ): void {
    // CRITICAL: clear in true device pixels. Filling only CSS-sized extents under
    // an identity transform leaves the rest of a HiDPI canvas uncleared → smear.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const g = ctx.createLinearGradient(0, 0, 0, ctx.canvas.height);
    g.addColorStop(0, '#f5f6f3');
    g.addColorStop(0.55, COLORS.arena);
    g.addColorStop(1, '#eceee9');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);

    // Screen-space grid in CSS pixels (DPR scale applied)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const worldStep = 50;
    const screenStep = worldStep * zoom;
    if (screenStep >= 6) {
      const originX = viewW / 2 - camX * zoom;
      const originY = viewH / 2 - camY * zoom;
      const fade = this.reducedMotion
        ? 1
        : Math.min(1, Math.max(0.35, (screenStep - 6) / 18));
      ctx.save();
      ctx.beginPath();
      ctx.strokeStyle = COLORS.grid;
      ctx.globalAlpha = fade;
      ctx.lineWidth = 1;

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

    // World border — DPR is part of the camera matrix so strokes stay crisp
    ctx.setTransform(
      zoom * dpr,
      0,
      0,
      zoom * dpr,
      dpr * (viewW / 2 - camX * zoom),
      dpr * (viewH / 2 - camY * zoom),
    );
    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 4;
    ctx.strokeRect(12, 12, WORLD.width - 24, WORLD.height - 24);
  }
}
