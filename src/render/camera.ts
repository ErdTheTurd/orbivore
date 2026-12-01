import { PLAYER } from '../config';
import { lerp } from '../math';

export class Camera {
  x = 0;
  y = 0;
  zoom = 1;
  private targetX = 0;
  private targetY = 0;
  private targetZoom = 1;

  follow(cx: number, cy: number, mass: number, viewW: number, _viewH: number): void {
    this.targetX = cx;
    this.targetY = cy;
    const desiredView = PLAYER.viewBase + Math.sqrt(mass) * 38;
    this.targetZoom = viewW / desiredView;
    this.targetZoom = Math.max(0.28, Math.min(1.35, this.targetZoom));
  }

  update(dt: number): void {
    const k = 1 - Math.pow(0.0008, dt);
    this.x = lerp(this.x, this.targetX, k);
    this.y = lerp(this.y, this.targetY, k);
    this.zoom = lerp(this.zoom, this.targetZoom, 1 - Math.pow(0.002, dt));
  }

  snap(cx: number, cy: number, mass: number, viewW: number, viewH: number): void {
    this.follow(cx, cy, mass, viewW, viewH);
    this.x = this.targetX;
    this.y = this.targetY;
    this.zoom = this.targetZoom;
  }

  apply(ctx: CanvasRenderingContext2D, viewW: number, viewH: number): void {
    ctx.setTransform(this.zoom, 0, 0, this.zoom, viewW / 2 - this.x * this.zoom, viewH / 2 - this.y * this.zoom);
  }

  screenToWorld(sx: number, sy: number, viewW: number, viewH: number): { x: number; y: number } {
    return {
      x: (sx - viewW / 2) / this.zoom + this.x,
      y: (sy - viewH / 2) / this.zoom + this.y,
    };
  }
}
