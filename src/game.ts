import { Sfx } from './audio/sfx';
import { TICK_DT, TICK_HZ } from './config';
import { Controls } from './input/controls';
import { Renderer } from './render/renderer';
import type { SimEvent } from './sim/types';
import { massToRadius, World } from './sim/world';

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
  private onToast: ((msg: string) => void) | null = null;
  private peakMass = 0;
  private deathStats: DeathStats | null = null;
  private reducedMotion = false;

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

  setToastCallback(fn: (msg: string) => void): void {
    this.onToast = fn;
  }

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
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

  /** Live arena under the flat menu card (bots only). */
  showMenuPreview(): void {
    this.phase = 'menu';
    this.controls.enabled = false;
    this.world = World.createFresh(' ');
    // Hide the placeholder player so the preview is just bots roaming
    this.world.cells = this.world.cells.filter((c) => !c.isPlayer);
    this.renderer.camera.snap(2600, 2600, 80, this.renderer.width || 1280, this.renderer.height || 720);
  }

  beginLoop(): void {
    if (this.running) return;
    this.running = true;
    this.lastTs = performance.now();
    this.controls.attach();
    const frame = (ts: number) => {
      this.raf = requestAnimationFrame(frame);
      // Always derive dt from the rAF timestamp — never from frame count
      const rawDt = (ts - this.lastTs) / 1000;
      this.lastTs = ts;
      this.renderer.recordFrame(rawDt);
      // Clamp spiral-of-death for simulation only
      this.tick(Math.min(rawDt, 0.05));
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
        let refR = 20;
        const pcs = this.world.playerCells();
        if (pcs.length) {
          refR = 0;
          for (const c of pcs) refR = Math.max(refR, massToRadius(c.mass));
        }
        const intent = this.controls.sample(
          TICK_DT,
          pc?.x ?? 0,
          pc?.y ?? 0,
          aimX,
          aimY,
          this.renderer.camera.zoom,
          refR,
        );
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
      // Interpolation alpha between the last completed tick and the next
      const alpha = this.reducedMotion ? 1 : Math.min(1, Math.max(0, this.accum / TICK_DT));
      this.renderer.setAlpha(alpha);
      this.renderer.update(this.world, dt);
      this.renderer.draw(this.world);
      this.onHud?.();
    } else if (this.phase === 'menu' && this.world) {
      // Advance bots under the menu card
      this.accum += dt;
      let steps = 0;
      while (this.accum >= TICK_DT && steps < 3) {
        this.world.step({ dirX: 0, dirY: 0, split: false, eject: false });
        this.accum -= TICK_DT;
        steps++;
      }
      const alpha = this.reducedMotion ? 1 : Math.min(1, Math.max(0, this.accum / TICK_DT));
      this.renderer.setAlpha(alpha);
      this.renderer.camera.follow(2600, 2600, 90, this.renderer.width, this.renderer.height);
      this.renderer.update(this.world, dt);
      this.renderer.draw(this.world);
    } else if (this.world) {
      this.renderer.setAlpha(1);
      this.renderer.update(this.world, dt);
      this.renderer.draw(this.world);
      this.onHud?.();
    } else {
      this.renderer.background.draw(
        this.renderer.ctx,
        2600,
        2600,
        this.renderer.width,
        this.renderer.height,
        0.5,
        this.renderer.dpr,
      );
    }
  }

  private handleEvents(events: SimEvent[]): void {
    for (const e of events) {
      switch (e.type) {
        case 'eatFood':
          this.sfx.gulp();
          this.renderer.particles.spawnGulp(e.eaterX, e.eaterY, '#444444', e.eaterRadius);
          this.renderer.jelly.impulse(e.eaterId, 0.35);
          break;
        case 'eat':
          this.sfx.eat();
          this.renderer.particles.spawnBurst(e.x, e.y, 0, 10, 160);
          this.renderer.jelly.impulse(e.eaterId, 0.55);
          break;
        case 'split':
          this.sfx.split();
          this.renderer.jelly.impulse(e.parentId, 0.35);
          this.renderer.jelly.impulse(e.childId, 0.35);
          break;
        case 'eject':
          this.sfx.eject();
          break;
        case 'merge':
          this.sfx.merge();
          this.renderer.jelly.impulse(e.aId, 0.25);
          this.renderer.spawnMergeGhost(
            e.fromX,
            e.fromY,
            e.toX,
            e.toY,
            e.fromMass,
            e.toMass,
            e.color,
          );
          break;
        case 'virusPop':
          this.sfx.split();
          this.renderer.particles.spawnBurst(e.x, e.y, 0, 12, 180);
          break;
        case 'splitDenied':
          this.onToast?.(e.reason === 'maxCells' ? 'Too many cells' : 'Need more mass to split');
          break;
        case 'ejectDenied':
          this.onToast?.('Need more mass to eject');
          break;
        case 'death':
          if (this.world?.playerOwner()?.id === e.ownerId) {
            this.sfx.death();
            this.renderer.particles.spawnBurst(e.x, e.y, 4, 14, 200);
          } else {
            this.renderer.particles.spawnBurst(e.x, e.y, 2, 8, 140);
          }
          break;
      }
    }
  }

  getDeathStats(): DeathStats | null {
    return this.deathStats;
  }
}
