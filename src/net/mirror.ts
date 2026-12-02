import { HOTSPOT, PHYSICS, WORLD, type GameMode, type TeamId } from '../config';
import { clamp } from '../math';
import { DASH_SPEED_MUL } from '../shop/catalog';
import { clonePowers, TIMED_POWERS } from '../shop/runtime';
import {
  defaultOwnerPowers,
  type BeaconState,
  type BotPersonality,
  type CellState,
  type EjectileState,
  type FoodState,
  type HotspotState,
  type OwnerPowers,
  type OwnerState,
  type VirusState,
} from '../sim/types';
import { massToRadius, speedForMass, World } from '../sim/world';
import { NET } from './config';
import {
  personalityFromCode,
  powersFromTuple,
  type BeaconTuple,
  type CellTuple,
  type EjectTuple,
  type EventTuple,
  type FoodTuple,
  type HotspotTuple,
  type RosterTuple,
  type SnapshotMsg,
  type VirusTuple,
} from './protocol';

const FRAME_BUFFER = 4;
const EVENT_BUFFER = 96;

interface Frame {
  at: number;
  tick: number;
  cells: Map<number, CellTuple>;
  eject: EjectTuple[];
}

interface Pose {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface RosterEntry {
  ownerId: number;
  sid: string;
  name: string;
  color: number;
  personality: BotPersonality | null;
  isPlayer: boolean;
  alive: boolean;
  kills: number;
  timeAlive: number;
  team: TeamId | null;
}

/** A cell that disappeared between snapshots, paired with the likely eater. */
export interface VanishedCell {
  preyId: number;
  preyOwnerId: number;
  preyX: number;
  preyY: number;
  preyMass: number;
  eaterId: number;
  eaterOwnerId: number;
  eaterX: number;
  eaterY: number;
  color: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function stepPose(
  p: Pose,
  mass: number,
  dirX: number,
  dirY: number,
  dt: number,
  arenaW: number,
  arenaH: number,
  speedMul = 1,
): void {
  const mag = Math.hypot(dirX, dirY);
  const speedScale = mag < 0.04 ? 0 : Math.min(1, mag);
  const nx = mag > 1e-4 ? dirX / mag : 0;
  const ny = mag > 1e-4 ? dirY / mag : 0;
  const k = Math.min(1, PHYSICS.friction * dt);
  const spd = speedForMass(mass) * speedScale * speedMul;
  p.vx += (nx * spd - p.vx) * k;
  p.vy += (ny * spd - p.vy) * k;
  p.x += p.vx * dt;
  p.y += p.vy * dt;
  const r = massToRadius(mass);
  p.x = clamp(p.x, r + WORLD.borderPadding, arenaW - r - WORLD.borderPadding);
  p.y = clamp(p.y, r + WORLD.borderPadding, arenaH - r - WORLD.borderPadding);
}

/**
 * Client-side view of a multiplayer room. Holds the last few host snapshots,
 * the synced food and roster, and builds a display World for the renderer.
 */
export class RemoteMirror {
  tick = 0;
  private readonly mySid: string;
  private frames: Frame[] = [];
  private food = new Map<number, FoodState>();
  private foodList: FoodState[] = [];
  private foodDirty = true;
  private viruses: VirusState[] = [];
  private hotspots: HotspotState[] = [];
  private beacons: BeaconState[] = [];
  private roster = new Map<number, RosterEntry>();
  /** Host power state from the last `pw`; timers decay locally from `powersAt`. */
  private powers = new Map<number, OwnerPowers>();
  private powersAt = 0;
  private pred = new Map<number, Pose>();
  private events: EventTuple[] = [];
  private vanished: VanishedCell[] = [];
  private readonly display = new World(1);
  /** Host-authored arena size (falls back to local WORLD until the first snapshot). */
  arenaW = WORLD.width;
  arenaH = WORLD.height;
  /** Inferred from roster team fields so host takeover keeps teams rules. */
  mode: GameMode = 'ffa';
  /** Prey ids already animated from an explicit eat event this window. */
  private recentEatPrey = new Set<number>();

  constructor(mySid: string) {
    this.mySid = mySid;
  }

  /** Keep the display world and prediction clamps on the host's arena size. */
  setArenaSize(width: number, height: number): void {
    if (!(width > 0) || !(height > 0)) return;
    this.arenaW = width;
    this.arenaH = height;
    this.display.width = width;
    this.display.height = height;
  }

  hasSnapshot(): boolean {
    return this.frames.length > 0;
  }

  localOwnerId(): number | undefined {
    for (const r of this.roster.values()) if (r.sid === this.mySid) return r.ownerId;
    return undefined;
  }

  localRoster(): RosterEntry | undefined {
    const id = this.localOwnerId();
    return id == null ? undefined : this.roster.get(id);
  }

  drainEvents(): EventTuple[] {
    const out = this.events;
    this.events = [];
    return out;
  }

  drainVanished(): VanishedCell[] {
    const out = this.vanished;
    this.vanished = [];
    return out;
  }

  /** Drops departed humans from the roster and every buffered frame so they vanish immediately. */
  removeBySids(sids: ReadonlyArray<string>): void {
    if (!sids.length) return;
    const gone = new Set(sids);
    const dropOwners = new Set<number>();
    for (const [id, r] of this.roster) {
      if (gone.has(r.sid)) {
        dropOwners.add(id);
        this.roster.delete(id);
      }
    }
    if (!dropOwners.size) return;
    for (const frame of this.frames) {
      for (const [cellId, cell] of [...frame.cells]) {
        if (dropOwners.has(cell[1])) frame.cells.delete(cellId);
      }
    }
    const live = this.frames[this.frames.length - 1]?.cells;
    for (const id of [...this.pred.keys()]) {
      if (!live?.has(id)) this.pred.delete(id);
    }
  }

  applySnapshot(msg: SnapshotMsg, now: number): void {
    if (msg.ww > 0 && msg.wh > 0) this.setArenaSize(msg.ww, msg.wh);
    if (msg.full) {
      this.food.clear();
      for (const f of msg.full.f) this.food.set(f[0], toFood(f));
      this.viruses = msg.full.v.map(toVirus);
    }
    for (const f of msg.fa) this.food.set(f[0], toFood(f));
    for (const id of msg.fr) this.food.delete(id);
    if (msg.full || msg.fa.length || msg.fr.length) this.foodDirty = true;
    if (msg.hs) this.hotspots = msg.hs.map(toHotspot);
    if (msg.fb) this.beacons = msg.fb.map(toBeacon);
    if (msg.pw) {
      this.powers = new Map();
      for (const t of msg.pw) this.powers.set(t[0], powersFromTuple(t));
      this.powersAt = now;
    }

    this.roster = new Map<number, RosterEntry>();
    let teamsMode = false;
    for (const r of msg.r) {
      const entry = toRoster(r);
      this.roster.set(entry.ownerId, entry);
      if (entry.team != null) teamsMode = true;
    }
    this.mode = teamsMode ? 'teams' : 'ffa';
    this.display.mode = this.mode;

    const prev = this.frames[this.frames.length - 1];
    const cells = new Map<number, CellTuple>();
    for (const c of msg.c) cells.set(c[0], c);

    // Mark prey poses covered by explicit eat events before detecting vanishes.
    this.recentEatPrey.clear();
    for (const ev of msg.ev) {
      if (ev[0] !== 0) continue;
      this.recentEatPrey.add(Math.round(ev[1] * 10) * 100000 + Math.round(ev[2] * 10));
      if (ev.length >= 5) this.recentEatPrey.add(ev[4]!);
    }

    if (prev) {
      for (const [id, prey] of prev.cells) {
        if (cells.has(id)) continue;
        const key = Math.round(prey[2] * 10) * 100000 + Math.round(prey[3] * 10);
        if (this.recentEatPrey.has(key)) continue;
        let best: CellTuple | null = null;
        let bestD = Infinity;
        for (const eater of cells.values()) {
          if (eater[1] === prey[1]) continue;
          if (eater[6] < prey[6] * 1.05) continue;
          const d = Math.hypot(eater[2] - prey[2], eater[3] - prey[3]);
          if (d > massToRadius(eater[6]) + massToRadius(prey[6]) * 1.8) continue;
          if (d < bestD) {
            bestD = d;
            best = eater;
          }
        }
        if (!best) continue;
        const entry = this.roster.get(prey[1]);
        this.vanished.push({
          preyId: id,
          preyOwnerId: prey[1],
          preyX: prey[2],
          preyY: prey[3],
          preyMass: prey[6],
          eaterId: best[0],
          eaterOwnerId: best[1],
          eaterX: best[2],
          eaterY: best[3],
          color: entry?.color ?? 0,
        });
      }
    }

    this.frames.push({ at: now, tick: msg.t, cells, eject: msg.e });
    if (this.frames.length > FRAME_BUFFER) this.frames.shift();
    this.tick = msg.t;

    if (msg.ev.length) {
      this.events.push(...msg.ev);
      if (this.events.length > EVENT_BUFFER) this.events.splice(0, this.events.length - EVENT_BUFFER);
    }
    this.reconcilePrediction(cells);
  }

  /** Blend the local prediction toward the authoritative pose, extrapolated by the assumed lag. */
  private reconcilePrediction(cells: Map<number, CellTuple>): void {
    const mine = this.localOwnerId();
    for (const id of this.pred.keys()) if (!cells.has(id)) this.pred.delete(id);
    if (mine == null) return;
    for (const c of cells.values()) {
      if (c[1] !== mine) continue;
      const tx = c[2] + c[4] * NET.predictionLeadSec;
      const ty = c[3] + c[5] * NET.predictionLeadSec;
      const p = this.pred.get(c[0]);
      if (!p) {
        this.pred.set(c[0], { x: tx, y: ty, vx: c[4], vy: c[5] });
        continue;
      }
      const ex = tx - p.x;
      const ey = ty - p.y;
      if (Math.hypot(ex, ey) > NET.predictionSnapPx) {
        p.x = tx;
        p.y = ty;
        p.vx = c[4];
        p.vy = c[5];
      } else {
        p.x += ex * 0.3;
        p.y += ey * 0.3;
        p.vx += (c[4] - p.vx) * 0.3;
        p.vy += (c[5] - p.vy) * 0.3;
      }
    }
  }

  /**
   * Display world for this render frame. Which cells exist comes from the
   * newest snapshot (so a living orb never blinks out while the interp window
   * still sits on an older frame). Positions lerp between the two snapshots
   * that bracket `now - interpDelayMs`; the local player's cells follow the
   * predicted pose instead.
   */
  buildDisplay(now: number, dt: number, dirX: number, dirY: number): World | null {
    if (!this.frames.length) return null;
    const latest = this.frames[this.frames.length - 1]!;
    const { a, b, f } = this.pickFrames(now - NET.interpDelayMs);
    const mine = this.localOwnerId();
    const cells: CellState[] = [];
    const owners = this.ownersForDisplay(now);
    const myDash = (owners.find((o) => o.id === mine)?.powers?.dash ?? 0) > 0 ? DASH_SPEED_MUL : 1;

    for (const latestCell of latest.cells.values()) {
      const ownerId = latestCell[1];
      const entry = this.roster.get(ownerId);
      const cb = b.cells.get(latestCell[0]) ?? latestCell;
      const ca = a.cells.get(latestCell[0]);
      const isMine = ownerId === mine;
      let x: number;
      let y: number;
      let vx: number;
      let vy: number;
      if (isMine) {
        let p = this.pred.get(latestCell[0]);
        if (!p) {
          p = { x: latestCell[2], y: latestCell[3], vx: latestCell[4], vy: latestCell[5] };
          this.pred.set(latestCell[0], p);
        }
        stepPose(p, latestCell[6], dirX, dirY, dt, this.arenaW, this.arenaH, myDash);
        x = p.x;
        y = p.y;
        vx = p.vx;
        vy = p.vy;
      } else {
        x = ca ? lerp(ca[2], cb[2], f) : cb[2];
        y = ca ? lerp(ca[3], cb[3], f) : cb[3];
        vx = cb[4];
        vy = cb[5];
      }
      const dm = ca ? lerp(ca[7], cb[7], f) : cb[7];
      cells.push({
        id: latestCell[0],
        ownerId,
        x,
        y,
        prevX: x,
        prevY: y,
        vx,
        vy,
        mass: latestCell[6],
        displayMass: dm,
        prevDisplayMass: dm,
        color: entry?.color ?? 0,
        name: entry?.name ?? 'Orb',
        isPlayer: entry?.isPlayer ?? false,
        personality: entry?.personality ?? null,
        mergeTimer: 0,
        age: 0,
        boost: 0,
        spawnProtect: (latestCell[8] ?? 0) / 10,
      });
    }

    const ejectiles: EjectileState[] = [];
    const prevEject = new Map(a.eject.map((e) => [e[0], e] as const));
    const ejectSrc = latest.eject.length ? latest.eject : b.eject;
    for (const e of ejectSrc) {
      const eb = b.eject.find((x) => x[0] === e[0]) ?? e;
      const ea = prevEject.get(e[0]);
      const x = ea ? lerp(ea[1], eb[1], f) : eb[1];
      const y = ea ? lerp(ea[2], eb[2], f) : eb[2];
      ejectiles.push({
        id: e[0],
        x,
        y,
        prevX: x,
        prevY: y,
        vx: eb[3],
        vy: eb[4],
        mass: eb[5],
        color: eb[6],
        age: 0,
        alive: true,
      });
    }

    if (this.foodDirty) {
      this.foodList = [...this.food.values()];
      this.foodDirty = false;
    }

    const d = this.display;
    d.width = this.arenaW;
    d.height = this.arenaH;
    d.cells = cells;
    d.food = this.foodList;
    d.ejectiles = ejectiles;
    d.viruses = this.viruses;
    d.hotspots = this.hotspots;
    d.beacons = this.beacons;
    d.owners = owners;
    d.setLocalOwner(mine ?? -1);
    d.tick = latest.tick;
    return d;
  }

  private pickFrames(rt: number): { a: Frame; b: Frame; f: number } {
    const fr = this.frames;
    if (rt <= fr[0]!.at) return { a: fr[0]!, b: fr[0]!, f: 0 };
    for (let i = fr.length - 2; i >= 0; i--) {
      const a = fr[i]!;
      if (a.at <= rt) {
        const b = fr[i + 1]!;
        const span = b.at - a.at || 1;
        return { a, b, f: clamp((rt - a.at) / span, 0, 1) };
      }
    }
    const last = fr[fr.length - 1]!;
    return { a: last, b: last, f: 0 };
  }

  /** Host power state for an owner with timers decayed to `now` (defaults when never synced). */
  powersFor(ownerId: number, now: number): OwnerPowers {
    const src = this.powers.get(ownerId);
    if (!src) return defaultOwnerPowers();
    const p = clonePowers(src);
    const elapsed = Math.max(0, (now - this.powersAt) / 1000);
    p.cooldown[0] = Math.max(0, p.cooldown[0] - elapsed);
    p.cooldown[1] = Math.max(0, p.cooldown[1] - elapsed);
    for (const id of TIMED_POWERS) p[id] = Math.max(0, p[id] - elapsed);
    return p;
  }

  private ownersForDisplay(now = performance.now()): OwnerState[] {
    return [...this.roster.values()].map((r) => ({
      id: r.ownerId,
      name: r.name,
      color: r.color,
      isPlayer: r.isPlayer,
      personality: r.personality,
      alive: r.alive,
      score: 0,
      kills: r.kills,
      timeAlive: r.timeAlive,
      sid: r.sid || undefined,
      team: r.team,
      powers: this.powersFor(r.ownerId, now),
    }));
  }

  /** Builds a host world from the last snapshot, used when this client inherits the host role. */
  buildHostWorld(): World {
    const w = new World();
    w.mode = this.mode;
    w.width = this.arenaW;
    w.height = this.arenaH;
    const last = this.frames[this.frames.length - 1];
    w.tick = this.tick;
    w.owners = this.ownersForDisplay(performance.now());
    let maxId = 0;
    if (last) {
      for (const cb of last.cells.values()) {
        const entry = this.roster.get(cb[1]);
        if (!entry) continue;
        maxId = Math.max(maxId, cb[0]);
        w.cells.push({
          id: cb[0],
          ownerId: cb[1],
          x: cb[2],
          y: cb[3],
          prevX: cb[2],
          prevY: cb[3],
          vx: cb[4],
          vy: cb[5],
          mass: cb[6],
          displayMass: cb[7],
          prevDisplayMass: cb[7],
          color: entry.color,
          name: entry.name,
          isPlayer: entry.isPlayer,
          personality: entry.personality,
          mergeTimer: 0,
          age: 0,
          boost: 0,
          spawnProtect: (cb[8] ?? 0) / 10,
        });
      }
      w.ejectiles = last.eject.map((e) => ({
        id: e[0],
        x: e[1],
        y: e[2],
        prevX: e[1],
        prevY: e[2],
        vx: e[3],
        vy: e[4],
        mass: e[5],
        color: e[6],
        age: 0,
        alive: true,
      }));
      for (const e of w.ejectiles) maxId = Math.max(maxId, e.id);
    }
    w.food = [...this.food.values()].map((f) => ({ ...f }));
    w.viruses = this.viruses.map((v) => ({ ...v }));
    w.hotspots = this.hotspots.map((h) => ({
      ...h,
      // Clients only mirrored pose; restore a gentle drift after host takeover.
      vx: h.vx || HOTSPOT.driftSpeed * (Math.random() < 0.5 ? -0.7 : 0.7),
      vy: h.vy || HOTSPOT.driftSpeed * (Math.random() < 0.5 ? -0.7 : 0.7),
    }));
    if (!w.hotspots.length) {
      const margin = HOTSPOT.radius + 280;
      for (let i = 0; i < HOTSPOT.count; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = HOTSPOT.driftSpeed * (0.55 + Math.random() * 0.6);
        w.hotspots.push({
          id: maxId + 50 + i,
          x: margin + Math.random() * (w.width - margin * 2),
          y: margin + Math.random() * (w.height - margin * 2),
          vx: Math.cos(ang) * spd,
          vy: Math.sin(ang) * spd,
          radius: HOTSPOT.radius * (0.85 + Math.random() * 0.35),
        });
      }
    }
    for (const f of w.food) maxId = Math.max(maxId, f.id);
    for (const v of w.viruses) maxId = Math.max(maxId, v.id);
    for (const o of w.owners) maxId = Math.max(maxId, o.id);
    w.nextId = maxId + 1000;
    // Mirror only holds AOI-visible food; fill the rest of the arena into sparse bins.
    w.topUpFood();
    return w;
  }
}

function toFood(f: FoodTuple): FoodState {
  return { id: f[0], x: f[1], y: f[2], mass: f[3], hue: f[4], alive: true };
}

function toVirus(v: VirusTuple): VirusState {
  return { id: v[0], x: v[1], y: v[2], mass: v[3] };
}

function toHotspot(h: HotspotTuple): HotspotState {
  return { id: h[0], x: h[1], y: h[2], vx: 0, vy: 0, radius: h[3] };
}

function toBeacon(b: BeaconTuple): BeaconState {
  return { ownerId: b[0], x: b[1], y: b[2], mass: b[3] };
}

function toRoster(r: RosterTuple): RosterEntry {
  const teamCode = r[9] ?? -1;
  return {
    ownerId: r[0],
    sid: r[1],
    name: r[2],
    color: r[3],
    personality: personalityFromCode(r[4]),
    isPlayer: r[5] === 1,
    alive: r[6] === 1,
    kills: r[7],
    timeAlive: r[8],
    team: teamCode === 0 || teamCode === 1 ? teamCode : null,
  };
}
