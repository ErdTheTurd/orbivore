import {
  FOOD,
  HOTSPOT,
  PHYSICS,
  PLAYER,
  SPAWN,
  TEAM,
  TICK_DT,
  TRAIL,
  VIRUS,
  WORLD,
  type GameMode,
  type TeamId,
} from '../config';
import { clamp, dist2, len } from '../math';
import {
  DASH_SPEED_MUL,
  MAGNET_PULL,
  MAGNET_RADIUS,
  POWER_BY_ID,
  POWER_SLOT_COUNT,
  REWIND_MASS_KEEP,
  REWIND_MASS_MAX,
  REWIND_MASS_MIN,
  type PowerId,
} from '../shop/catalog';
import {
  applyMatchLoadout,
  canActivate,
  clearPowerTimers,
  clonePowers,
  ensurePowers,
  gulpMul,
  isDashing,
  isGhost,
  isMagnet,
  isShielded,
  rearmRewind,
  hasHeadstart,
  slotOf,
  takeHeadstart,
  tickPowers,
} from '../shop/runtime';
import { randomBotName, randomPersonality, sanitizePlayerName } from './names';
import { Rng } from './rng';
import {
  defaultOwnerPowers,
  type BeaconState,
  type BotPersonality,
  type CellState,
  type EjectileState,
  type FoodState,
  type HotspotState,
  type OwnerState,
  type SimEvent,
  type VirusState,
  type WorldSnapshot,
} from './types';

export interface InputIntent {
  /** Desired move direction (normalized-ish). */
  dirX: number;
  dirY: number;
  split: boolean;
  eject: boolean;
  /** One-shot: fire loadout slot 1 / slot 2. */
  power0?: boolean;
  power1?: boolean;
}

export const IDLE_INTENT: InputIntent = Object.freeze({
  dirX: 0,
  dirY: 0,
  split: false,
  eject: false,
  power0: false,
  power1: false,
});

/** Powers bots may roll at spawn (Head Start would fight their mass rolls). */
const BOT_POWER_POOL: readonly PowerId[] = ['dash', 'magnet', 'shield', 'ghost', 'gulp', 'rewind'];

const FOOD_MARGIN = 60;
/** Coarse bin size for balanced pellet respawns. */
const FOOD_BIN = 400;

function massToRadius(mass: number): number {
  return PHYSICS.radiusScale * Math.sqrt(Math.max(mass, 0.01));
}

export function speedForMass(mass: number): number {
  return PHYSICS.baseSpeed / Math.pow(Math.max(mass, 1), PHYSICS.speedMassExponent);
}

export class World {
  tick = 0;
  seed: number;
  rng: Rng;
  nextId = 1;
  /** Mutable so host takeover / remote mirrors can adopt the host's arena size. */
  width: number;
  height: number;
  cells: CellState[] = [];
  food: FoodState[] = [];
  ejectiles: EjectileState[] = [];
  viruses: VirusState[] = [];
  hotspots: HotspotState[] = [];
  /** Display-only owner centroids for off-screen arrows (solo fills locally; online from snaps). */
  beacons: BeaconState[] = [];
  owners: OwnerState[] = [];
  foodDebt = 0;
  private densityGrid: Uint32Array | null = null;
  private densityTick = -Infinity;
  events: SimEvent[] = [];
  /** Target number of AI bots; multiplayer rooms shrink this as humans join. */
  botTarget: number = PHYSICS.botCount;
  /** Free-for-all or Red/Blue teams. */
  mode: GameMode = 'ffa';
  /** Pellet ids the magnet moved since the host last broadcast (cleared by the session). */
  movedFood = new Set<number>();
  /** Only hosts need movedFood; solo worlds skip the bookkeeping. */
  trackMovedFood = false;

  private playerOwnerId = 0;

  constructor(seed = (Date.now() ^ (Math.random() * 1e9)) >>> 0) {
    this.seed = seed >>> 0 || 1;
    this.rng = new Rng(this.seed);
    this.width = WORLD.width;
    this.height = WORLD.height;
  }

  static createFresh(
    playerName: string,
    seed?: number,
    mode: GameMode = 'ffa',
    loadout?: { l: readonly (string | null)[]; n?: readonly number[] },
  ): World {
    const w = new World(seed);
    w.mode = mode;
    w.bootstrap(playerName, loadout);
    return w;
  }

  /** Food + viruses only. Multiplayer hosts add humans and let maintainBots fill the field. */
  static createArena(seed?: number, mode: GameMode = 'ffa'): World {
    const w = new World(seed);
    w.mode = mode;
    w.bootstrapArena();
    return w;
  }

  private allocId(): number {
    return this.nextId++;
  }

  private bootstrap(playerName: string, loadout?: { l: readonly (string | null)[]; n?: readonly number[] }): void {
    this.bootstrapArena();

    const player = this.createOwner(sanitizePlayerName(playerName), true, null);
    this.playerOwnerId = player.id;
    if (loadout) applyMatchLoadout(player, loadout.l, loadout.n);
    const spawn = this.pickSpawnPoint();
    this.spawnOwnerCell(player, spawn.x, spawn.y, takeHeadstart(player), true);
    // Generous starter bloom so the first seconds feel juicy
    for (let i = 0; i < 70; i++) {
      const a = this.rng.range(0, Math.PI * 2);
      const d = this.rng.range(40, 320);
      this.food.push({
        id: this.allocId(),
        x: clamp(spawn.x + Math.cos(a) * d, 60, this.width - 60),
        y: clamp(spawn.y + Math.sin(a) * d, 60, this.height - 60),
        mass: FOOD.mass * this.rng.range(0.9, 1.3),
        hue: this.rng.range(0, 360),
        alive: true,
      });
    }

    // Early field is mostly grazers; a couple mid threats, no nearby apex.
    this.spawnBot('opportunist', this.rng.range(70, 110));
    this.spawnBot('opportunist', this.rng.range(55, 95));
    for (let i = 2; i < PHYSICS.botCount; i++) {
      this.spawnBot();
    }
  }

  private bootstrapArena(): void {
    this.spawnHotspots();
    for (let i = 0; i < FOOD.count; i++) {
      this.spawnFoodUniform();
    }
    this.spawnViruses();
  }

  private spawnHotspots(): void {
    const margin = HOTSPOT.radius + 280;
    for (let i = 0; i < HOTSPOT.count; i++) {
      const ang = this.rng.range(0, Math.PI * 2);
      const spd = HOTSPOT.driftSpeed * this.rng.range(0.55, 1.15);
      this.hotspots.push({
        id: this.allocId(),
        x: this.rng.range(margin, this.width - margin),
        y: this.rng.range(margin, this.height - margin),
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        radius: HOTSPOT.radius * this.rng.range(0.85, 1.2),
      });
    }
  }

  private spawnViruses(): void {
    const margin = 420;
    for (let i = 0; i < VIRUS.count; i++) {
      let x = this.rng.range(margin, this.width - margin);
      let y = this.rng.range(margin, this.height - margin);
      // Keep clear of the player's starter bloom
      const pc = this.playerCentroid();
      if (pc) {
        for (let tries = 0; tries < 10; tries++) {
          x = this.rng.range(margin, this.width - margin);
          y = this.rng.range(margin, this.height - margin);
          if (dist2(x, y, pc.x, pc.y) > 900 * 900) break;
        }
      }
      this.viruses.push({
        id: this.allocId(),
        x,
        y,
        mass: VIRUS.mass,
      });
    }
  }

  /** Spread spawns across the map — farthest from living cells wins. */
  pickSpawnPoint(): { x: number; y: number } {
    const margin = SPAWN.margin;
    let bestX = this.rng.range(margin, this.width - margin);
    let bestY = this.rng.range(margin, this.height - margin);
    let bestMin = -1;
    const tries = 18;
    for (let t = 0; t < tries; t++) {
      const x = this.rng.range(margin, this.width - margin);
      const y = this.rng.range(margin, this.height - margin);
      let nearest = Infinity;
      for (const c of this.cells) {
        const d = Math.hypot(c.x - x, c.y - y);
        if (d < nearest) nearest = d;
      }
      if (!this.cells.length) nearest = SPAWN.clearRadius * 2;
      if (nearest > bestMin) {
        bestMin = nearest;
        bestX = x;
        bestY = y;
        if (nearest >= SPAWN.clearRadius) break;
      }
    }
    return { x: bestX, y: bestY };
  }

  private createOwner(name: string, isPlayer: boolean, personality: BotPersonality | null): OwnerState {
    const team = this.mode === 'teams' ? this.pickTeam(isPlayer) : null;
    const owner: OwnerState = {
      id: this.allocId(),
      name,
      color: team == null ? this.rng.int(0, 7) : team,
      isPlayer,
      personality,
      alive: true,
      score: 0,
      kills: 0,
      timeAlive: 0,
      team,
      powers: defaultOwnerPowers(),
    };
    this.owners.push(owner);
    return owner;
  }

  /** Host: replace an owner's match loadout (ids validated, charges capped). */
  setOwnerLoadout(ownerId: number, loadout: readonly (string | null)[], counts?: readonly number[]): boolean {
    const owner = this.owners.find((o) => o.id === ownerId);
    if (!owner) return false;
    applyMatchLoadout(owner, loadout, counts);
    return true;
  }

  /** Host: a Head Start claim that lands after the first spawn tops up the live cells once. */
  applyLateHeadstart(ownerId: number): void {
    const owner = this.owners.find((o) => o.id === ownerId);
    if (!owner || !hasHeadstart(owner)) return;
    const cells = this.cells.filter((c) => c.ownerId === ownerId);
    if (!cells.length) return;
    const floor = takeHeadstart(owner);
    for (const c of cells) c.mass = Math.max(c.mass, floor);
  }

  /**
   * Host-authoritative activation of a loadout slot. Validates the slot, charges, cooldown
   * and that the owner is alive; passive (Head Start) and on-death (Rewind) slots never fire here.
   */
  activatePower(ownerId: number, slot: number): boolean {
    const owner = this.owners.find((o) => o.id === ownerId);
    if (!owner) return false;
    const p = ensurePowers(owner);
    if (!canActivate(p, slot)) return false;
    const cells = this.cells.filter((c) => c.ownerId === ownerId);
    if (!cells.length) return false;
    const id = p.loadout[slot] as PowerId;
    const def = POWER_BY_ID[id];
    if (id === 'dash' || id === 'magnet' || id === 'shield' || id === 'ghost' || id === 'gulp') {
      p[id] = def.duration;
    }
    p.charges[slot] = p.charges[slot]! - 1;
    p.cooldown[slot] = def.cooldown;
    let mx = 0;
    let my = 0;
    let m = 0;
    for (const c of cells) {
      mx += c.x * c.mass;
      my += c.y * c.mass;
      m += c.mass;
    }
    this.events.push({ type: 'power', ownerId, power: id, x: mx / m, y: my / m });
    return true;
  }

  /** Bots roll 0–2 free powers with a charge or two each. */
  private equipBotPowers(owner: OwnerState): void {
    const roll = this.rng.next();
    const count = roll < 0.35 ? 0 : roll < 0.8 ? 1 : 2;
    const ids: (PowerId | null)[] = [null, null];
    const counts = [0, 0];
    for (let i = 0; i < count; i++) {
      let id = BOT_POWER_POOL[this.rng.int(0, BOT_POWER_POOL.length - 1)]!;
      if (ids.includes(id)) id = BOT_POWER_POOL[(BOT_POWER_POOL.indexOf(id) + 1) % BOT_POWER_POOL.length]!;
      ids[i] = id;
      counts[i] = this.rng.int(1, 2);
    }
    applyMatchLoadout(owner, ids, counts);
  }

  /** Fewest humans first (for players), else fewest total owners on that team. */
  pickTeam(forHuman: boolean): TeamId {
    const count = (team: TeamId, humansOnly: boolean) =>
      this.owners.filter((o) => o.team === team && (!humansOnly || o.isPlayer)).length;
    const redH = count(TEAM.red, true);
    const blueH = count(TEAM.blue, true);
    if (forHuman) {
      if (redH < blueH) return TEAM.red;
      if (blueH < redH) return TEAM.blue;
    }
    const redT = count(TEAM.red, false);
    const blueT = count(TEAM.blue, false);
    if (redT < blueT) return TEAM.red;
    if (blueT < redT) return TEAM.blue;
    return this.rng.next() < 0.5 ? TEAM.red : TEAM.blue;
  }

  assignTeam(ownerId: number, team: TeamId): void {
    const owner = this.owners.find((o) => o.id === ownerId);
    if (!owner) return;
    owner.team = team;
    owner.color = team;
    for (const c of this.cells) {
      if (c.ownerId === ownerId) c.color = team;
    }
  }

  sameTeam(aOwnerId: number, bOwnerId: number): boolean {
    if (this.mode !== 'teams') return false;
    const a = this.owners.find((o) => o.id === aOwnerId);
    const b = this.owners.find((o) => o.id === bOwnerId);
    return a?.team != null && a.team === b?.team;
  }

  private spawnOwnerCell(
    owner: OwnerState,
    x: number,
    y: number,
    mass: number,
    protect = false,
  ): CellState {
    const cell: CellState = {
      id: this.allocId(),
      ownerId: owner.id,
      x,
      y,
      prevX: x,
      prevY: y,
      vx: 0,
      vy: 0,
      mass,
      displayMass: mass * 0.55,
      prevDisplayMass: mass * 0.55,
      color: owner.color,
      name: owner.name,
      isPlayer: owner.isPlayer,
      personality: owner.personality,
      mergeTimer: 0,
      age: 0,
      boost: 0,
      spawnProtect: protect ? SPAWN.protectSec : 0,
    };
    this.cells.push(cell);
    this.events.push({ type: 'spawn', ownerId: owner.id, x, y });
    return cell;
  }

  /** Bootstrap: every starting pellet lands uniformly so the opening view is never empty. */
  private spawnFoodUniform(): void {
    this.pushFood(this.rng.range(FOOD_MARGIN, this.width - FOOD_MARGIN), this.rng.range(FOOD_MARGIN, this.height - FOOD_MARGIN), 1);
  }

  /** Respawn path: hotspots, short trails, or the emptiest of a few uniform candidates. Returns pellets added. */
  private respawnFoodPellets(): number {
    const roll = this.rng.next();
    if (this.hotspots.length && roll < HOTSPOT.bias) {
      const h = this.hotspots[this.rng.int(0, this.hotspots.length - 1)]!;
      const a = this.rng.range(0, Math.PI * 2);
      const d = this.rng.range(0, h.radius) * Math.sqrt(this.rng.next());
      this.pushFood(
        clamp(h.x + Math.cos(a) * d, FOOD_MARGIN, this.width - FOOD_MARGIN),
        clamp(h.y + Math.sin(a) * d, FOOD_MARGIN, this.height - FOOD_MARGIN),
        1,
      );
      return 1;
    }
    if (roll < HOTSPOT.bias + TRAIL.chance) return this.spawnFoodTrail();

    this.spawnFoodBalanced();
    return 1;
  }

  /** Immediately fills missing pellets into sparse bins (e.g. after AOI-culled host takeover). */
  topUpFood(): void {
    this.densityGrid = null;
    while (this.food.length < FOOD.count) {
      this.spawnFoodBalanced();
    }
  }

  private spawnFoodBalanced(): void {
    const grid = this.densityGridFresh();
    let bestX = 0;
    let bestY = 0;
    let bestCount = Infinity;
    for (let t = 0; t < 3; t++) {
      const x = this.rng.range(FOOD_MARGIN, this.width - FOOD_MARGIN);
      const y = this.rng.range(FOOD_MARGIN, this.height - FOOD_MARGIN);
      const count = grid[this.binIndex(x, y)] ?? 0;
      if (count < bestCount) {
        bestCount = count;
        bestX = x;
        bestY = y;
      }
    }
    this.pushFood(bestX, bestY, 1);
  }

  /** A short, slightly smaller pellet line between hotspots so open ground still has something to chase. */
  private spawnFoodTrail(): number {
    const room = FOOD.count - this.food.length;
    const n = Math.min(TRAIL.length, room);
    if (n < 1) return 0;
    const ang = this.rng.range(0, Math.PI * 2);
    const dx = Math.cos(ang) * TRAIL.spacing;
    const dy = Math.sin(ang) * TRAIL.spacing;
    let x = this.rng.range(FOOD_MARGIN, this.width - FOOD_MARGIN);
    let y = this.rng.range(FOOD_MARGIN, this.height - FOOD_MARGIN);
    for (let i = 0; i < n; i++) {
      this.pushFood(clamp(x, FOOD_MARGIN, this.width - FOOD_MARGIN), clamp(y, FOOD_MARGIN, this.height - FOOD_MARGIN), TRAIL.massScale);
      x += dx;
      y += dy;
    }
    return n;
  }

  private pushFood(x: number, y: number, massScale: number): void {
    this.food.push({
      id: this.allocId(),
      x,
      y,
      mass: FOOD.mass * this.rng.range(0.85, 1.2) * massScale,
      hue: this.rng.range(0, 360),
      alive: true,
    });
    if (this.densityGrid) this.densityGrid[this.binIndex(x, y)]! += 1;
  }

  private binIndex(x: number, y: number): number {
    const bx = Math.ceil(this.width / FOOD_BIN);
    const cx = Math.min(bx - 1, Math.max(0, Math.floor(x / FOOD_BIN)));
    const cy = Math.min(Math.ceil(this.height / FOOD_BIN) - 1, Math.max(0, Math.floor(y / FOOD_BIN)));
    return cy * bx + cx;
  }

  /** Pellet counts per coarse bin; recounted periodically so eaten pellets stop skewing spawns. */
  private densityGridFresh(): Uint32Array {
    if (!this.densityGrid || this.tick - this.densityTick >= 30) {
      const grid = new Uint32Array(Math.ceil(this.width / FOOD_BIN) * Math.ceil(this.height / FOOD_BIN));
      for (const f of this.food) grid[this.binIndex(f.x, f.y)]! += 1;
      this.densityGrid = grid;
      this.densityTick = this.tick;
    }
    return this.densityGrid;
  }

  private spawnBot(forcePersonality?: BotPersonality, massOverride?: number): void {
    const personality = forcePersonality ?? randomPersonality(this.rng);
    const name = randomBotName(this.rng);
    const owner = this.createOwner(name, false, personality);
    this.equipBotPowers(owner);
    let mass = massOverride;
    if (mass == null) {
      // Mostly grazers early; apex is rare and far away
      const roll = this.rng.next();
      if (roll < 0.62) mass = this.rng.range(16, 38);
      else if (roll < 0.9) mass = this.rng.range(40, 85);
      else mass = this.rng.range(100, 170);
    }
    const spot = this.pickSpawnPoint();
    const pc = this.playerCentroid();
    let x = spot.x;
    let y = spot.y;
    if (pc && mass > 80) {
      for (let tries = 0; tries < 10; tries++) {
        const far = this.pickSpawnPoint();
        if (dist2(far.x, far.y, pc.x, pc.y) > 1600 * 1600) {
          x = far.x;
          y = far.y;
          break;
        }
      }
    }
    this.spawnOwnerCell(owner, x, y, mass, true);
  }

  playerOwner(): OwnerState | undefined {
    return this.owners.find((o) => o.id === this.playerOwnerId);
  }

  playerCells(): CellState[] {
    return this.cells.filter((c) => c.ownerId === this.playerOwnerId);
  }

  playerCentroid(): { x: number; y: number; mass: number } | null {
    const pcs = this.playerCells();
    if (!pcs.length) return null;
    let mx = 0;
    let my = 0;
    let m = 0;
    for (const c of pcs) {
      mx += c.x * c.mass;
      my += c.y * c.mass;
      m += c.mass;
    }
    return { x: mx / m, y: my / m, mass: m };
  }

  get localOwnerId(): number {
    return this.playerOwnerId;
  }

  setLocalOwner(ownerId: number): void {
    this.playerOwnerId = ownerId;
  }

  isPlayerAlive(): boolean {
    return this.playerCells().length > 0;
  }

  ownerHasCells(ownerId: number): boolean {
    return this.cells.some((c) => c.ownerId === ownerId);
  }

  isHuman(ownerId: number): boolean {
    return this.owners.some((o) => o.id === ownerId && o.isPlayer);
  }

  humanCount(): number {
    return this.owners.filter((o) => o.isPlayer).length;
  }

  /** Adds a human-controlled owner (no cell yet); call respawnOwner to place it. */
  addHuman(name: string, sid: string): OwnerState {
    const owner = this.createOwner(sanitizePlayerName(name), true, null);
    owner.sid = sid;
    return owner;
  }

  removeOwner(ownerId: number): void {
    this.cells = this.cells.filter((c) => c.ownerId !== ownerId);
    this.owners = this.owners.filter((o) => o.id !== ownerId);
  }

  respawnPlayer(): void {
    this.respawnOwner(this.playerOwnerId);
  }

  respawnOwner(ownerId: number): void {
    const owner = this.owners.find((o) => o.id === ownerId);
    if (!owner) return;
    owner.alive = true;
    owner.score = 0;
    owner.kills = 0;
    owner.timeAlive = 0;
    // Clear leftover cells just in case
    this.cells = this.cells.filter((c) => c.ownerId !== owner.id);
    const p = ensurePowers(owner);
    clearPowerTimers(p);
    rearmRewind(owner);
    const spot = this.pickSpawnPoint();
    this.spawnOwnerCell(owner, spot.x, spot.y, takeHeadstart(owner), true);
  }

  /** Advance one fixed tick. Each human owner steers with its own intent (missing = idle). */
  step(intents: ReadonlyMap<number, InputIntent>): SimEvent[] {
    this.events = [];
    this.tick++;

    // Snapshot prior pose for render interpolation (alpha between ticks)
    for (const c of this.cells) {
      c.prevX = c.x;
      c.prevY = c.y;
      c.prevDisplayMass = c.displayMass;
    }
    for (const e of this.ejectiles) {
      e.prevX = e.x;
      e.prevY = e.y;
    }

    // Age / timers
    const massEase = 1 - Math.exp(-PHYSICS.displayMassRate * TICK_DT);
    for (const c of this.cells) {
      c.age += TICK_DT;
      c.mergeTimer = Math.max(0, c.mergeTimer - TICK_DT);
      c.boost = Math.max(0, c.boost * PHYSICS.splitDecay);
      c.spawnProtect = Math.max(0, (c.spawnProtect ?? 0) - TICK_DT);
      // Creamy size ease toward true mass
      c.displayMass += (c.mass - c.displayMass) * massEase;
    }

    for (const o of this.owners) {
      if (o.alive && this.cells.some((c) => c.ownerId === o.id)) {
        o.timeAlive += TICK_DT;
        let mass = 0;
        for (const c of this.cells) if (c.ownerId === o.id) mass += c.mass;
        o.score = Math.max(o.score, mass);
      }
    }
    tickPowers(this.owners, TICK_DT);

    this.driftHotspots();
    this.applyMagnet();
    this.applyMovement(intents);
    this.integrate();
    this.handleFood();
    this.handleEjectiles();
    this.handleViruses();
    this.handleEating();
    this.handleMerges();
    this.respawnFood();
    this.maintainBots();

    return this.events;
  }

  private driftHotspots(): void {
    const pad = HOTSPOT.radius + 200;
    for (const h of this.hotspots) {
      h.x += h.vx * TICK_DT;
      h.y += h.vy * TICK_DT;
      if (h.x < pad) {
        h.x = pad;
        h.vx = Math.abs(h.vx);
      } else if (h.x > this.width - pad) {
        h.x = this.width - pad;
        h.vx = -Math.abs(h.vx);
      }
      if (h.y < pad) {
        h.y = pad;
        h.vy = Math.abs(h.vy);
      } else if (h.y > this.height - pad) {
        h.y = this.height - pad;
        h.vy = -Math.abs(h.vy);
      }
      // Gentle wander so paths aren't perfectly linear
      if (this.rng.chance(0.01)) {
        const ang = this.rng.range(-0.35, 0.35);
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const nx = h.vx * c - h.vy * s;
        const ny = h.vx * s + h.vy * c;
        h.vx = nx;
        h.vy = ny;
      }
    }
  }

  private applyMovement(intents: ReadonlyMap<number, InputIntent>): void {
    for (const owner of this.owners) {
      if (!owner.isPlayer) continue;
      const pCells = this.cells.filter((c) => c.ownerId === owner.id);
      if (!pCells.length) continue;
      const intent = intents.get(owner.id) ?? IDLE_INTENT;
      if (intent.power0) this.activatePower(owner.id, 0);
      if (intent.power1) this.activatePower(owner.id, 1);
      if (intent.split) this.splitOwner(owner.id, intent.dirX, intent.dirY);
      if (intent.eject) this.ejectOwner(owner.id, intent.dirX, intent.dirY);
      this.steerCells(pCells, intent.dirX, intent.dirY, isDashing(owner) ? DASH_SPEED_MUL : 1);
    }

    // Bots
    const ownersDone = new Set<number>();
    for (const c of this.cells) {
      if (c.isPlayer) continue;
      if (ownersDone.has(c.ownerId)) continue;
      ownersDone.add(c.ownerId);
      const group = this.cells.filter((x) => x.ownerId === c.ownerId);
      const ai = this.botIntent(c.ownerId, group);
      if (ai.power0) this.activatePower(c.ownerId, 0);
      if (ai.power1) this.activatePower(c.ownerId, 1);
      if (ai.split) this.splitOwner(c.ownerId, ai.dirX, ai.dirY);
      if (ai.eject) this.ejectOwner(c.ownerId, ai.dirX, ai.dirY);
      const botOwner = this.owners.find((o) => o.id === c.ownerId);
      this.steerCells(group, ai.dirX, ai.dirY, isDashing(botOwner) ? DASH_SPEED_MUL : 1);
    }
  }

  private steerCells(cells: CellState[], dirX: number, dirY: number, speedMul = 1): void {
    const mag = Math.hypot(dirX, dirY);
    // dir is already 0–1 magnitude (joystick or distance-scaled mouse).
    // Tiny dead zone kills 1px finger / mouse jitter without adding lag.
    const speedScale = mag < 0.04 ? 0 : Math.min(1, mag);
    const nx = mag > 1e-4 ? dirX / mag : 0;
    const ny = mag > 1e-4 ? dirY / mag : 0;
    const k = Math.min(1, PHYSICS.friction * TICK_DT);
    for (const c of cells) {
      const spd = speedForMass(c.mass) * speedScale * speedMul;
      c.vx += (nx * spd - c.vx) * k;
      c.vy += (ny * spd - c.vy) * k;
    }
  }

  private integrate(): void {
    for (const c of this.cells) {
      c.x += c.vx * TICK_DT;
      c.y += c.vy * TICK_DT;
      const r = massToRadius(c.mass);
      c.x = clamp(c.x, r + WORLD.borderPadding, this.width - r - WORLD.borderPadding);
      c.y = clamp(c.y, r + WORLD.borderPadding, this.height - r - WORLD.borderPadding);
    }

    // Soft separation: same-owner pieces still merging, plus teammates in teams mode.
    for (let i = 0; i < this.cells.length; i++) {
      for (let j = i + 1; j < this.cells.length; j++) {
        const a = this.cells[i]!;
        const b = this.cells[j]!;
        const sameOwner = a.ownerId === b.ownerId;
        const teammates = !sameOwner && this.sameTeam(a.ownerId, b.ownerId);
        if (sameOwner) {
          if (a.mergeTimer <= 0 && b.mergeTimer <= 0) continue;
        } else if (!teammates) {
          continue;
        }
        const ra = massToRadius(a.mass);
        const rb = massToRadius(b.mass);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const minD = (ra + rb) * (teammates ? 0.98 : 0.92);
        if (d < minD) {
          const push = (minD - d) * (teammates ? 0.35 : 0.5);
          const ux = dx / d;
          const uy = dy / d;
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
          a.x = clamp(a.x, ra + WORLD.borderPadding, this.width - ra - WORLD.borderPadding);
          a.y = clamp(a.y, ra + WORLD.borderPadding, this.height - ra - WORLD.borderPadding);
          b.x = clamp(b.x, rb + WORLD.borderPadding, this.width - rb - WORLD.borderPadding);
          b.y = clamp(b.y, rb + WORLD.borderPadding, this.height - rb - WORLD.borderPadding);
        }
      }
    }
  }

  private ownerIndex(): Map<number, OwnerState> {
    const m = new Map<number, OwnerState>();
    for (const o of this.owners) m.set(o.id, o);
    return m;
  }

  /** Magnet owners tug nearby pellets toward their centroid; moved ids are streamed to clients. */
  private applyMagnet(): void {
    for (const owner of this.owners) {
      if (!isMagnet(owner)) continue;
      let cx = 0;
      let cy = 0;
      let m = 0;
      let spread = 0;
      for (const c of this.cells) {
        if (c.ownerId !== owner.id) continue;
        cx += c.x * c.mass;
        cy += c.y * c.mass;
        m += c.mass;
      }
      if (m <= 0) continue;
      cx /= m;
      cy /= m;
      for (const c of this.cells) {
        if (c.ownerId === owner.id) spread = Math.max(spread, Math.hypot(c.x - cx, c.y - cy) + massToRadius(c.mass));
      }
      const reach = MAGNET_RADIUS + spread;
      const reach2 = reach * reach;
      for (const f of this.food) {
        const dx = cx - f.x;
        const dy = cy - f.y;
        const d2 = dx * dx + dy * dy;
        if (d2 > reach2 || d2 < 1) continue;
        const d = Math.sqrt(d2);
        // Stronger near the rim of the cell so pellets visibly sweep in.
        const step = Math.min(d, MAGNET_PULL * TICK_DT * (0.45 + 0.55 * (1 - d / reach)));
        f.x += (dx / d) * step;
        f.y += (dy / d) * step;
        if (this.trackMovedFood) this.movedFood.add(f.id);
      }
    }
  }

  private handleFood(): void {
    const owners = this.ownerIndex();
    for (const c of this.cells) {
      const r = massToRadius(c.mass);
      const mul = gulpMul(owners.get(c.ownerId));
      for (const f of this.food) {
        if (!f.alive) continue;
        const fr = massToRadius(f.mass) * 0.6;
        if (dist2(c.x, c.y, f.x, f.y) <= (r - fr * 0.2) * (r - fr * 0.2)) {
          f.alive = false;
          const gained = f.mass * mul;
          c.mass += gained;
          // Undershoot display mass briefly so the ease-up reads as a gulp
          c.displayMass = Math.min(c.displayMass, c.mass * 0.92);
          this.events.push({
            type: 'eatFood',
            eaterId: c.id,
            massGained: gained,
            x: f.x,
            y: f.y,
            eaterX: c.x,
            eaterY: c.y,
            eaterRadius: massToRadius(c.displayMass),
            color: Math.floor(f.hue / 40) % 8,
          });
        }
      }
    }
    this.food = this.food.filter((f) => f.alive);
  }

  private handleEjectiles(): void {
    for (const e of this.ejectiles) {
      if (!e.alive) continue;
      e.age += TICK_DT;
      e.vx *= PHYSICS.ejectDecay;
      e.vy *= PHYSICS.ejectDecay;
      e.x += e.vx * TICK_DT;
      e.y += e.vy * TICK_DT;
      const r = massToRadius(e.mass);
      const hitBorder =
        e.x < r || e.y < r || e.x > this.width - r || e.y > this.height - r;
      if (hitBorder || e.age > 8) {
        // Convert to reachable food — border pellets would otherwise sit past the
        // cell clamp margin and never be edible.
        e.alive = false;
        const margin = WORLD.borderPadding + 50;
        this.food.push({
          id: this.allocId(),
          x: clamp(e.x, margin, this.width - margin),
          y: clamp(e.y, margin, this.height - margin),
          mass: e.mass,
          hue: 20 + (e.color % 10) * 28,
          alive: true,
        });
      }
    }

    const owners = this.ownerIndex();
    for (const c of this.cells) {
      const r = massToRadius(c.mass);
      const mul = gulpMul(owners.get(c.ownerId));
      for (const e of this.ejectiles) {
        if (!e.alive) continue;
        const er = massToRadius(e.mass);
        if (dist2(c.x, c.y, e.x, e.y) <= (r - er * 0.15) * (r - er * 0.15)) {
          e.alive = false;
          const gained = e.mass * mul;
          c.mass += gained;
          c.displayMass = Math.min(c.displayMass, c.mass * 0.92);
          this.events.push({
            type: 'eatFood',
            eaterId: c.id,
            massGained: gained,
            x: e.x,
            y: e.y,
            eaterX: c.x,
            eaterY: c.y,
            eaterRadius: massToRadius(c.displayMass),
            color: e.color,
          });
        }
      }
    }
    this.ejectiles = this.ejectiles.filter((e) => e.alive);
  }

  /** Oversized cells that hit an ink bur burst into outward pieces. */
  private handleViruses(): void {
    const vr = massToRadius(VIRUS.mass);
    const popped = new Set<number>();
    const additions: CellState[] = [];
    const projected = new Map<number, number>();
    for (const c of this.cells) projected.set(c.ownerId, (projected.get(c.ownerId) ?? 0) + 1);
    const owners = this.ownerIndex();

    for (const cell of this.cells) {
      if (popped.has(cell.id)) continue;
      if (cell.mass < VIRUS.popMinMass) continue;
      if (isGhost(owners.get(cell.ownerId))) continue;
      const cr = massToRadius(cell.mass);
      for (const virus of this.viruses) {
        if (dist2(cell.x, cell.y, virus.x, virus.y) > (cr * 0.55 + vr * 0.75) ** 2) continue;
        // The parent leaves the owner's count, so it frees one slot for its pieces
        const slots = PLAYER.maxCells - (projected.get(cell.ownerId) ?? 0) + 1;
        const pieces = Math.min(VIRUS.popPieces, slots);
        if (pieces < 2) break;
        popped.add(cell.id);
        projected.set(cell.ownerId, (projected.get(cell.ownerId) ?? 0) + pieces - 1);
        const pieceMass = cell.mass / pieces;
        const baseAng = this.rng.range(0, Math.PI * 2);
        for (let i = 0; i < pieces; i++) {
          const ang = baseAng + (i / pieces) * Math.PI * 2;
          const cx = cell.x + Math.cos(ang) * cr * 0.25;
          const cy = cell.y + Math.sin(ang) * cr * 0.25;
          const child: CellState = {
            id: this.allocId(),
            ownerId: cell.ownerId,
            x: cx,
            y: cy,
            prevX: cell.x,
            prevY: cell.y,
            vx: Math.cos(ang) * PLAYER.splitSpeed * 0.85,
            vy: Math.sin(ang) * PLAYER.splitSpeed * 0.85,
            mass: pieceMass,
            displayMass: pieceMass * 0.75,
            prevDisplayMass: pieceMass * 0.55,
            color: cell.color,
            name: cell.name,
            isPlayer: cell.isPlayer,
            personality: cell.personality,
            mergeTimer: PLAYER.mergeCooldown * 0.85,
            age: 0,
            boost: PLAYER.splitSpeed * 0.85,
            spawnProtect: 0,
          };
          additions.push(child);
          this.events.push({
            type: 'split',
            ownerId: cell.ownerId,
            parentId: cell.id,
            childId: child.id,
          });
        }
        this.events.push({
          type: 'virusPop',
          ownerId: cell.ownerId,
          cellId: cell.id,
          x: cell.x,
          y: cell.y,
        });
        break;
      }
    }

    if (popped.size) {
      this.cells = this.cells.filter((c) => !popped.has(c.id));
      this.cells.push(...additions);
    }
  }

  private handleEating(): void {
    // Sort big-first so larger cells get priority
    const order = this.cells.slice().sort((a, b) => b.mass - a.mass);
    const eaten = new Set<number>();
    const owners = this.ownerIndex();
    const rewinds: { owner: OwnerState; x: number; y: number; mass: number }[] = [];

    for (const eater of order) {
      if (eaten.has(eater.id)) continue;
      let er = massToRadius(eater.mass);
      for (const prey of order) {
        if (prey.id === eater.id) continue;
        if (eaten.has(prey.id)) continue;
        if (prey.ownerId === eater.ownerId) continue;
        if (this.sameTeam(eater.ownerId, prey.ownerId)) continue;
        if ((eater.spawnProtect ?? 0) > 0 || (prey.spawnProtect ?? 0) > 0) continue;
        if (isShielded(owners.get(prey.ownerId))) continue;
        if (eater.mass < prey.mass * PHYSICS.eatRatio) continue;
        const pr = massToRadius(prey.mass);
        const d = Math.hypot(eater.x - prey.x, eater.y - prey.y);
        if (d < er - pr * (1 - PHYSICS.eatOverlap)) {
          eaten.add(prey.id);
          eater.mass += prey.mass;
          eater.displayMass = Math.min(eater.displayMass, eater.mass * 0.88);
          er = massToRadius(eater.mass);
          this.events.push({
            type: 'eat',
            eaterId: eater.id,
            eaterOwnerId: eater.ownerId,
            preyId: prey.id,
            preyOwnerId: prey.ownerId,
            massGained: prey.mass,
            x: prey.x,
            y: prey.y,
            preyMass: prey.mass,
            preyColor: prey.color,
            eaterX: eater.x,
            eaterY: eater.y,
          });
          const preyOwner = this.owners.find((o) => o.id === prey.ownerId);
          const eaterOwner = this.owners.find((o) => o.id === eater.ownerId);
          if (eaterOwner) eaterOwner.kills += 1;
          // If prey owner lost all cells
          if (preyOwner && !this.cells.some((c) => c.ownerId === preyOwner.id && !eaten.has(c.id) && c.id !== prey.id)) {
            const p = preyOwner.powers;
            const slot = slotOf(p, 'rewind');
            if (p && p.rewindReady && slot >= 0) {
              p.rewindReady = false;
              p.charges[slot] = p.charges[slot]! - 1;
              p.deathX = prey.x;
              p.deathY = prey.y;
              p.deathMass = Math.max(preyOwner.score, prey.mass);
              rewinds.push({
                owner: preyOwner,
                x: prey.x,
                y: prey.y,
                mass: clamp(p.deathMass * REWIND_MASS_KEEP, REWIND_MASS_MIN, REWIND_MASS_MAX),
              });
            } else {
              preyOwner.alive = false;
              this.events.push({ type: 'death', ownerId: preyOwner.id, x: prey.x, y: prey.y, mass: prey.mass });
            }
          }
        }
      }
    }

    if (eaten.size) {
      this.cells = this.cells.filter((c) => !eaten.has(c.id));
    }
    for (const r of rewinds) {
      const pad = massToRadius(r.mass) + WORLD.borderPadding;
      const x = clamp(r.x, pad, this.width - pad);
      const y = clamp(r.y, pad, this.height - pad);
      this.spawnOwnerCell(r.owner, x, y, r.mass, true);
      this.events.push({ type: 'power', ownerId: r.owner.id, power: 'rewind', x, y });
    }
  }

  private handleMerges(): void {
    // Glide same-owner pieces together once merge timers expire
    for (let i = 0; i < this.cells.length; i++) {
      for (let j = i + 1; j < this.cells.length; j++) {
        const a = this.cells[i]!;
        const b = this.cells[j]!;
        if (a.ownerId !== b.ownerId) continue;
        if (a.mergeTimer > 0 || b.mergeTimer > 0) continue;
        const ra = massToRadius(a.mass);
        const rb = massToRadius(b.mass);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy) || 0.001;
        const pullR = (ra + rb) * 1.15;
        if (d < pullR && d > (ra + rb) * 0.5) {
          const ux = dx / d;
          const uy = dy / d;
          const pull = PHYSICS.mergeAttract * TICK_DT * (1 - d / pullR);
          const wa = b.mass / (a.mass + b.mass);
          const wb = a.mass / (a.mass + b.mass);
          a.vx += ux * pull * 90 * wa;
          a.vy += uy * pull * 90 * wa;
          b.vx -= ux * pull * 90 * wb;
          b.vy -= uy * pull * 90 * wb;
        }
      }
    }

    let merged = true;
    while (merged) {
      merged = false;
      outer: for (let i = 0; i < this.cells.length; i++) {
        for (let j = i + 1; j < this.cells.length; j++) {
          const a = this.cells[i]!;
          const b = this.cells[j]!;
          if (a.ownerId !== b.ownerId) continue;
          if (a.mergeTimer > 0 || b.mergeTimer > 0) continue;
          const ra = massToRadius(a.mass);
          const rb = massToRadius(b.mass);
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          if (d < (ra + rb) * 0.55) {
            // Merge into heavier — keep displayMass continuous so size eases
            const keep = a.mass >= b.mass ? a : b;
            const drop = keep === a ? b : a;
            const total = keep.mass + drop.mass;
            const mx = (keep.x * keep.mass + drop.x * drop.mass) / total;
            const my = (keep.y * keep.mass + drop.y * drop.mass) / total;
            this.events.push({
              type: 'merge',
              ownerId: keep.ownerId,
              aId: keep.id,
              bId: drop.id,
              fromX: drop.x,
              fromY: drop.y,
              toX: mx,
              toY: my,
              fromMass: drop.displayMass,
              toMass: keep.displayMass + drop.displayMass,
              color: drop.color,
            });
            keep.x = mx;
            keep.y = my;
            keep.vx = (keep.vx * keep.mass + drop.vx * drop.mass) / total;
            keep.vy = (keep.vy * keep.mass + drop.vy * drop.mass) / total;
            keep.mass = total;
            this.cells.splice(this.cells.indexOf(drop), 1);
            merged = true;
            break outer;
          }
        }
      }
    }
  }

  private respawnFood(): void {
    this.foodDebt += FOOD.respawnPerTick;
    while (this.foodDebt >= 1 && this.food.length < FOOD.count) {
      this.foodDebt -= this.respawnFoodPellets();
    }
    if (this.food.length >= FOOD.count) this.foodDebt = 0;
  }

  private maintainBots(): void {
    const liveBots = this.owners
      .filter((o) => !o.isPlayer && this.cells.some((c) => c.ownerId === o.id))
      .map((o) => ({ id: o.id, mass: this.cells.reduce((m, c) => (c.ownerId === o.id ? m + c.mass : m), 0) }));
    const aliveCount = liveBots.length;
    if (aliveCount > this.botTarget) {
      liveBots.sort((a, b) => a.mass - b.mass);
      for (const bot of liveBots.slice(0, aliveCount - this.botTarget)) this.removeOwner(bot.id);
    }
    const need = this.botTarget - aliveCount;
    for (let i = 0; i < need; i++) {
      const dead = this.owners.find(
        (o) => !o.isPlayer && !this.cells.some((c) => c.ownerId === o.id),
      );
      if (dead) {
        dead.alive = true;
        dead.name = randomBotName(this.rng);
        dead.personality = randomPersonality(this.rng);
        dead.color = this.rng.int(0, 9);
        dead.score = 0;
        dead.kills = 0;
        dead.timeAlive = 0;
        this.equipBotPowers(dead);
        const roll = this.rng.next();
        const mass =
          roll < 0.58
            ? this.rng.range(18, 42)
            : roll < 0.88
              ? this.rng.range(45, 95)
              : this.rng.range(100, 160);
        const spot = this.pickSpawnPoint();
        this.spawnOwnerCell(dead, spot.x, spot.y, mass, true);
      } else {
        this.spawnBot();
      }
    }
  }

  private aimDir(
    dirX: number,
    dirY: number,
    fallbackVx: number,
    fallbackVy: number,
  ): { nx: number; ny: number } {
    let nx = dirX;
    let ny = dirY;
    let mag = Math.hypot(nx, ny);
    if (mag < 1e-3) {
      nx = fallbackVx;
      ny = fallbackVy;
      mag = Math.hypot(nx, ny);
    }
    if (mag < 1e-3) {
      nx = 1;
      ny = 0;
      mag = 1;
    }
    return { nx: nx / mag, ny: ny / mag };
  }

  private splitOwner(ownerId: number, dirX: number, dirY: number): void {
    const cells = this.cells.filter((c) => c.ownerId === ownerId);
    if (cells.length >= PLAYER.maxCells) {
      if (this.isHuman(ownerId)) {
        this.events.push({ type: 'splitDenied', ownerId, reason: 'maxCells' });
      }
      return;
    }
    const candidates = cells
      .filter((c) => c.mass >= PLAYER.splitMinMass)
      .sort((a, b) => b.mass - a.mass);
    if (!candidates.length) {
      if (this.isHuman(ownerId)) {
        this.events.push({ type: 'splitDenied', ownerId, reason: 'mass' });
      }
      return;
    }
    const toSplit = candidates.slice(0, Math.max(1, PLAYER.maxCells - cells.length));
    for (const parent of toSplit) {
      if (this.cells.filter((c) => c.ownerId === ownerId).length >= PLAYER.maxCells) break;
      if (parent.mass < PLAYER.splitMinMass) continue;
      const { nx, ny } = this.aimDir(dirX, dirY, parent.vx, parent.vy);
      const half = parent.mass * 0.5;
      parent.mass = half;
      parent.mergeTimer = PLAYER.mergeCooldown;
      const sep = massToRadius(half) * 0.55;
      const cx = parent.x + nx * sep;
      const cy = parent.y + ny * sep;
      const child: CellState = {
        id: this.allocId(),
        ownerId: parent.ownerId,
        x: cx,
        y: cy,
        prevX: parent.x,
        prevY: parent.y,
        vx: parent.vx + nx * PLAYER.splitSpeed,
        vy: parent.vy + ny * PLAYER.splitSpeed,
        mass: half,
        displayMass: half * 0.7,
        prevDisplayMass: half * 0.55,
        color: parent.color,
        name: parent.name,
        isPlayer: parent.isPlayer,
        personality: parent.personality,
        mergeTimer: PLAYER.mergeCooldown,
        age: 0,
        boost: PLAYER.splitSpeed,
        spawnProtect: 0,
      };
      this.cells.push(child);
      this.events.push({ type: 'split', ownerId: ownerId, parentId: parent.id, childId: child.id });
    }
  }

  private ejectOwner(ownerId: number, dirX: number, dirY: number): void {
    const cells = this.cells.filter((c) => c.ownerId === ownerId);
    const ready = cells.filter(
      (c) => c.mass >= PLAYER.ejectMinMass && c.mass - PLAYER.ejectMass >= PLAYER.minMass,
    );
    if (!ready.length) {
      if (this.isHuman(ownerId)) {
        this.events.push({ type: 'ejectDenied', ownerId, reason: 'mass' });
      }
      return;
    }
    for (const c of ready) {
      const { nx, ny } = this.aimDir(dirX, dirY, c.vx, c.vy);
      c.mass -= PLAYER.ejectMass;
      const r = massToRadius(c.mass);
      const ex = c.x + nx * (r + 14);
      const ey = c.y + ny * (r + 14);
      const e: EjectileState = {
        id: this.allocId(),
        x: ex,
        y: ey,
        prevX: c.x,
        prevY: c.y,
        vx: c.vx + nx * PLAYER.ejectSpeed,
        vy: c.vy + ny * PLAYER.ejectSpeed,
        mass: PLAYER.ejectMass * 0.9,
        color: c.color,
        age: 0,
        alive: true,
      };
      this.ejectiles.push(e);
      this.events.push({ type: 'eject', ownerId, x: e.x, y: e.y });
    }
  }

  private botIntent(ownerId: number, group: CellState[]): InputIntent {
    const owner = this.owners.find((o) => o.id === ownerId);
    const personality = owner?.personality ?? 'opportunist';
    let cx = 0;
    let cy = 0;
    let mass = 0;
    for (const c of group) {
      cx += c.x * c.mass;
      cy += c.y * c.mass;
      mass += c.mass;
    }
    cx /= mass;
    cy /= mass;

    const timeAlive = owner?.timeAlive ?? 0;
    const early = timeAlive < 12 || mass < 55;
    const board = this.leaderboard(1);
    const leader = board[0];
    const playerMass = this.playerCentroid()?.mass ?? 0;
    const playerIsLeader = !!leader?.isPlayer;
    // Milder late-game pressure only — early bots farm
    const huntLeaderBoost = early ? 0.55 : playerIsLeader ? 1.25 : playerMass > mass * 0.85 ? 1.05 : 1;
    const huntNeed = PHYSICS.eatRatio * PHYSICS.botHuntMargin;

    let threatX = 0;
    let threatY = 0;
    let threatW = 0;
    let preyX = 0;
    let preyY = 0;
    let preyW = 0;
    let bestPreyDist = Infinity;
    let bestPreyMass = 0;
    let foodX = 0;
    let foodY = 0;
    let foodW = 0;
    let hotspotX = 0;
    let hotspotY = 0;
    let hotspotW = 0;
    let leaderX = 0;
    let leaderY = 0;
    let leaderW = 0;
    let nearestThreatGap = Infinity;

    const sense =
      (personality === 'hunter' ? 1100 : 900) + Math.sqrt(mass) * 48 * Math.max(1, huntLeaderBoost);

    for (const other of this.cells) {
      if (other.ownerId === ownerId) continue;
      if ((other.spawnProtect ?? 0) > 0) continue;
      const d2 = dist2(cx, cy, other.x, other.y);
      if (d2 > sense * sense) continue;
      const d = Math.sqrt(d2) || 1;
      if (other.mass > mass * PHYSICS.eatRatio) {
        const w = (other.mass / mass) / d;
        threatX += (cx - other.x) * w;
        threatY += (cy - other.y) * w;
        threatW += w;
        const gap = d - massToRadius(other.mass);
        if (gap < nearestThreatGap) nearestThreatGap = gap;
      } else if (mass > other.mass * huntNeed) {
        let w = (mass / Math.max(other.mass, 1)) / d;
        if (other.isPlayer) w *= 1.35 * huntLeaderBoost;
        preyX += (other.x - cx) * w;
        preyY += (other.y - cy) * w;
        preyW += w;
        if (d < bestPreyDist) {
          bestPreyDist = d;
          bestPreyMass = other.mass;
        }
      }
      if (!early && other.isPlayer && playerIsLeader && mass > other.mass * huntNeed) {
        const w = (1.6 * huntLeaderBoost) / d;
        leaderX += (other.x - cx) * w;
        leaderY += (other.y - cy) * w;
        leaderW += w;
      }
    }

    for (const f of this.food) {
      if (!f.alive) continue;
      const d2 = dist2(cx, cy, f.x, f.y);
      if (d2 > (sense * 0.9) * (sense * 0.9)) continue;
      const d = Math.sqrt(d2) || 1;
      const w = (early ? 2.1 : 1.45) / d;
      foodX += (f.x - cx) * w;
      foodY += (f.y - cy) * w;
      foodW += w;
    }

    for (const e of this.ejectiles) {
      if (!e.alive) continue;
      const d2 = dist2(cx, cy, e.x, e.y);
      if (d2 > sense * sense) continue;
      const d = Math.sqrt(d2) || 1;
      const w = 1.8 / d;
      foodX += (e.x - cx) * w;
      foodY += (e.y - cy) * w;
      foodW += w;
    }

    for (const h of this.hotspots) {
      const d2 = dist2(cx, cy, h.x, h.y);
      if (d2 > (sense * 1.4) * (sense * 1.4)) continue;
      const d = Math.sqrt(d2) || 1;
      const w = (early ? 1.8 : 1.1) / d;
      hotspotX += (h.x - cx) * w;
      hotspotY += (h.y - cy) * w;
      hotspotW += w;
    }

    let dirX = 0;
    let dirY = 0;
    let split = false;
    let eject = false;

    const flee = threatW > 0;
    const hunt = preyW > 0 && !early;
    const canSplitAttack =
      !early &&
      mass > bestPreyMass * PHYSICS.eatRatio * 1.45 &&
      mass >= PLAYER.splitMinMass &&
      group.length < PLAYER.maxCells &&
      bestPreyDist < massToRadius(mass) * 6.5;

    if (personality === 'timid') {
      if (flee) {
        dirX = threatX;
        dirY = threatY;
      } else if (foodW > 0 || hotspotW > 0) {
        dirX = foodX + hotspotX * 0.7;
        dirY = foodY + hotspotY * 0.7;
      } else if (hunt && preyW > foodW) {
        dirX = preyX * 0.45;
        dirY = preyY * 0.45;
      } else {
        dirX = this.rng.range(-1, 1);
        dirY = this.rng.range(-1, 1);
      }
    } else if (personality === 'hunter') {
      if (flee && threatW > preyW * 1.35) {
        dirX = threatX;
        dirY = threatY;
      } else if (early) {
        dirX = foodX + hotspotX;
        dirY = foodY + hotspotY;
        if (Math.hypot(dirX, dirY) < 1e-3) {
          dirX = this.rng.range(-1, 1);
          dirY = this.rng.range(-1, 1);
        }
      } else if (leaderW > 0 && mass > 90) {
        dirX = leaderX + preyX * 0.4;
        dirY = leaderY + preyY * 0.4;
        if (canSplitAttack && this.rng.chance(0.03 * huntLeaderBoost)) split = true;
      } else if (hunt && mass > bestPreyMass * huntNeed) {
        dirX = preyX;
        dirY = preyY;
        if (canSplitAttack && this.rng.chance(0.028)) split = true;
      } else if (foodW > 0 || hotspotW > 0) {
        dirX = foodX + hotspotX * 0.85;
        dirY = foodY + hotspotY * 0.85;
      } else {
        dirX = this.rng.range(-1, 1);
        dirY = this.rng.range(-1, 1);
      }
    } else {
      // opportunist — roam / farm first; pounce only when clearly bigger
      if (flee && threatW > 0.0035) {
        dirX = threatX;
        dirY = threatY;
      } else if (early || !(hunt && preyW > foodW * 0.9 && mass > 80)) {
        dirX = foodX + hotspotX * 0.9 + (this.width * 0.5 - cx) * 0.0004;
        dirY = foodY + hotspotY * 0.9 + (this.height * 0.5 - cy) * 0.0004;
        if (Math.hypot(dirX, dirY) < 1e-3) {
          dirX = this.rng.range(-1, 1);
          dirY = this.rng.range(-1, 1);
        }
      } else if (hunt) {
        dirX = preyX + leaderX * 0.35;
        dirY = preyY + leaderY * 0.35;
        if (canSplitAttack && this.rng.chance(0.02 * huntLeaderBoost)) split = true;
      } else {
        dirX = (this.width * 0.5 - cx) * 0.001 + this.rng.range(-1, 1);
        dirY = (this.height * 0.5 - cy) * 0.001 + this.rng.range(-1, 1);
      }
      if (!flee && !early && mass > 55 && this.rng.chance(0.008)) eject = true;
    }

    // Big cells steer clear of ink burs (ghosts slip straight through)
    let burNear = false;
    if (mass >= VIRUS.popMinMass * 0.9) {
      const vr = massToRadius(VIRUS.mass);
      const ghost = isGhost(owner);
      for (const virus of this.viruses) {
        const d2 = dist2(cx, cy, virus.x, virus.y);
        const avoidR = 280 + vr;
        if (d2 < avoidR * avoidR) {
          burNear = true;
          if (ghost) continue;
          const d = Math.sqrt(d2) || 1;
          dirX += ((cx - virus.x) / d) * 2.2;
          dirY += ((cy - virus.y) / d) * 2.2;
        }
      }
    }

    const wall = 320;
    if (cx < wall) dirX += (wall - cx) * 0.02;
    if (cy < wall) dirY += (wall - cy) * 0.02;
    if (cx > this.width - wall) dirX -= (cx - (this.width - wall)) * 0.02;
    if (cy > this.height - wall) dirY -= (cy - (this.height - wall)) * 0.02;

    const powerSlot = this.botPowerChoice(owner, {
      flee,
      threatClose: nearestThreatGap < massToRadius(mass) * 2.2 + 60,
      burNear,
      farming: !flee && foodW > 0,
      hunting: canSplitAttack,
    });

    const l = len({ x: dirX, y: dirY }) || 1;
    return { dirX: dirX / l, dirY: dirY / l, split, eject, power0: powerSlot === 0, power1: powerSlot === 1 };
  }

  /** Occasional, situational activations so bots feel like they shop too. Returns slot or -1. */
  private botPowerChoice(
    owner: OwnerState | undefined,
    s: { flee: boolean; threatClose: boolean; burNear: boolean; farming: boolean; hunting: boolean },
  ): number {
    const p = owner?.powers;
    if (!p) return -1;
    for (let slot = 0; slot < POWER_SLOT_COUNT; slot++) {
      if (!canActivate(p, slot)) continue;
      const id = p.loadout[slot];
      let chance = 0;
      if (id === 'ghost' && s.burNear) chance = 0.06;
      else if (id === 'shield' && s.flee && s.threatClose) chance = 0.05;
      else if (id === 'dash' && s.flee) chance = s.threatClose ? 0.05 : 0.012;
      else if (id === 'dash' && s.hunting) chance = 0.008;
      else if ((id === 'magnet' || id === 'gulp') && s.farming) chance = 0.0025;
      if (chance > 0 && this.rng.chance(chance)) return slot;
    }
    return -1;
  }

  leaderboard(limit = 10): { ownerId: number; name: string; mass: number; isPlayer: boolean; team: TeamId | null }[] {
    const map = new Map<number, { ownerId: number; name: string; mass: number; isPlayer: boolean; team: TeamId | null }>();
    for (const c of this.cells) {
      const cur = map.get(c.ownerId);
      if (cur) cur.mass += c.mass;
      else {
        const owner = this.owners.find((o) => o.id === c.ownerId);
        map.set(c.ownerId, {
          ownerId: c.ownerId,
          name: c.name,
          mass: c.mass,
          isPlayer: c.isPlayer,
          team: owner?.team ?? null,
        });
      }
    }
    return [...map.values()].sort((a, b) => b.mass - a.mass).slice(0, limit);
  }

  /** Red/Blue mass totals for the teams HUD. */
  teamTotals(): { team: TeamId; mass: number; pct: number }[] {
    const mass = [0, 0];
    for (const c of this.cells) {
      const owner = this.owners.find((o) => o.id === c.ownerId);
      if (owner?.team == null) continue;
      mass[owner.team]! += c.mass;
    }
    const total = mass[0]! + mass[1]! || 1;
    return [
      { team: TEAM.red, mass: mass[0]!, pct: (mass[0]! / total) * 100 },
      { team: TEAM.blue, mass: mass[1]!, pct: (mass[1]! / total) * 100 },
    ];
  }

  serialize(): WorldSnapshot {
    return {
      tick: this.tick,
      seed: this.seed,
      rngState: this.rng.serialize(),
      nextId: this.nextId,
      cells: this.cells.map((c) => ({ ...c })),
      food: this.food.map((f) => ({ ...f })),
      ejectiles: this.ejectiles.map((e) => ({ ...e })),
      viruses: this.viruses.map((v) => ({ ...v })),
      hotspots: this.hotspots.map((h) => ({ ...h })),
      owners: this.owners.map((o) => ({ ...o, powers: o.powers ? clonePowers(o.powers) : undefined })),
      foodDebt: this.foodDebt,
      width: this.width,
      height: this.height,
    };
  }

  static fromSnapshot(snap: WorldSnapshot): World {
    const w = new World(snap.seed);
    w.tick = snap.tick;
    w.rng = Rng.from(snap.rngState);
    w.nextId = snap.nextId;
    w.cells = snap.cells.map((c) => ({ ...c, spawnProtect: c.spawnProtect ?? 0 }));
    w.food = snap.food.map((f) => ({ ...f }));
    w.ejectiles = snap.ejectiles.map((e) => ({ ...e }));
    w.viruses = (snap.viruses ?? []).map((v) => ({ ...v }));
    w.hotspots = (snap.hotspots ?? []).map((h) => ({ ...h }));
    w.owners = snap.owners.map((o) => ({ ...o, powers: o.powers ? clonePowers(o.powers) : defaultOwnerPowers() }));
    w.foodDebt = snap.foodDebt;
    w.width = snap.width;
    w.height = snap.height;
    const player = w.owners.find((o) => o.isPlayer);
    w.playerOwnerId = player?.id ?? 0;
    return w;
  }
}

export { massToRadius };
