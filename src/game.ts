import { Sfx } from './audio/sfx';
import { PAPER, TICK_DT, TICK_HZ, WORLD, type GameMode, type TeamId } from './config';
import { Controls } from './input/controls';
import { botTargetFor, LOBBY_REBROADCAST_MS, NET, ROOM_CAPACITY } from './net/config';
import { EVENT_KIND, type EventTuple, type LobbyMsg } from './net/protocol';
import { OnlineSession, type LoadoutClaim } from './net/session';
import { Renderer } from './render/renderer';
import { POWER_SLOT_COUNT, type PowerId } from './shop/catalog';
import { isPowerId, MATCH_CHARGE_CAP, powerFromCode } from './shop/runtime';
import type { OwnerPowers, OwnerState, SimEvent } from './sim/types';
import { IDLE_INTENT, massToRadius, World, type InputIntent } from './sim/world';

export type GamePhase = 'menu' | 'lobby' | 'playing' | 'dead';

export interface DeathStats {
  score: number;
  kills: number;
  timeAlive: number;
  peakMass: number;
  /** 1-based placement among living owners at the moment of death. */
  rank: number;
}

const POWER_FX_COLOR: Record<PowerId, string> = {
  dash: PAPER.vermilion,
  magnet: PAPER.cornflower,
  shield: PAPER.teal,
  headstart: PAPER.ochre,
  ghost: PAPER.inkSoft,
  gulp: PAPER.ochre,
  rewind: PAPER.cornflower,
};

export interface RoomInfo {
  room: number;
  players: number;
  hosting: boolean;
}

export interface LobbyInfo {
  room: number;
  players: { sid: string; name: string; you: boolean; team: TeamId | null }[];
  startsAt: number;
  remainingMs: number;
  capacity: number;
  mode: GameMode;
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
  private onLobby: ((info: LobbyInfo | null) => void) | null = null;
  private peakMass = 0;
  /** Mass on the last tick the player was alive; used for death placement. */
  private massAtDeath = 0;
  private deathStats: DeathStats | null = null;
  private reducedMotion = false;
  /** Delay the death overlay so the self-swallow FX can finish. */
  private pendingDeath: { kills: number; timeAlive: number; at: number } | null = null;

  private session: OnlineSession | null = null;
  private hosting = false;
  private hostTicks = 0;
  private pendingRespawn = false;
  private respawnSentAt = 0;
  private lastLobbyBroadcastAt = 0;
  /** Menu selection: Individual (ffa) or Team. */
  mode: GameMode = 'ffa';

  /** Supplies the wallet's match loadout (ids + charges per slot) when a match begins. */
  private loadoutSource: (() => LoadoutClaim) | null = null;
  private onPowerSpent: ((id: PowerId) => void) | null = null;
  /** Charges the local owner still holds per slot, so host-side spends map to wallet spends. */
  private chargeTrack: LoadoutClaim | null = null;
  /** Host: owner ids whose claimed loadout was already applied in this world. */
  private claimApplied = new Set<number>();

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

  lobbyInfo(): LobbyInfo | null {
    const s = this.session;
    if (!s || this.phase !== 'lobby' || s.matchPhase !== 'lobby') return null;
    const players = [...s.presence().values()]
      .sort((a, b) => a.joinedAt - b.joinedAt || (a.sid < b.sid ? -1 : 1))
      .map((m) => ({
        sid: m.sid,
        name: m.name,
        you: m.sid === s.sid,
        team: s.lobbyTeams.get(m.sid) ?? null,
      }));
    return {
      room: s.roomIndex,
      players,
      startsAt: s.startsAt,
      remainingMs: s.lobbyRemainingMs(),
      capacity: ROOM_CAPACITY,
      mode: s.mode,
    };
  }

  setMode(mode: GameMode): void {
    this.mode = mode;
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

  setLobbyCallback(fn: (info: LobbyInfo | null) => void): void {
    this.onLobby = fn;
  }

  setLoadoutSource(fn: () => LoadoutClaim): void {
    this.loadoutSource = fn;
  }

  /** Fires once per charge the authoritative sim spends for the local player. */
  setPowerSpentCallback(fn: (id: PowerId) => void): void {
    this.onPowerSpent = fn;
  }

  /** Queue a loadout slot for the next sampled intent (keys 1/2 and HUD buttons do the same). */
  activatePower(slot: number): void {
    this.controls.queuePower(slot);
  }

  /** Local owner's power state from the authoritative (or mirrored) world. */
  localPowers(): OwnerPowers | null {
    return this.world?.playerOwner()?.powers ?? null;
  }

  private claimLoadout(): LoadoutClaim {
    const c = this.loadoutSource?.() ?? { l: [null, null], n: [0, 0] };
    const claim: LoadoutClaim = { l: c.l.slice(0, POWER_SLOT_COUNT), n: c.n.slice(0, POWER_SLOT_COUNT) };
    this.chargeTrack = { l: claim.l.slice(), n: claim.n.map((v) => Math.min(v, MATCH_CHARGE_CAP)) };
    return claim;
  }

  /** Reports wallet spends whenever the authoritative charge count for a tracked slot drops. */
  private syncSpentCharges(): void {
    const track = this.chargeTrack;
    const p = this.localPowers();
    if (!track || !p) return;
    for (let i = 0; i < POWER_SLOT_COUNT; i++) {
      const id = track.l[i];
      if (!id || p.loadout[i] !== id) continue;
      const now = p.charges[i] ?? 0;
      const before = track.n[i] ?? 0;
      if (now >= before) continue;
      track.n[i] = now;
      if (isPowerId(id)) for (let k = 0; k < before - now; k++) this.onPowerSpent?.(id);
    }
  }

  /** Host: apply a human's claimed loadout once per world. */
  private applyClaimOnce(world: World, owner: OwnerState): void {
    const s = this.session;
    if (!s || !owner.sid || this.claimApplied.has(owner.id)) return;
    const claim = s.loadoutFor(owner.sid);
    if (!claim) return;
    world.setOwnerLoadout(owner.id, claim.l, claim.n);
    world.applyLateHeadstart(owner.id);
    this.claimApplied.add(owner.id);
  }

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
    this.renderer.setReducedMotion(v);
  }

  start(name: string): void {
    this.dropSession();
    this.world = World.createFresh(name, undefined, this.mode, this.claimLoadout());
    // Head Start is spent at spawn, before the first tick.
    this.syncSpentCharges();
    this.phase = 'playing';
    this.peakMass = 0;
    this.massAtDeath = 0;
    this.deathStats = null;
    this.pendingDeath = null;
    this.accum = 0;
    this.controls.enabled = true;
    this.renderer.setTeamMode(this.mode === 'teams');

    const pc = this.world.playerCentroid();
    if (pc) {
      this.renderer.camera.snap(pc.x, pc.y, pc.mass, this.renderer.width, this.renderer.height);
    }
  }

  /** Joins a Realtime room. Rejects when the room cannot be reached, so the caller can fall back to solo. */
  async startOnline(name: string): Promise<void> {
    this.dropSession();
    this.world = null;
    const session = new OnlineSession({
      onPresence: () => this.handlePresence(),
      onLobby: (msg) => this.handleLobbyMsg(msg),
      onStartRequest: () => this.tryStartMatch('vote'),
    });
    session.mode = this.mode;
    this.session = session;
    const claim = this.claimLoadout();
    session.sendLoadout(claim.l, claim.n);
    try {
      await session.join(name, this.mode);
      session.sendLoadout(claim.l, claim.n);
      await this.waitForRoom(session);
    } catch (err) {
      this.dropSession();
      throw err;
    }
    if (session.matchPhase === 'playing' || this.phase === 'playing') {
      this.enterPlaying();
    } else {
      this.phase = 'lobby';
      this.controls.enabled = false;
      this.peakMass = 0;
      this.massAtDeath = 0;
      this.deathStats = null;
      this.pendingDeath = null;
      this.accum = 0;
      this.emitLobby();
    }
  }

  /** Any waiting player can press Start now; the host begins the match for everyone. */
  requestStartNow(): void {
    this.session?.requestStart();
  }

  /** Test hook: host shortens the shared lobby countdown. */
  /** Test hook: push an immediate full snapshot so AOI food is visible after teleports. */
  forceSnapshot(): void {
    const s = this.session;
    if (!s?.isHost || !this.world) return;
    s.requestFullSync();
    s.broadcastSnapshot(this.world, performance.now());
  }

  shortenLobby(ms: number): void {
    const s = this.session;
    if (!s?.isHost) return;
    s.shortenLobby(ms);
    this.emitLobby();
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
    this.massAtDeath = 0;
    this.deathStats = null;
    this.pendingDeath = null;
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
    this.renderer.setTeamMode(false);
    this.onLobby?.(null);
  }

  /** Live arena under the flat menu card (bots only). */
  showMenuPreview(): void {
    this.phase = 'menu';
    this.controls.enabled = false;
    this.world = World.createFresh(' ');
    // Hide the placeholder player so the preview is just bots roaming
    this.world.cells = this.world.cells.filter((c) => !c.isPlayer);
    this.renderer.camera.snap(
      WORLD.width * 0.5,
      WORLD.height * 0.5,
      80,
      this.renderer.width || 1280,
      this.renderer.height || 720,
    );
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
          this.queueDeath(owner?.kills ?? 0, owner?.timeAlive ?? 0);
          break;
        }
      }
      this.flushDeath();
      this.syncSpentCharges();
      // Sub-tick pose for rendering (interpolation between fixed steps)
      const alpha = this.reducedMotion ? 1 : Math.min(1, Math.max(0, this.accum / TICK_DT));
      this.renderer.setAlpha(alpha);
      this.renderer.update(this.world, dt);
      this.renderer.draw(this.world);
      this.onHud?.();
      return;
    }

    // Menu / death: keep the world animating under the overlay
    if (this.world) {
      this.accum += dt;
      let steps = 0;
      while (this.accum >= TICK_DT && steps < TICK_HZ / 20) {
        this.world.step(new Map());
        this.accum -= TICK_DT;
        steps++;
      }
      const alpha = this.reducedMotion ? 1 : Math.min(1, Math.max(0, this.accum / TICK_DT));
      this.renderer.setAlpha(alpha);
      this.renderer.update(this.world, dt);
      this.renderer.draw(this.world);
    } else {
      this.drawBackground();
    }
  }

  private drawBackground(): void {
    const r = this.renderer;
    const ctx = r.ctx;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, r.width, r.height);
    ctx.fillStyle = '#f4f4f2';
    ctx.fillRect(0, 0, r.width, r.height);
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
    if (now) {
      this.peakMass = Math.max(this.peakMass, now.mass);
      this.massAtDeath = now.mass;
    }
  }

  /**
   * Mark dead and show the death overlay immediately (so net/tests never sit in a
   * zombie "playing but lifeless" state), while the self-swallow keeps animating
   * under the translucent screen for a beat.
   */
  private queueDeath(kills: number, timeAlive: number): void {
    if (this.phase === 'dead' || this.pendingDeath) return;
    this.pendingDeath = { kills, timeAlive, at: performance.now() };
    this.endRound(kills, timeAlive);
  }

  private flushDeath(): void {
    const pending = this.pendingDeath;
    if (!pending) return;
    const wait = this.reducedMotion ? 40 : 260;
    if (performance.now() - pending.at < wait) return;
    this.pendingDeath = null;
  }

  private endRound(kills: number, timeAlive: number): void {
    this.phase = 'dead';
    this.controls.enabled = false;
    // A Rewind spent on the killing blow must reach the wallet before the death screen reads it.
    this.syncSpentCharges();
    const me = this.world?.localOwnerId ?? -1;
    const board = this.world?.leaderboard(999) ?? [];
    const rank = 1 + board.filter((r) => r.ownerId !== me && r.mass > this.massAtDeath).length;
    this.deathStats = {
      score: Math.floor(this.peakMass),
      kills,
      timeAlive,
      peakMass: this.peakMass,
      rank,
    };
    this.onDeath?.(this.deathStats);
  }

  private dropSession(): void {
    const s = this.session;
    this.session = null;
    this.hosting = false;
    this.pendingRespawn = false;
    this.lastLobbyBroadcastAt = 0;
    this.onLobby?.(null);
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
    if (session.matchPhase === 'lobby') return true;
    if (session.matchPhase === 'playing') {
      return session.isHost ? !!this.world : session.mirror.localOwnerId() !== undefined;
    }
    // Host may still be deciding; becoming host sets lobby synchronously via presence.
    return this.phase === 'lobby' || this.phase === 'playing';
  }

  private handleLobbyMsg(msg: LobbyMsg): void {
    if (msg.phase === 'playing') {
      if (this.phase === 'lobby') {
        this.phase = 'playing';
        this.controls.enabled = false;
        // Non-hosts drop the local decorative field; the host keeps the arena it just built.
        if (!this.hosting) {
          this.world = null;
          this.accum = 0;
        }
        this.onLobby?.(null);
      }
      return;
    }
    if (this.phase === 'menu' || this.phase === 'lobby') {
      this.phase = 'lobby';
      this.controls.enabled = false;
      this.emitLobby();
    }
  }

  private emitLobby(): void {
    this.onLobby?.(this.lobbyInfo());
  }

  private enterPlaying(): void {
    this.phase = 'playing';
    this.peakMass = 0;
    this.massAtDeath = 0;
    this.deathStats = null;
    this.pendingDeath = null;
    this.accum = 0;
    this.controls.enabled = true;
    this.renderer.setTeamMode((this.world?.mode ?? this.mode) === 'teams');
    this.onLobby?.(null);
    // Re-announce the loadout in case the host missed the join-time claim.
    const s = this.session;
    const mine = s?.loadoutFor(s.sid);
    if (s && mine && !s.isHost) s.sendLoadout(mine.l, mine.n);
    const pc = this.world?.playerCentroid();
    if (pc) {
      this.renderer.camera.snap(pc.x, pc.y, pc.mass, this.renderer.width, this.renderer.height);
    }
  }

  private handlePresence(): void {
    const s = this.session;
    if (!s) return;

    // Non-hosts already pruned the mirror inside session.refreshPresence.
    // Refresh the lobby list whenever membership changes.
    if (this.phase === 'lobby') this.emitLobby();

    if (s.isHost) {
      if (!this.hosting) this.becomeHost();
      else if (s.matchPhase === 'playing') {
        this.reconcileHumans();
        // New joiner: push a full snapshot immediately so other humans appear within ~1s.
        if (this.world) {
          s.requestFullSync();
          s.broadcastSnapshot(this.world, performance.now());
        }
      } else if (s.matchPhase === 'lobby') {
        s.broadcastLobby();
        this.emitLobby();
        if (s.playerCount >= ROOM_CAPACITY) this.tryStartMatch('full');
      }
    } else if (this.hosting) {
      this.hosting = false;
      if (s.matchPhase !== 'playing') this.world = null;
    }
  }

  /** Takes over the simulation from the last snapshot, or continues/starts a lobby. */
  private becomeHost(): void {
    const s = this.session;
    if (!s) return;
    const mirror = s.mirror;
    this.hosting = true;
    this.hostTicks = 0;

    if (mirror.hasSnapshot() || s.matchPhase === 'playing') {
      const world = mirror.hasSnapshot() ? mirror.buildHostWorld() : World.createArena(undefined, s.mode);
      this.world = world;
      world.mode = s.mode;
      world.trackMovedFood = true;
      // Inherited owners keep the power state the old host streamed.
      this.claimApplied = new Set(
        world.owners.filter((o) => o.powers && (o.powers.loadout[0] || o.powers.loadout[1])).map((o) => o.id),
      );
      s.matchPhase = 'playing';
      this.reconcileHumans();
      s.requestFullSync();
      s.markPlaying();
      if (this.phase !== 'playing' && this.phase !== 'dead') this.enterPlaying();
      s.broadcastSnapshot(world, performance.now());
      return;
    }

    // Lobby: keep an existing countdown across migration, or start a fresh one.
    if (s.startsAt) s.adoptLobby(s.startsAt);
    else s.beginLobby();
    this.phase = 'lobby';
    this.controls.enabled = false;
    this.world = null;
    this.emitLobby();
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
      if (world.mode === 'teams') {
        const seat = s.lobbyTeams.get(meta.sid);
        if (seat != null) world.assignTeam(owner.id, seat);
      }
      this.applyClaimOnce(world, owner);
      world.respawnOwner(owner.id);
      changed = true;
    }
    const self = world.owners.find((o) => o.sid === s.sid);
    if (self) world.setLocalOwner(self.id);
    world.botTarget = botTargetFor(world.humanCount());
    if (changed) s.requestFullSync();
  }

  private tryStartMatch(_reason: 'vote' | 'timer' | 'full'): void {
    const s = this.session;
    if (!s?.isHost || s.matchPhase !== 'lobby') return;
    this.startMatch();
  }

  private startMatch(): void {
    const s = this.session;
    if (!s?.isHost) return;
    if (s.mode === 'teams') s.rebalanceLobbyTeams();
    const world = World.createArena(undefined, s.mode);
    world.trackMovedFood = true;
    this.world = world;
    this.hosting = true;
    this.hostTicks = 0;
    this.accum = 0;
    this.claimApplied = new Set();
    for (const meta of s.presence().values()) {
      const owner = world.addHuman(meta.name, meta.sid);
      const seat = s.lobbyTeams.get(meta.sid);
      if (seat != null) world.assignTeam(owner.id, seat);
      this.applyClaimOnce(world, owner);
      world.respawnOwner(owner.id);
    }
    const self = world.owners.find((o) => o.sid === s.sid);
    if (self) world.setLocalOwner(self.id);
    world.botTarget = botTargetFor(world.humanCount());
    s.markPlaying();
    s.requestFullSync();
    s.broadcastSnapshot(world, performance.now());
    this.enterPlaying();
  }

  private tickOnline(dt: number): void {
    const s = this.session;
    if (!s) return;
    if (s.matchPhase === 'lobby' || this.phase === 'lobby') {
      this.tickLobby(s, dt);
      return;
    }
    if (this.hosting && this.world) this.tickHost(s, this.world, dt);
    else this.tickClient(s, dt);
  }

  private tickLobby(s: OnlineSession, dt: number): void {
    if (this.hosting && s.isHost && s.matchPhase === 'lobby') {
      const now = Date.now();
      if (now - this.lastLobbyBroadcastAt >= LOBBY_REBROADCAST_MS) {
        s.broadcastLobby();
        this.lastLobbyBroadcastAt = now;
      }
      if (s.playerCount >= ROOM_CAPACITY || s.lobbyRemainingMs(now) <= 0) {
        this.tryStartMatch(s.playerCount >= ROOM_CAPACITY ? 'full' : 'timer');
        return;
      }
      this.emitLobby();
    } else if (this.phase === 'lobby') {
      this.emitLobby();
    }

    // Decorative idle field under the lobby card (local only, not networked).
    if (!this.world) {
      this.world = World.createFresh(' ');
      this.world.cells = this.world.cells.filter((c) => !c.isPlayer);
      this.renderer.camera.snap(
      WORLD.width * 0.5,
      WORLD.height * 0.5,
      80,
      this.renderer.width || 1280,
      this.renderer.height || 720,
    );
    }
    if (this.phase === 'lobby' && this.world && s.matchPhase === 'lobby') {
      this.accum += dt;
      let steps = 0;
      while (this.accum >= TICK_DT && steps < TICK_HZ / 20) {
        this.world.step(new Map());
        this.accum -= TICK_DT;
        steps++;
      }
      const alpha = this.reducedMotion ? 1 : Math.min(1, Math.max(0, this.accum / TICK_DT));
      this.renderer.setAlpha(alpha);
      this.renderer.update(this.world, dt);
      this.renderer.draw(this.world);
    } else {
      this.drawBackground();
    }
  }

  private tickHost(s: OnlineSession, world: World, dt: number): void {
    for (const sid of s.drainLoadouts()) {
      const owner = world.owners.find((o) => o.sid === sid);
      if (owner) this.applyClaimOnce(world, owner);
    }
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
        this.queueDeath(owner?.kills ?? 0, owner?.timeAlive ?? 0);
        break;
      }
    }
    this.flushDeath();
    this.syncSpentCharges();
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
    const local = s.mirror.localOwnerId() ?? -1;
    this.handleTupleEvents(s.mirror.drainEvents(), local);
    for (const v of s.mirror.drainVanished()) {
      this.renderer.spawnSwallow({
        eaterId: v.eaterId,
        eaterX: v.eaterX,
        eaterY: v.eaterY,
        preyX: v.preyX,
        preyY: v.preyY,
        preyMass: v.preyMass,
        color: v.color,
        kind: v.preyOwnerId === local ? 'self' : 'cell',
      });
    }

    const me = s.mirror.localRoster();
    if (me) {
      if (me.alive) this.pendingRespawn = false;
      else if (this.phase === 'playing' && !this.pendingRespawn) this.queueDeath(me.kills, me.timeAlive);
      if (this.phase === 'playing' && !this.controls.enabled && me.alive && !this.pendingDeath) {
        this.controls.enabled = true;
      }
    }
    this.flushDeath();
    if (this.pendingRespawn && now - this.respawnSentAt > RESPAWN_RESEND_MS) {
      s.sendAction('respawn');
      this.respawnSentAt = now;
    }

    if (!display) {
      this.drawBackground();
      return;
    }
    this.world = display;
    this.syncSpentCharges();
    this.renderer.setTeamMode(display.mode === 'teams');
    this.trackPeak(display);
    this.renderer.setAlpha(1);
    this.renderer.update(display, dt);
    this.renderer.draw(display);
    this.onHud?.();
  }

  private handleTupleEvents(tuples: EventTuple[], local: number): void {
    for (const tup of tuples) {
      const [kind, x, y, ownerId] = tup;
      const mine = ownerId === local;
      if (kind === EVENT_KIND.eat) {
        if (mine) this.sfx.eat();
        const eaterId = tup[4] ?? -1;
        const preyMass = tup[5] ?? 18;
        const preyColor = tup[6] ?? 0;
        const eaterX = tup[7] ?? x;
        const eaterY = tup[8] ?? y;
        // Without eater id (legacy), fall back to crumbs only — vanish detection covers the ghost.
        if (eaterId >= 0) {
          this.renderer.spawnSwallow({
            eaterId,
            eaterX,
            eaterY,
            preyX: x,
            preyY: y,
            preyMass,
            color: preyColor,
            kind: 'cell',
          });
        } else {
          this.renderer.particles.spawnCrumbs(x, y, '#555555', 5, 130);
        }
      } else if (kind === EVENT_KIND.virusPop) {
        if (mine) this.sfx.split();
        this.renderer.particles.spawnBurst(x, y, 0, 12, 180);
      } else if (kind === EVENT_KIND.death) {
        if (mine) {
          this.sfx.death();
          this.renderer.particles.spawnCrumbs(x, y, '#b8402a', 8, 160);
        } else {
          this.renderer.particles.spawnCrumbs(x, y, '#555555', 4, 120);
        }
      } else if (kind === EVENT_KIND.power) {
        const id = powerFromCode(tup[4] ?? 0);
        if (id) this.powerFx(ownerId, id, x, y, mine);
        if (id === 'rewind' && mine) this.onToast?.('Rewind!');
      }
    }
  }

  private powerFx(ownerId: number, id: PowerId, x: number, y: number, mine: boolean): void {
    if (mine) this.sfx.power();
    const cells = this.world?.cells.filter((c) => c.ownerId === ownerId) ?? [];
    for (const c of cells) this.renderer.jelly.impulse(c.id, id === 'dash' ? 0.5 : 0.3);
    if (!this.reducedMotion) this.renderer.particles.spawnCrumbs(x, y, POWER_FX_COLOR[id], mine ? 9 : 5, 150);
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
          this.renderer.spawnSwallow({
            eaterId: e.eaterId,
            eaterX: e.eaterX,
            eaterY: e.eaterY,
            preyX: e.x,
            preyY: e.y,
            preyMass: Math.max(2, e.massGained),
            color: e.color,
            kind: 'pellet',
          });
          break;
        }
        case 'eat':
          if (audible(e.eaterOwnerId)) this.sfx.eat();
          this.renderer.spawnSwallow({
            eaterId: e.eaterId,
            eaterX: e.eaterX,
            eaterY: e.eaterY,
            preyX: e.x,
            preyY: e.y,
            preyMass: e.preyMass,
            color: e.preyColor,
            kind: e.preyOwnerId === local ? 'self' : 'cell',
          });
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
        case 'power':
          if (isPowerId(e.power)) this.powerFx(e.ownerId, e.power, e.x, e.y, e.ownerId === local);
          if (e.power === 'rewind' && e.ownerId === local) this.onToast?.('Rewind!');
          break;
        case 'death':
          if (world?.playerOwner()?.id === e.ownerId) {
            this.sfx.death();
            this.renderer.particles.spawnCrumbs(e.x, e.y, '#b8402a', 8, 160);
          } else {
            this.renderer.particles.spawnCrumbs(e.x, e.y, '#555555', 4, 120);
          }
          break;
      }
    }
  }

  getDeathStats(): DeathStats | null {
    return this.deathStats;
  }
}
