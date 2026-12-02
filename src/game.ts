import { Sfx } from './audio/sfx';
import { TICK_DT, TICK_HZ } from './config';
import { Controls } from './input/controls';
import { botTargetFor, NET } from './net/config';
import { EVENT_KIND, type EventTuple } from './net/protocol';
import { OnlineSession } from './net/session';
import { Renderer } from './render/renderer';
import type { SimEvent } from './sim/types';
import { IDLE_INTENT, massToRadius, World, type InputIntent } from './sim/world';

export type GamePhase = 'menu' | 'playing' | 'dead';

export interface DeathStats {
  score: number;
  kills: number;
  timeAlive: number;
  peakMass: number;
}

export interface RoomInfo {
  room: number;
  players: number;
  hosting: boolean;
}

const ROOM_READY_TIMEOUT_MS = 5000;
const RESPAWN_RESEND_MS = 1000;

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

  private session: OnlineSession | null = null;
  private hosting = false;
  private nick = '';
  private hostTicks = 0;
  private pendingRespawn = false;
  private respawnSentAt = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new Renderer(canvas);
    this.controls = new Controls(canvas);
    this.sfx = new Sfx();
    this.sfx.loadMutePref();
  }

  get online(): boolean {
    return this.session !== null;
  }

  roomInfo(): RoomInfo | null {
    const s = this.session;
    if (!s || !s.roomIndex) return null;
    return { room: s.roomIndex, players: s.playerCount, hosting: s.isHost };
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
    this.dropSession();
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

  /** Joins a Realtime room. Rejects when the room cannot be reached, so the caller can fall back to solo. */
  async startOnline(name: string): Promise<void> {
    this.dropSession();
    this.world = null;
    this.nick = name;
    const session = new OnlineSession({ onPresence: () => this.handlePresence() });
    this.session = session;
    try {
      await session.join(name);
      await this.waitForRoom(session);
    } catch (err) {
      this.dropSession();
      throw err;
    }
    this.phase = 'playing';
    this.peakMass = 0;
    this.deathStats = null;
    this.accum = 0;
    this.controls.enabled = true;
  }

  respawn(): void {
    const s = this.session;
    if (s && !this.hosting) {
      this.pendingRespawn = true;
      this.respawnSentAt = performance.now();
      s.sendAction('respawn');
    } else if (this.world) {
      this.world.respawnPlayer();
    } else {
      return;
    }
    this.phase = 'playing';
    this.peakMass = 0;
    this.deathStats = null;
    this.controls.enabled = true;
    const pc = this.world?.playerCentroid();
    if (pc) {
      this.renderer.camera.snap(pc.x, pc.y, pc.mass, this.renderer.width, this.renderer.height);
    }
  }

  returnToMenu(): void {
    this.dropSession();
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
    if (this.session) {
      this.tickOnline(dt);
      return;
    }
    if (this.phase === 'playing' && this.world) {
      this.accum += dt;
      // Hard cap catch-up
      let steps = 0;
      while (this.accum >= TICK_DT && steps < TICK_HZ / 20) {
        const intent = this.sampleIntent(this.world, TICK_DT);
        const events = this.world.step(new Map([[this.world.localOwnerId, intent]]));
        this.handleEvents(events);
        this.accum -= TICK_DT;
        steps++;

        this.trackPeak(this.world);
        if (!this.world.isPlayerAlive()) {
          const owner = this.world.playerOwner();
          this.endRound(owner?.kills ?? 0, owner?.timeAlive ?? 0);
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
        this.world.step(new Map());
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
      this.drawBackground();
    }
  }

  private drawBackground(): void {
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

  private sampleIntent(world: World | null, dt: number): InputIntent {
    const pc = world?.playerCentroid() ?? null;
    let aimX = pc?.x ?? 0;
    let aimY = pc?.y ?? 0;
    if (this.controls.hasPointer && !this.controls.joyActive) {
      const target = this.renderer.camera.screenToWorld(
        this.controls.pointerX,
        this.controls.pointerY,
        this.renderer.width,
        this.renderer.height,
      );
      aimX = target.x;
      aimY = target.y;
    }
    let refR = 20;
    if (world) {
      const pcs = world.playerCells();
      if (pcs.length) {
        refR = 0;
        for (const c of pcs) refR = Math.max(refR, massToRadius(c.mass));
      }
    }
    return this.controls.sample(
      dt,
      pc?.x ?? 0,
      pc?.y ?? 0,
      aimX,
      aimY,
      this.renderer.camera.zoom,
      refR,
    );
  }

  private trackPeak(world: World): void {
    const now = world.playerCentroid();
    if (now) this.peakMass = Math.max(this.peakMass, now.mass);
  }

  private endRound(kills: number, timeAlive: number): void {
    this.phase = 'dead';
    this.controls.enabled = false;
    this.deathStats = {
      score: Math.floor(this.peakMass),
      kills,
      timeAlive,
      peakMass: this.peakMass,
    };
    this.onDeath?.(this.deathStats);
  }

  private dropSession(): void {
    const s = this.session;
    this.session = null;
    this.hosting = false;
    this.pendingRespawn = false;
    if (s) void s.leave().catch(() => undefined);
  }

  private async waitForRoom(session: OnlineSession): Promise<void> {
    const deadline = performance.now() + ROOM_READY_TIMEOUT_MS;
    while (this.session === session && !this.roomReady(session)) {
      if (performance.now() > deadline) throw new Error('Room did not sync');
      await new Promise((res) => window.setTimeout(res, 50));
    }
    if (this.session !== session) throw new Error('Online join cancelled');
  }

  private roomReady(session: OnlineSession): boolean {
    if (session.isHost) return !!this.world;
    return session.mirror.localOwnerId() !== undefined;
  }

  private handlePresence(): void {
    const s = this.session;
    if (!s) return;
    if (s.isHost) {
      if (!this.hosting) this.becomeHost();
      else this.reconcileHumans();
    } else if (this.hosting) {
      this.hosting = false;
      this.world = null;
    }
  }

  /** Takes over the simulation from the last snapshot, or starts a fresh room when no snapshot was seen. */
  private becomeHost(): void {
    const s = this.session;
    if (!s) return;
    const mirror = s.mirror;
    let world: World;
    if (mirror.hasSnapshot()) {
      world = mirror.buildHostWorld();
    } else {
      world = World.createFresh(this.nick);
      const own = world.playerOwner();
      if (own) own.sid = s.sid;
    }
    this.world = world;
    this.hosting = true;
    this.hostTicks = 0;
    this.reconcileHumans();
    s.requestFullSync();
  }

  /** Host: keeps one human owner per present session and sizes the bot population to match. */
  private reconcileHumans(): void {
    const s = this.session;
    const world = this.world;
    if (!s || !world) return;
    const present = s.presence();
    let changed = false;
    for (const o of [...world.owners]) {
      if (o.sid && !present.has(o.sid)) {
        world.removeOwner(o.id);
        changed = true;
      }
    }
    for (const meta of present.values()) {
      if (world.owners.some((o) => o.sid === meta.sid)) continue;
      const owner = world.addHuman(meta.name, meta.sid);
      world.respawnOwner(owner.id);
      changed = true;
    }
    const self = world.owners.find((o) => o.sid === s.sid);
    if (self) world.setLocalOwner(self.id);
    world.botTarget = botTargetFor(world.humanCount());
    if (changed) s.requestFullSync();
  }

  private tickOnline(dt: number): void {
    const s = this.session;
    if (!s) return;
    if (this.hosting && this.world) this.tickHost(s, this.world, dt);
    else this.tickClient(s, dt);
  }

  private tickHost(s: OnlineSession, world: World, dt: number): void {
    this.accum += dt;
    let steps = 0;
    while (this.accum >= TICK_DT && steps < TICK_HZ / 20) {
      const events = world.step(this.hostIntents(s, world));
      this.hostTicks++;
      this.handleEvents(events);
      s.recordEvents(events);
      this.applyRespawns(s, world);
      if (this.hostTicks % NET.ticksPerSnapshot === 0) s.broadcastSnapshot(world, performance.now());
      this.accum -= TICK_DT;
      steps++;

      this.trackPeak(world);
      if (this.phase === 'playing' && !world.isPlayerAlive()) {
        const owner = world.playerOwner();
        this.endRound(owner?.kills ?? 0, owner?.timeAlive ?? 0);
        break;
      }
    }
    const alpha = this.reducedMotion ? 1 : Math.min(1, Math.max(0, this.accum / TICK_DT));
    this.renderer.setAlpha(alpha);
    this.renderer.update(world, dt);
    this.renderer.draw(world);
    this.onHud?.();
  }

  private hostIntents(s: OnlineSession, world: World): Map<number, InputIntent> {
    const bySid = new Map<string, number>();
    for (const o of world.owners) if (o.sid && o.sid !== s.sid) bySid.set(o.sid, o.id);
    const intents = s.hostIntents(bySid, performance.now());
    intents.set(world.localOwnerId, this.phase === 'playing' ? this.sampleIntent(world, TICK_DT) : IDLE_INTENT);
    return intents;
  }

  private applyRespawns(s: OnlineSession, world: World): void {
    for (const sid of s.drainRespawns()) {
      const owner = world.owners.find((o) => o.sid === sid);
      if (owner && !world.cells.some((c) => c.ownerId === owner.id)) world.respawnOwner(owner.id);
    }
  }

  private tickClient(s: OnlineSession, dt: number): void {
    const now = performance.now();
    const intent = this.controls.enabled ? this.sampleIntent(this.world, dt) : IDLE_INTENT;
    if (intent.split) this.sfx.split();
    if (intent.eject) this.sfx.eject();
    s.sendIntent(intent);

    const display = s.mirror.buildDisplay(now, dt, intent.dirX, intent.dirY);
    this.handleTupleEvents(s.mirror.drainEvents(), s.mirror.localOwnerId() ?? -1);

    const me = s.mirror.localRoster();
    if (me) {
      if (me.alive) this.pendingRespawn = false;
      else if (this.phase === 'playing' && !this.pendingRespawn) this.endRound(me.kills, me.timeAlive);
    }
    if (this.pendingRespawn && now - this.respawnSentAt > RESPAWN_RESEND_MS) {
      s.sendAction('respawn');
      this.respawnSentAt = now;
    }

    if (!display) {
      this.drawBackground();
      return;
    }
    this.world = display;
    this.trackPeak(display);
    this.renderer.setAlpha(1);
    this.renderer.update(display, dt);
    this.renderer.draw(display);
    this.onHud?.();
  }

  private handleTupleEvents(tuples: EventTuple[], local: number): void {
    for (const [kind, x, y, ownerId] of tuples) {
      const mine = ownerId === local;
      if (kind === EVENT_KIND.eat) {
        if (mine) this.sfx.eat();
        this.renderer.particles.spawnBurst(x, y, 0, 10, 160);
      } else if (kind === EVENT_KIND.virusPop) {
        if (mine) this.sfx.split();
        this.renderer.particles.spawnBurst(x, y, 0, 12, 180);
      } else if (kind === EVENT_KIND.death) {
        if (mine) {
          this.sfx.death();
          this.renderer.particles.spawnBurst(x, y, 4, 14, 200);
        } else {
          this.renderer.particles.spawnBurst(x, y, 2, 8, 140);
        }
      }
    }
  }

  private handleEvents(events: SimEvent[]): void {
    const world = this.world;
    const local = world?.localOwnerId ?? -1;
    const online = this.online;
    const audible = (ownerId: number) => !online || ownerId === local;
    for (const e of events) {
      switch (e.type) {
        case 'eatFood': {
          const mine = !online || !!world?.cells.some((c) => c.id === e.eaterId && c.ownerId === local);
          if (mine) this.sfx.gulp();
          this.renderer.particles.spawnGulp(e.eaterX, e.eaterY, '#444444', e.eaterRadius);
          this.renderer.jelly.impulse(e.eaterId, 0.35);
          break;
        }
        case 'eat':
          if (audible(e.eaterOwnerId)) this.sfx.eat();
          this.renderer.particles.spawnBurst(e.x, e.y, 0, 10, 160);
          this.renderer.jelly.impulse(e.eaterId, 0.55);
          break;
        case 'split':
          if (audible(e.ownerId)) this.sfx.split();
          this.renderer.jelly.impulse(e.parentId, 0.35);
          this.renderer.jelly.impulse(e.childId, 0.35);
          break;
        case 'eject':
          if (audible(e.ownerId)) this.sfx.eject();
          break;
        case 'merge':
          if (audible(e.ownerId)) this.sfx.merge();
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
          if (audible(e.ownerId)) this.sfx.split();
          this.renderer.particles.spawnBurst(e.x, e.y, 0, 12, 180);
          break;
        case 'splitDenied':
          if (e.ownerId === local) this.onToast?.(e.reason === 'maxCells' ? 'Too many cells' : 'Need more mass to split');
          break;
        case 'ejectDenied':
          if (e.ownerId === local) this.onToast?.('Need more mass to eject');
          break;
        case 'death':
          if (world?.playerOwner()?.id === e.ownerId) {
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
