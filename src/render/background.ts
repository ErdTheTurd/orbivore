import { COLORS, WORLD } from '../config';

/** Light arena with a thin grid — no glow, no vignette, no neon blobs. */
export class Background {
  setReducedMotion(_v: boolean): void {
    /* no animated backdrop */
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
  ): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = COLORS.arena;
    ctx.fillRect(0, 0, viewW, viewH);

    ctx.setTransform(zoom, 0, 0, zoom, viewW / 2 - camX * zoom, viewH / 2 - camY * zoom);

    const pad = 800;
    const left = camX - viewW / zoom / 2 - pad;
    const top = camY - viewH / zoom / 2 - pad;
    const right = camX + viewW / zoom / 2 + pad;
    const bottom = camY + viewH / zoom / 2 + pad;

    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1 / zoom;
    const step = 50;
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

    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 4;
    ctx.strokeRect(12, 12, WORLD.width - 24, WORLD.height - 24);
  }
}
