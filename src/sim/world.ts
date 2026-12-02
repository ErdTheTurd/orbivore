import { FOOD, PHYSICS, PLAYER, TEAM, TICK_DT, VIRUS, WORLD, type GameMode, type TeamId } from '../config';
import { clamp, dist2, len } from '../math';
import { randomBotName, randomPersonality, sanitizePlayerName } from './names';
import { Rng } from './rng';
import type {
  BotPersonality,
  CellState,
  EjectileState,
  FoodState,
  OwnerState,
  SimEvent,
  VirusState,
  WorldSnapshot,
} from './types';

export interface InputIntent {
  /** Desired move direction (normalized-ish). */
  dirX: number;
  dirY: number;
  split: boolean;
  eject: boolean;
}

export const IDLE_INTENT: InputIntent = Object.freeze({
  dirX: 0,
  dirY: 0,
  split: false,
  eject: false,
});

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
  width: number = WORLD.width;
  height: number = WORLD.height;
  cells: CellState[] = [];
  food: FoodState[] = [];
  ejectiles: EjectileState[] = [];
  viruses: VirusState[] = [];
  owners: OwnerState[] = [];
  foodDebt = 0;
  events: SimEvent[] = [];
  /** Target number of AI bots; multiplayer rooms shrink this as humans join. */
  botTarget: number = PHYSICS.botCount;
  /** Free-for-all or Red/Blue teams. */
  mode: GameMode = 'ffa';

  private playerOwnerId = 0;

  constructor(seed = (Date.now() ^ (Math.random() * 1e9)) >>> 0) {
    this.seed = seed >>> 0 || 1;
    this.rng = new Rng(this.seed);
  }

  static createFresh(playerName: string, seed?: number, mode: GameMode = 'ffa'): World {
    const w = new World(seed);
    w.mode = mode;
    w.bootstrap(playerName);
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

  private bootstrap(playerName: string): void {
    this.bootstrapArena();

    const player = this.createOwner(sanitizePlayerName(playerName), true, null);
    this.playerOwnerId = player.id;
    const px = this.rng.range(800, this.width - 800);
    const py = this.rng.range(800, this.height - 800);
    this.spawnOwnerCell(player, px, py, PLAYER.startMass);
    // Generous starter bloom so the first seconds feel juicy
    for (let i = 0; i < 70; i++) {
      const a = this.rng.range(0, Math.PI * 2);
      const d = this.rng.range(40, 320);
      this.food.push({
        id: this.allocId(),
        x: clamp(px + Math.cos(a) * d, 60, this.width - 60),
        y: clamp(py + Math.sin(a) * d, 60, this.height - 60),
        mass: FOOD.mass * this.rng.range(0.9, 1.3),
        hue: this.rng.range(0, 360),
        alive: true,
      });
    }

    // Seed a tougher field: apex hunters + mid threats + grazers
    this.spawnBot('hunter', this.rng.range(140, 210));
    this.spawnBot('hunter', this.rng.range(120, 180));
    this.spawnBot('opportunist', this.rng.range(100, 160));
    for (let i = 3; i < PHYSICS.botCount; i++) {
      this.spawnBot();
    }
  }

  private bootstrapArena(): void {
    for (let i = 0; i < FOOD.count; i++) {
      this.spawnFood(true);
    }
    this.spawnViruses();
  }

  private spawnViruses(): void {
    const margin = 350;
    for (let i = 0; i < VIRUS.count; i++) {
      let x = this.rng.range(margin, this.width - margin);
      let y = this.rng.range(margin, this.height - margin);
      // Keep clear of the player's starter bloom
      const pc = this.playerCentroid();
      if (pc) {
        for (let tries = 0; tries < 10; tries++) {
          x = this.rng.range(margin, this.width - margin);
          y = this.rng.range(margin, this.height - margin);
          if (dist2(x, y, pc.x, pc.y) > 650 * 650) break;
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
    };
    this.owners.push(owner);
    return owner;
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

  private spawnOwnerCell(owner: OwnerState, x: number, y: number, mass: number): CellState {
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
    };
    this.cells.push(cell);
    this.events.push({ type: 'spawn', ownerId: owner.id, x, y });
    return cell;
  }

  private spawnFood(anywhere = false): void {
    const margin = 60;
    const f: FoodState = {
      id: this.allocId(),
      x: this.rng.range(margin, this.width - margin),
      y: this.rng.range(margin, this.height - margin),
      mass: FOOD.mass * this.rng.range(0.85, 1.2),
      hue: this.rng.range(0, 360),
      alive: true,
    };
    if (!anywhere) {
      // Prefer empty-looking spots away from player centroid
      const pc = this.playerCentroid();
      if (pc) {
        for (let tries = 0; tries < 6; tries++) {
          const x = this.rng.range(margin, this.width - margin);
          const y = this.rng.range(margin, this.height - margin);
          if (dist2(x, y, pc.x, pc.y) > 700 * 700) {
            f.x = x;
            f.y = y;
            break;
          }
        }
      }
    }
    this.food.push(f);
  }

  private spawnBot(forcePersonality?: BotPersonality, massOverride?: number): void {
    const personality = forcePersonality ?? randomPersonality(this.rng);
    const name = randomBotName(this.rng);
    const owner = this.createOwner(name, false, personality);
    let mass = massOverride;
    if (mass == null) {
      // Mix of small grazers, mid threats, and a few apex orbs
      const roll = this.rng.next();
      if (roll < 0.55) mass = this.rng.range(16, 40);
      else if (roll < 0.85) mass = this.rng.range(45, 95);
      else mass = this.rng.range(110, 220);
    }
    const margin = 220;
    // Keep apex away from the player's starter bloom
    const pc = this.playerCentroid();
    let x = this.rng.range(margin, this.width - margin);
    let y = this.rng.range(margin, this.height - margin);
    if (pc && mass > 90) {
      for (let tries = 0; tries < 8; tries++) {
        x = this.rng.range(margin, this.width - margin);
        y = this.rng.range(margin, this.height - margin);
        if (dist2(x, y, pc.x, pc.y) > 1100 * 1100) break;
      }
    }
    this.spawnOwnerCell(owner, x, y, mass);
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
    const margin = 500;
    this.spawnOwnerCell(
      owner,
      this.rng.range(margin, this.width - margin),
      this.rng.range(margin, this.height - margin),
      PLAYER.startMass,
    );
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

  private applyMovement(intents: ReadonlyMap<number, InputIntent>): void {
    for (const owner of this.owners) {
      if (!owner.isPlayer) continue;
      const pCells = this.cells.filter((c) => c.ownerId === owner.id);
      if (!pCells.length) continue;
      const intent = intents.get(owner.id) ?? IDLE_INTENT;
      if (intent.split) this.splitOwner(owner.id, intent.dirX, intent.dirY);
      if (intent.eject) this.ejectOwner(owner.id, intent.dirX, intent.dirY);
      this.steerCells(pCells, intent.dirX, intent.dirY);
    }

    // Bots
    const ownersDone = new Set<number>();
    for (const c of this.cells) {
      if (c.isPlayer) continue;
      if (ownersDone.has(c.ownerId)) continue;
      ownersDone.add(c.ownerId);
      const group = this.cells.filter((x) => x.ownerId === c.ownerId);
      const ai = this.botIntent(c.ownerId, group);
      if (ai.split) this.splitOwner(c.ownerId, ai.dirX, ai.dirY);
      if (ai.eject) this.ejectOwner(c.ownerId, ai.dirX, ai.dirY);
      this.steerCells(group, ai.dirX, ai.dirY);
    }
  }

  private steerCells(cells: CellState[], dirX: number, dirY: number): void {
    const mag = Math.hypot(dirX, dirY);
    // dir is already 0–1 magnitude (joystick or distance-scaled mouse).
    // Tiny dead zone kills 1px finger / mouse jitter without adding lag.
    const speedScale = mag < 0.04 ? 0 : Math.min(1, mag);
    const nx = mag > 1e-4 ? dirX / mag : 0;
    const ny = mag > 1e-4 ? dirY / mag : 0;
    const k = Math.min(1, PHYSICS.friction * TICK_DT);
    for (const c of cells) {
      const spd = speedForMass(c.mass) * speedScale;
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

  private handleFood(): void {
    for (const c of this.cells) {
      const r = massToRadius(c.mass);
      for (const f of this.food) {
        if (!f.alive) continue;
        const fr = massToRadius(f.mass) * 0.6;
        if (dist2(c.x, c.y, f.x, f.y) <= (r - fr * 0.2) * (r - fr * 0.2)) {
          f.alive = false;
          c.mass += f.mass;
          // Undershoot display mass briefly so the ease-up reads as a gulp
          c.displayMass = Math.min(c.displayMass, c.mass * 0.92);
          this.events.push({
            type: 'eatFood',
            eaterId: c.id,
            massGained: f.mass,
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

    for (const c of this.cells) {
      const r = massToRadius(c.mass);
      for (const e of this.ejectiles) {
        if (!e.alive) continue;
        const er = massToRadius(e.mass);
        if (dist2(c.x, c.y, e.x, e.y) <= (r - er * 0.15) * (r - er * 0.15)) {
          e.alive = false;
          c.mass += e.mass;
          c.displayMass = Math.min(c.displayMass, c.mass * 0.92);
          this.events.push({
            type: 'eatFood',
            eaterId: c.id,
            massGained: e.mass,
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

  /** Oversized cells that hit a thorn bush burst into outward pieces. */
  private handleViruses(): void {
    const vr = massToRadius(VIRUS.mass);
    const popped = new Set<number>();
    const additions: CellState[] = [];
    const projected = new Map<number, number>();
    for (const c of this.cells) projected.set(c.ownerId, (projected.get(c.ownerId) ?? 0) + 1);

    for (const cell of this.cells) {
      if (popped.has(cell.id)) continue;
      if (cell.mass < VIRUS.popMinMass) continue;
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

    for (const eater of order) {
      if (eaten.has(eater.id)) continue;
      let er = massToRadius(eater.mass);
      for (const prey of order) {
        if (prey.id === eater.id) continue;
        if (eaten.has(prey.id)) continue;
        if (prey.ownerId === eater.ownerId) continue;
        if (this.sameTeam(eater.ownerId, prey.ownerId)) continue;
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
            preyOwner.alive = false;
            this.events.push({ type: 'death', ownerId: preyOwner.id, x: prey.x, y: prey.y, mass: prey.mass });
          }
        }
      }
    }

    if (eaten.size) {
      this.cells = this.cells.filter((c) => !eaten.has(c.id));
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
      this.foodDebt -= 1;
      this.spawnFood(false);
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
        const margin = 250;
        const roll = this.rng.next();
        const mass =
          roll < 0.5
            ? this.rng.range(18, 45)
            : roll < 0.82
              ? this.rng.range(50, 110)
              : this.rng.range(120, 200);
        this.spawnOwnerCell(
          dead,
          this.rng.range(margin, this.width - margin),
          this.rng.range(margin, this.height - margin),
          mass,
        );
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

    const board = this.leaderboard(1);
    const leader = board[0];
    const playerMass = this.playerCentroid()?.mass ?? 0;
    const playerIsLeader = !!leader?.isPlayer;
    // Difficulty scales when a human sits on top of the board
    const huntLeaderBoost = playerIsLeader ? 1.55 : playerMass > mass * 0.85 ? 1.2 : 1;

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
    let leaderX = 0;
    let leaderY = 0;
    let leaderW = 0;

    const sense =
      (personality === 'hunter' ? 1200 : 950) + Math.sqrt(mass) * 55 * huntLeaderBoost;

    for (const other of this.cells) {
      if (other.ownerId === ownerId) continue;
      const d2 = dist2(cx, cy, other.x, other.y);
      if (d2 > sense * sense) continue;
      const d = Math.sqrt(d2) || 1;
      if (other.mass > mass * PHYSICS.eatRatio) {
        const w = (other.mass / mass) / d;
        threatX += (cx - other.x) * w;
        threatY += (cy - other.y) * w;
        threatW += w;
      } else if (mass > other.mass * PHYSICS.eatRatio) {
        let w = (mass / Math.max(other.mass, 1)) / d;
        if (other.isPlayer) w *= 1.8 * huntLeaderBoost;
        preyX += (other.x - cx) * w;
        preyY += (other.y - cy) * w;
        preyW += w;
        if (d < bestPreyDist) {
          bestPreyDist = d;
          bestPreyMass = other.mass;
        }
      }
      if (other.isPlayer && playerIsLeader) {
        const w = (2.4 * huntLeaderBoost) / d;
        leaderX += (other.x - cx) * w;
        leaderY += (other.y - cy) * w;
        leaderW += w;
      }
    }

    for (const f of this.food) {
      if (!f.alive) continue;
      const d2 = dist2(cx, cy, f.x, f.y);
      if (d2 > (sense * 0.85) * (sense * 0.85)) continue;
      const d = Math.sqrt(d2) || 1;
      const w = 1.35 / d;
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

    let dirX = 0;
    let dirY = 0;
    let split = false;
    let eject = false;

    const flee = threatW > 0;
    const hunt = preyW > 0;
    const canSplitAttack =
      mass > bestPreyMass * PHYSICS.eatRatio * 1.35 &&
      mass >= PLAYER.splitMinMass &&
      group.length < PLAYER.maxCells &&
      bestPreyDist < massToRadius(mass) * 6.5;

    if (personality === 'timid') {
      if (flee) {
        dirX = threatX;
        dirY = threatY;
      } else if (foodW > 0) {
        dirX = foodX;
        dirY = foodY;
      } else if (hunt && preyW > foodW) {
        dirX = preyX * 0.55;
        dirY = preyY * 0.55;
      } else {
        dirX = this.rng.range(-1, 1);
        dirY = this.rng.range(-1, 1);
      }
    } else if (personality === 'hunter') {
      if (flee && threatW > preyW * 1.35) {
        dirX = threatX;
        dirY = threatY;
      } else if (leaderW > 0) {
        // Player is #1 — stalk them. (Bot mass is always <= leader mass, so
        // never require mass > playerMass * eatRatio here.)
        dirX = leaderX + preyX * 0.45;
        dirY = leaderY + preyY * 0.45;
        if (canSplitAttack && this.rng.chance(0.045 * huntLeaderBoost)) split = true;
      } else if (hunt) {
        dirX = preyX;
        dirY = preyY;
        if (canSplitAttack && this.rng.chance(0.038)) split = true;
        else if (mass > 55 && bestPreyDist < 420 && this.rng.chance(0.02)) split = true;
      } else if (foodW > 0) {
        dirX = foodX;
        dirY = foodY;
      } else {
        dirX = this.rng.range(-1, 1);
        dirY = this.rng.range(-1, 1);
      }
    } else {
      // opportunist — feeds hard, then pounces; joins leader hunts when big
      if (flee && threatW > 0.0035) {
        dirX = threatX;
        dirY = threatY;
      } else if (hunt && (preyW > foodW * 0.55 || (leaderW > 0 && mass > 70))) {
        dirX = preyX + leaderX * 0.5;
        dirY = preyY + leaderY * 0.5;
        if (canSplitAttack && this.rng.chance(0.028 * huntLeaderBoost)) split = true;
      } else if (foodW > 0) {
        dirX = foodX;
        dirY = foodY;
      } else {
        dirX = (this.width * 0.5 - cx) * 0.001 + this.rng.range(-1, 1);
        dirY = (this.height * 0.5 - cy) * 0.001 + this.rng.range(-1, 1);
      }
      if (!flee && mass > 45 && this.rng.chance(0.01)) eject = true;
    }

    // Big cells steer clear of thorn bushes
    if (mass >= VIRUS.popMinMass * 0.9) {
      const vr = massToRadius(VIRUS.mass);
      for (const virus of this.viruses) {
        const d2 = dist2(cx, cy, virus.x, virus.y);
        const avoidR = 280 + vr;
        if (d2 < avoidR * avoidR) {
          const d = Math.sqrt(d2) || 1;
          dirX += ((cx - virus.x) / d) * 2.2;
          dirY += ((cy - virus.y) / d) * 2.2;
        }
      }
    }

    const wall = 280;
    if (cx < wall) dirX += (wall - cx) * 0.02;
    if (cy < wall) dirY += (wall - cy) * 0.02;
    if (cx > this.width - wall) dirX -= (cx - (this.width - wall)) * 0.02;
    if (cy > this.height - wall) dirY -= (cy - (this.height - wall)) * 0.02;

    const l = len({ x: dirX, y: dirY }) || 1;
    return { dirX: dirX / l, dirY: dirY / l, split, eject };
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
      owners: this.owners.map((o) => ({ ...o })),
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
    w.cells = snap.cells.map((c) => ({ ...c }));
    w.food = snap.food.map((f) => ({ ...f }));
    w.ejectiles = snap.ejectiles.map((e) => ({ ...e }));
    w.viruses = (snap.viruses ?? []).map((v) => ({ ...v }));
    w.owners = snap.owners.map((o) => ({ ...o }));
    w.foodDebt = snap.foodDebt;
    w.width = snap.width;
    w.height = snap.height;
    const player = w.owners.find((o) => o.isPlayer);
    w.playerOwnerId = player?.id ?? 0;
    return w;
  }
}

export { massToRadius };
