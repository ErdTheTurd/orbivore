import { Sfx } from './audio/sfx';
import { TICK_DT, TICK_HZ } from './config';
import { Controls } from './input/controls';
import { Renderer } from './render/renderer';
import type { SimEvent } from './sim/types';
import { World } from './sim/world';

export type GamePhase = 'menu' | 'playing' | 'dead';

export interface DeathStats {
  score: number;
  kills: number;
  timeAlive: number;
  peakMass: number;
}

export class Game {
  world: World | null = null;
  phase: GamePhase = 'menu';
  readonly renderer: Renderer;
  readonly controls: Controls;
  readonly sfx: Sfx;

  private accum = 0;
  private running = false;
  private lastTs = 0;
  private raf = 0;
  private onHud: (() => void) | null = null;
  private onDeath: ((stats: DeathStats) => void) | null = null;
  private peakMass = 0;
  private deathStats: DeathStats | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new Renderer(canvas);
    this.controls = new Controls(canvas);
    this.sfx = new Sfx();
    this.sfx.loadMutePref();
  }

  setHudCallback(fn: () => void): void {
    this.onHud = fn;
  }

  setDeathCallback(fn: (stats: DeathStats) => void): void {
    this.onDeath = fn;
  }

  setReducedMotion(v: boolean): void {
    this.renderer.setReducedMotion(v);
  }

  start(name: string): void {
    this.world = World.createFresh(name);
    this.phase = 'playing';
    this.peakMass = 0;
    this.deathStats = null;
    this.accum = 0;
    this.controls.enabled = true;

    const pc = this.world.playerCentroid();
    if (pc) {
      this.renderer.camera.snap(pc.x, pc.y, pc.mass, this.renderer.width, this.renderer.height);
    }
  }

  respawn(): void {
    if (!this.world) return;
    this.world.respawnPlayer();
    this.phase = 'playing';
    this.peakMass = 0;
    this.deathStats = null;
    this.controls.enabled = true;
    const pc = this.world.playerCentroid();
    if (pc) {
      this.renderer.camera.snap(pc.x, pc.y, pc.mass, this.renderer.width, this.renderer.height);
    }
  }

  returnToMenu(): void {
    this.phase = 'menu';
    this.controls.enabled = false;
    this.world = null;
  }

  beginLoop(): void {
    if (this.running) return;
    this.running = true;
    this.lastTs = performance.now();
    this.controls.attach();
    const frame = (ts: number) => {
      this.raf = requestAnimationFrame(frame);
      let dt = (ts - this.lastTs) / 1000;
      this.lastTs = ts;
      // Clamp spiral-of-death
      if (dt > 0.05) dt = 0.05;
      this.tick(dt);
    };
    this.raf = requestAnimationFrame(frame);
  }

  stopLoop(): void {
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.controls.detach();
  }

  private tick(dt: number): void {
    if (this.phase === 'playing' && this.world) {
      this.accum += dt;
      // Hard cap catch-up
      let steps = 0;
      while (this.accum >= TICK_DT && steps < TICK_HZ / 20) {
        const pc = this.world.playerCentroid();
        let aimX = pc?.x ?? 0;
        let aimY = pc?.y ?? 0;
        if (this.controls.hasPointer && !this.controls.joyActive) {
          const world = this.renderer.camera.screenToWorld(
            this.controls.pointerX,
            this.controls.pointerY,
            this.renderer.width,
            this.renderer.height,
          );
          aimX = world.x;
          aimY = world.y;
        }
        const intent = this.controls.sample(TICK_DT, pc?.x ?? 0, pc?.y ?? 0, aimX, aimY);
        const events = this.world.step(intent);
        this.handleEvents(events);
        this.accum -= TICK_DT;
        steps++;

        const now = this.world.playerCentroid();
        if (now) this.peakMass = Math.max(this.peakMass, now.mass);

        if (!this.world.isPlayerAlive()) {
          this.phase = 'dead';
          this.controls.enabled = false;
          const owner = this.world.playerOwner();
          this.deathStats = {
            score: Math.floor(this.peakMass),
            kills: owner?.kills ?? 0,
            timeAlive: owner?.timeAlive ?? 0,
            peakMass: this.peakMass,
          };
          if (this.deathStats) this.onDeath?.(this.deathStats);
          break;
        }
      }
      this.renderer.update(this.world, dt);
      this.renderer.draw(this.world);
      this.onHud?.();
    } else if (this.world) {
      // Keep drawing frozen-ish world on death
      this.renderer.update(this.world, dt);
      this.renderer.draw(this.world);
      this.onHud?.();
    } else {
      // Idle backdrop — empty-ish world preview? just clear via fake minimal draw
      const ctx = this.renderer.ctx;
      ctx.setTransform(this.renderer.dpr, 0, 0, this.renderer.dpr, 0, 0);
      this.renderer.background.update(dt);
      this.renderer.background.draw(
        ctx,
        this.renderer.camera.x || 2600,
        this.renderer.camera.y || 2600,
        this.renderer.width,
        this.renderer.height,
        0.55,
      );
    }
  }

  private handleEvents(events: SimEvent[]): void {
    for (const e of events) {
      switch (e.type) {
        case 'eatFood':
          this.sfx.gulp();
          this.renderer.particles.spawnGulp(e.eaterX, e.eaterY, '#b8fff6', e.eaterRadius);
          this.renderer.jelly.impulse(e.eaterId, 0.55);
          break;
        case 'eat':
          this.sfx.eat();
          this.renderer.particles.spawnBurst(e.x, e.y, 0, 34, 300);
          this.renderer.jelly.impulse(e.eaterId, 0.95);
          break;
        case 'split':
          this.sfx.split();
          this.renderer.jelly.impulse(e.parentId, 0.5);
          this.renderer.jelly.impulse(e.childId, 0.5);
          break;
        case 'eject':
          this.sfx.eject();
          this.renderer.particles.spawnEjectTrail(e.x, e.y, '#ff9a6b');
          break;
        case 'merge':
          this.sfx.merge();
          this.renderer.jelly.impulse(e.aId, 0.35);
          break;
        case 'death':
          if (this.world?.playerOwner()?.id === e.ownerId) {
            this.sfx.death();
            this.renderer.particles.spawnBurst(e.x, e.y, 4, 48, 340);
          } else {
            this.renderer.particles.spawnBurst(e.x, e.y, 2, 18, 200);
          }
          break;
      }
    }
  }

  getDeathStats(): DeathStats | null {
    return this.deathStats;
  }
}
