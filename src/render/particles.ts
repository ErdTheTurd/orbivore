/** Tiny crisp pop / hand-drawn crumb on eat — no sparkle storms. */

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
  kind: 'pop' | 'ring' | 'crumb';
  ang: number;
}

const POOL_SIZE = 400;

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
        color: '#333',
        kind: 'pop',
        ang: 0,
      });
    }
  }

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
  }

  private alloc(): Particle | null {
    for (const p of this.pool) if (!p.alive) return p;
    return null;
  }

  /** Kept for API compat — maps to a small pop. */
  spawnBurst(x: number, y: number, _colorIdx: number, count = 8, speed = 140): void {
    this.spawnPop(x, y, '#555555', count, speed);
  }

  spawnGulp(x: number, y: number, color: string, radius = 18): void {
    const n = this.reducedMotion ? 2 : 5;
    this.spawnCrumbs(x, y, color, n, 70 + radius * 0.9);
  }

  /** Hand-drawn crumb flecks in the prey's palette — capped, short-lived. */
  spawnCrumbs(x: number, y: number, color: string, count = 6, speed = 120): void {
    if (this.reducedMotion) {
      this.spawnPop(x, y, color, Math.min(3, count), speed * 0.6);
      return;
    }
    const n = Math.min(count, 8);
    for (let i = 0; i < n; i++) {
      const p = this.alloc();
      if (!p) break;
      const a = (Math.PI * 2 * i) / n + Math.random() * 0.35;
      const s = speed * (0.35 + Math.random() * 0.65);
      p.alive = true;
      p.x = x;
      p.y = y;
      p.vx = Math.cos(a) * s;
      p.vy = Math.sin(a) * s;
      p.life = 0;
      p.maxLife = 0.18 + Math.random() * 0.12;
      p.size = 2.2 + Math.random() * 3.2;
      p.color = color;
      p.kind = 'crumb';
      p.ang = a + Math.random() * 0.8;
    }
  }

  spawnEjectTrail(_x: number, _y: number, _color: string): void {
    /* flat ejectiles need no glitter trail */
  }

  private spawnPop(x: number, y: number, color: string, count: number, speed: number): void {
    for (let i = 0; i < count; i++) {
      const p = this.alloc();
      if (!p) break;
      const a = (Math.PI * 2 * i) / count + Math.random() * 0.2;
      const s = speed * (0.4 + Math.random() * 0.5);
      p.alive = true;
      p.x = x;
      p.y = y;
      p.vx = Math.cos(a) * s;
      p.vy = Math.sin(a) * s;
      p.life = 0;
      p.maxLife = 0.16 + Math.random() * 0.1;
      p.size = 2 + Math.random() * 2.5;
      p.color = color;
      p.kind = 'pop';
      p.ang = a;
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
      p.vx *= 0.9;
      p.vy *= 0.9;
    }
  }

  draw(ctx: CanvasRenderingContext2D): void {
    for (const p of this.pool) {
      if (!p.alive) continue;
      const t = p.life / p.maxLife;
      ctx.globalAlpha = 1 - t;
      if (p.kind === 'ring') {
        ctx.strokeStyle = p.color;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size + t * 16, 0, Math.PI * 2);
        ctx.stroke();
      } else if (p.kind === 'crumb') {
        // Short ink tick, not a glow spark.
        const len = p.size * (1 - t * 0.4);
        ctx.strokeStyle = p.color;
        ctx.lineWidth = Math.max(1.4, p.size * 0.35);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x - Math.cos(p.ang) * len, p.y - Math.sin(p.ang) * len);
        ctx.lineTo(p.x + Math.cos(p.ang) * len * 0.6, p.y + Math.sin(p.ang) * len * 0.6);
        ctx.stroke();
      } else {
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (1 - t * 0.5), 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }
}
