import { CELL_PALETTE, PHYSICS, VIRUS } from '../config';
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
    if (pc) this.camera.follow(pc.x, pc.y, pc.mass, this.width, this.height);
    this.camera.update(dt);
    this.background.update(dt);
    this.jelly.sync(world.cells);
    this.jelly.update(world.cells, dt);
    this.particles.update(dt);
  }

  draw(world: World): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    this.background.draw(
      ctx,
      this.camera.x,
      this.camera.y,
      this.width,
      this.height,
      this.camera.zoom,
    );

    const zoom = this.camera.zoom;
    const halfW = this.width / zoom / 2;
    const halfH = this.height / zoom / 2;
    const left = this.camera.x - halfW - 40;
    const right = this.camera.x + halfW + 40;
    const top = this.camera.y - halfH - 40;
    const bottom = this.camera.y + halfH + 40;

    for (const f of world.food) {
      if (f.x < left || f.x > right || f.y < top || f.y > bottom) continue;
      const fr = Math.max(6.5, massToRadius(f.mass) * 1.35);
      ctx.beginPath();
      ctx.fillStyle = `hsl(${f.hue}, 72%, 46%)`;
      ctx.arc(f.x, f.y, fr, 0, Math.PI * 2);
      ctx.fill();
    }

    for (const e of world.ejectiles) {
      if (e.x < left || e.x > right || e.y < top || e.y > bottom) continue;
      const color = CELL_PALETTE[e.color % CELL_PALETTE.length] ?? '#3b82f6';
      const r = Math.max(PHYSICS.ejectVisualMinRadius, massToRadius(e.mass) * 1.45);
      const hex = color.replace('#', '');
      const cr = parseInt(hex.slice(0, 2), 16);
      const cg = parseInt(hex.slice(2, 4), 16);
      const cb = parseInt(hex.slice(4, 6), 16);
      ctx.beginPath();
      ctx.fillStyle = color;
      ctx.arc(e.x, e.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgb(${Math.round(cr * 0.62)},${Math.round(cg * 0.62)},${Math.round(cb * 0.62)})`;
      ctx.lineWidth = 2.5;
      ctx.stroke();
    }

    this.drawViruses(world, left, right, top, bottom);

    const cells = world.cells.slice().sort((a, b) => a.displayMass - b.displayMass);
    for (const c of cells) {
      const r = massToRadius(c.displayMass);
      if (c.x + r < left || c.x - r > right || c.y + r < top || c.y - r > bottom) continue;
      this.jelly.drawCell(ctx, c, true);
    }

    this.particles.draw(ctx);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  private drawViruses(
    world: World,
    left: number,
    right: number,
    top: number,
    bottom: number,
  ): void {
    const ctx = this.ctx;
    const r = massToRadius(VIRUS.mass);
    // Irregular thorn bush: dense bristles on a flat core (not a regular star)
    const bristles = 18;
    for (const v of world.viruses) {
      if (v.x + r < left || v.x - r > right || v.y + r < top || v.y - r > bottom) continue;
      const seed = (v.id * 1103515245 + 12345) >>> 0;

      ctx.beginPath();
      ctx.arc(v.x, v.y, r * 0.72, 0, Math.PI * 2);
      ctx.fillStyle = VIRUS.color;
      ctx.fill();
      ctx.strokeStyle = VIRUS.border;
      ctx.lineWidth = 3.5;
      ctx.stroke();

      for (let i = 0; i < bristles; i++) {
        const jitter = ((seed >> (i % 16)) & 15) / 15;
        const ang = (i / bristles) * Math.PI * 2 + jitter * 0.18;
        const tip = r * (1.05 + ((seed + i * 97) % 7) * 0.04);
        const base = r * 0.62;
        const half = 0.11 + ((seed + i) % 5) * 0.012;
        const tx = v.x + Math.cos(ang) * tip;
        const ty = v.y + Math.sin(ang) * tip;
        const bx1 = v.x + Math.cos(ang - half) * base;
        const by1 = v.y + Math.sin(ang - half) * base;
        const bx2 = v.x + Math.cos(ang + half) * base;
        const by2 = v.y + Math.sin(ang + half) * base;
        ctx.beginPath();
        ctx.moveTo(bx1, by1);
        ctx.lineTo(tx, ty);
        ctx.lineTo(bx2, by2);
        ctx.closePath();
        ctx.fillStyle = i % 3 === 0 ? VIRUS.border : VIRUS.color;
        ctx.fill();
        ctx.strokeStyle = VIRUS.border;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }

  worldFromPointer(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return this.camera.screenToWorld(
      clientX - rect.left,
      clientY - rect.top,
      this.width,
      this.height,
    );
  }
}
