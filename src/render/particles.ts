import { CELL_PALETTE } from '../config';

export interface Particle {
  alive: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  kind: 'spark' | 'gulp' | 'burst' | 'ring';
}

const POOL_SIZE = 900;

export class ParticlePool {
  private pool: Particle[] = [];
  private reducedMotion = false;

  constructor() {
    for (let i = 0; i < POOL_SIZE; i++) {
      this.pool.push({
        alive: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        life: 0,
        maxLife: 1,
        size: 2,
        color: '#fff',
        kind: 'spark',
      });
    }
  }

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
  }

  private alloc(): Particle | null {
    for (const p of this.pool) {
      if (!p.alive) return p;
    }
    return null;
  }

  spawnBurst(x: number, y: number, colorIdx: number, count = 24, speed = 220): void {
    if (this.reducedMotion) count = Math.min(count, 6);
    const color = CELL_PALETTE[colorIdx % CELL_PALETTE.length] ?? '#26d0ce';
    for (let i = 0; i < count; i++) {
      const p = this.alloc();
      if (!p) break;
      const a = (Math.PI * 2 * i) / count + Math.random() * 0.4;
      const s = speed * (0.35 + Math.random() * 0.9);
      p.alive = true;
      p.x = x;
      p.y = y;
      p.vx = Math.cos(a) * s;
      p.vy = Math.sin(a) * s;
      p.life = 0;
      p.maxLife = 0.45 + Math.random() * 0.55;
      p.size = 2 + Math.random() * 5;
      p.color = color;
      p.kind = 'burst';
    }
  }

  spawnGulp(x: number, y: number, color: string): void {
    const n = this.reducedMotion ? 4 : 12;
    for (let i = 0; i < n; i++) {
      const p = this.alloc();
      if (!p) break;
      const a = Math.random() * Math.PI * 2;
      const s = 40 + Math.random() * 120;
      p.alive = true;
      p.x = x;
      p.y = y;
      p.vx = Math.cos(a) * s;
      p.vy = Math.sin(a) * s;
      p.life = 0;
      p.maxLife = 0.28 + Math.random() * 0.25;
      p.size = 1.5 + Math.random() * 3.5;
      p.color = color;
      p.kind = 'gulp';
    }
    const ring = this.alloc();
    if (ring) {
      ring.alive = true;
      ring.x = x;
      ring.y = y;
      ring.vx = 0;
      ring.vy = 0;
      ring.life = 0;
      ring.maxLife = 0.35;
      ring.size = 8;
      ring.color = color;
      ring.kind = 'ring';
    }
  }

  update(dt: number): void {
    for (const p of this.pool) {
      if (!p.alive) continue;
      p.life += dt;
      if (p.life >= p.maxLife) {
        p.alive = false;
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.94;
      if (p.kind === 'burst') p.vy += 30 * dt;
    }
  }

  draw(ctx: CanvasRenderingContext2D): void {
    for (const p of this.pool) {
      if (!p.alive) continue;
      const t = p.life / p.maxLife;
      const alpha = 1 - t;
      ctx.globalAlpha = alpha;
      if (p.kind === 'ring') {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size + t * 28, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1 - t * 0.4), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
}
