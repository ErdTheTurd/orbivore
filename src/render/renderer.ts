import { CELL_PALETTE, FOOD, PHYSICS } from '../config';
import type { World } from '../sim/world';
import { massToRadius } from '../sim/world';
import { Background } from './background';
import { Camera } from './camera';
import { JellySystem } from './jelly';
import { ParticlePool } from './particles';

export class Renderer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  readonly camera = new Camera();
  readonly particles = new ParticlePool();
  readonly jelly = new JellySystem();
  readonly background = new Background();

  width = 0;
  height = 0;
  dpr = 1;
  fps = 60;
  private frames = 0;
  private fpsAccum = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
    if (!ctx) throw new Error('Canvas2D unavailable');
    this.ctx = ctx;
  }

  setReducedMotion(v: boolean): void {
    this.particles.setReducedMotion(v);
    this.jelly.setReducedMotion(v);
    this.background.setReducedMotion(v);
  }

  resize(cssW: number, cssH: number): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = cssW;
    this.height = cssH;
    this.canvas.width = Math.floor(cssW * this.dpr);
    this.canvas.height = Math.floor(cssH * this.dpr);
    this.canvas.style.width = `${cssW}px`;
    this.canvas.style.height = `${cssH}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  update(world: World, dt: number): void {
    this.frames++;
    this.fpsAccum += dt;
    if (this.fpsAccum >= 0.5) {
      this.fps = this.frames / this.fpsAccum;
      this.frames = 0;
      this.fpsAccum = 0;
    }

    const pc = world.playerCentroid();
    if (pc) {
      this.camera.follow(pc.x, pc.y, pc.mass, this.width, this.height);
    }
    this.camera.update(dt);
    this.background.update(dt);
    this.jelly.sync(world.cells);
    this.jelly.update(world.cells, dt);
    this.particles.update(dt);
  }

  draw(world: World): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.background.draw(ctx, this.camera.x, this.camera.y, this.width, this.height, this.camera.zoom);

    // Food — culled
    const zoom = this.camera.zoom;
    const halfW = this.width / zoom / 2;
    const halfH = this.height / zoom / 2;
    const left = this.camera.x - halfW - 40;
    const right = this.camera.x + halfW + 40;
    const top = this.camera.y - halfH - 40;
    const bottom = this.camera.y + halfH + 40;

    const fr = massToRadius(FOOD.mass) * 0.95;
    for (const f of world.food) {
      if (f.x < left || f.x > right || f.y < top || f.y > bottom) continue;
      ctx.beginPath();
      ctx.fillStyle = `hsla(${f.hue}, 72%, 64%, 0.22)`;
      ctx.arc(f.x, f.y, fr * 1.85, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.fillStyle = `hsla(${f.hue}, 78%, 66%, 0.95)`;
      ctx.arc(f.x, f.y, fr, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const e of world.ejectiles) {
      if (e.x < left || e.x > right || e.y < top || e.y > bottom) continue;
      const color = CELL_PALETTE[e.color % CELL_PALETTE.length] ?? '#26d0ce';
      const r = Math.max(PHYSICS.ejectVisualMinRadius, massToRadius(e.mass) * 1.35);
      const glow = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, r * 2.1);
      glow.addColorStop(0, color);
      glow.addColorStop(0.45, color);
      glow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.globalAlpha = 0.55;
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(e.x, e.y, r * 2.1, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.arc(e.x, e.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.beginPath();
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.arc(e.x - r * 0.25, e.y - r * 0.28, r * 0.35, 0, Math.PI * 2);
      ctx.fill();
    }

    // Cells sorted small → large so big ones draw on top
    const cells = world.cells.slice().sort((a, b) => a.displayMass - b.displayMass);
    for (const c of cells) {
      const r = massToRadius(c.displayMass);
      if (c.x + r < left || c.x - r > right || c.y + r < top || c.y - r > bottom) continue;
      this.jelly.drawCell(ctx, c, true);
    }

    this.particles.draw(ctx);

    // Reset for UI overlay callers
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  worldFromPointer(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return this.camera.screenToWorld(sx, sy, this.width, this.height);
  }
}
