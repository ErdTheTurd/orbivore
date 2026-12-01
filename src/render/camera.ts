import { CAMERA, PLAYER } from '../config';
import { clamp } from '../math';

/** Critically-damped spring step (semi-implicit Euler with substeps). */
function springStep(
  pos: number,
  vel: number,
  target: number,
  freqHz: number,
  dt: number,
): { pos: number; vel: number } {
  const omega = Math.PI * 2 * freqHz;
  const maxH = 1 / 120;
  let x = pos;
  let v = vel;
  let remaining = dt;
  while (remaining > 1e-8) {
    const h = Math.min(maxH, remaining);
    const a = -(omega * omega) * (x - target) - 2 * omega * v;
    v += a * h;
    x += v * h;
    remaining -= h;
  }
  return { pos: x, vel: v };
}

export class Camera {
  x = 0;
  y = 0;
  zoom = 1;
  private vx = 0;
  private vy = 0;
  private vz = 0;
  private targetX = 0;
  private targetY = 0;
  private targetZoom = 1;
  private reducedMotion = false;

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
  }

  /**
   * Frame the player's pieces: mass-weighted centroid for position,
   * and zoom that fits the full AABB (plus mass-based view floor).
   */
  followPieces(
    cx: number,
    cy: number,
    mass: number,
    spanW: number,
    spanH: number,
    viewW: number,
    viewH: number,
  ): void {
    this.targetX = cx;
    this.targetY = cy;

    const massView = PLAYER.viewBase + Math.sqrt(Math.max(mass, 1)) * 38;
    const frameW = Math.max(spanW * CAMERA.framePad, 1);
    const frameH = Math.max(spanH * CAMERA.framePad, 1);
    const boundsZoom = Math.min(viewW / frameW, viewH / frameH);
    const massZoom = viewW / massView;
    this.targetZoom = clamp(Math.min(boundsZoom, massZoom), CAMERA.minZoom, CAMERA.maxZoom);
  }

  /** Simple follow used by the menu preview. */
  follow(cx: number, cy: number, mass: number, viewW: number, _viewH: number): void {
    this.targetX = cx;
    this.targetY = cy;
    const desiredView = PLAYER.viewBase + Math.sqrt(mass) * 38;
    this.targetZoom = clamp(viewW / desiredView, CAMERA.minZoom, CAMERA.maxZoom);
  }

  update(dt: number): void {
    if (this.reducedMotion) {
      this.x = this.targetX;
      this.y = this.targetY;
      this.zoom = this.targetZoom;
      this.vx = 0;
      this.vy = 0;
      this.vz = 0;
      return;
    }

    const sx = springStep(this.x, this.vx, this.targetX, CAMERA.followFreq, dt);
    this.x = sx.pos;
    this.vx = sx.vel;
    const sy = springStep(this.y, this.vy, this.targetY, CAMERA.followFreq, dt);
    this.y = sy.pos;
    this.vy = sy.vel;
    const sz = springStep(this.zoom, this.vz, this.targetZoom, CAMERA.zoomFreq, dt);
    this.zoom = sz.pos;
    this.vz = sz.vel;
  }

  snap(cx: number, cy: number, mass: number, viewW: number, viewH: number): void {
    this.follow(cx, cy, mass, viewW, viewH);
    this.x = this.targetX;
    this.y = this.targetY;
    this.zoom = this.targetZoom;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
  }

  apply(ctx: CanvasRenderingContext2D, viewW: number, viewH: number, dpr = 1): void {
    ctx.setTransform(
      this.zoom * dpr,
      0,
      0,
      this.zoom * dpr,
      dpr * (viewW / 2 - this.x * this.zoom),
      dpr * (viewH / 2 - this.y * this.zoom),
    );
  }

  screenToWorld(sx: number, sy: number, viewW: number, viewH: number): { x: number; y: number } {
    return {
      x: (sx - viewW / 2) / this.zoom + this.x,
      y: (sy - viewH / 2) / this.zoom + this.y,
    };
  }
}
