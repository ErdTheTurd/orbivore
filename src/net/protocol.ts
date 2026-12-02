import type { World } from '../sim/world';
import type {
  BeaconState,
  BotPersonality,
  CellState,
  EjectileState,
  FoodState,
  HotspotState,
  SimEvent,
  VirusState,
} from '../sim/types';

/*
 * Compact wire format. Arrays instead of objects keep per-snapshot payloads small;
 * positions are rounded to 0.1 world units and masses to 0.01.
 */
export type CellTuple = [
  id: number,
  ownerId: number,
  x: number,
  y: number,
  vx: number,
  vy: number,
  mass: number,
  displayMass: number,
  /** Spawn-protect tenths of a second (0 = none). */
  protectTenths: number,
];
export type FoodTuple = [id: number, x: number, y: number, mass: number, hue: number];
export type EjectTuple = [id: number, x: number, y: number, vx: number, vy: number, mass: number, color: number];
export type VirusTuple = [id: number, x: number, y: number, mass: number];
export type HotspotTuple = [id: number, x: number, y: number, radius: number];
/** Owner centroid for off-screen arrows — coarse position, whole-mass. */
export type BeaconTuple = [ownerId: number, x: number, y: number, mass: number];
export type RosterTuple = [
  ownerId: number,
  sid: string,
  name: string,
  color: number,
  personality: number,
  isPlayer: number,
  alive: number,
  kills: number,
  timeAlive: number,
  /** -1 = FFA / unassigned; 0 = Red; 1 = Blue. */
  team: number,
];
/** Eat carries extra fields so every client can play the same swallow FX. */
export type EventTuple =
  | [kind: number, x: number, y: number, ownerId: number]
  | [
      kind: number,
      x: number,
      y: number,
      ownerId: number,
      eaterId: number,
      preyMass: number,
      preyColor: number,
      eaterX: number,
      eaterY: number,
    ];

export const EVENT_KIND = { eat: 0, virusPop: 1, death: 2 } as const;

export interface SnapshotMsg {
  /** Host simulation tick. */
  t: number;
  /** Host session id. Clients ignore snapshots from anyone else. */
  h: string;
  /** Host arena size — clients must clamp/predict/draw against these, not a local constant. */
  ww: number;
  wh: number;
  c: CellTuple[];
  r: RosterTuple[];
  e: EjectTuple[];
  /** Food added since the previous snapshot, and ids eaten since then. */
  fa: FoodTuple[];
  fr: number[];
  ev: EventTuple[];
  /** Present on resync and join snapshots: the complete food and virus sets. */
  full?: { f: FoodTuple[]; v: VirusTuple[] };
  /** Slow-drifting pellet hotspots (tiny; sent every snap). */
  hs?: HotspotTuple[];
  /** Low-rate owner centroids for off-screen arrows (~2–4 Hz). */
  fb?: BeaconTuple[];
}

export interface InputMsg {
  s: string;
  dx: number;
  dy: number;
}

export type ActionKind = 'split' | 'eject' | 'respawn' | 'start';

export interface ActionMsg {
  s: string;
  a: ActionKind;
}

export type MatchPhase = 'lobby' | 'playing';

/** Host-owned room phase. `startsAt` is a Date.now() wall-clock deadline shared by every client. */
export interface LobbyMsg {
  h: string;
  phase: MatchPhase;
  startsAt: number;
  /** Present on team-mode rooms so clients can paint lobby seats. */
  mode?: 'ffa' | 'teams';
  /** sid → team id (0 red / 1 blue). Host-authored; empty in FFA. */
  teams?: Record<string, number>;
  /** Host arena size so lobby clients agree before the first snapshot. */
  ww?: number;
  wh?: number;
}

export interface PresenceMeta {
  sid: string;
  name: string;
  joinedAt: number;
}

const PERSONALITIES: (BotPersonality | null)[] = [null, 'timid', 'hunter', 'opportunist'];

export function personalityCode(p: BotPersonality | null): number {
  const i = PERSONALITIES.indexOf(p);
  return i < 0 ? 0 : i;
}

export function personalityFromCode(code: number): BotPersonality | null {
  return PERSONALITIES[code] ?? null;
}

const q1 = (v: number): number => Math.round(v * 10) / 10;
const q2 = (v: number): number => Math.round(v * 100) / 100;
/** Beacon positions are quantized to 1 world unit — plenty for edge arrows. */
const q0 = (v: number): number => Math.round(v);

export function cellTuple(c: CellState): CellTuple {
  return [
    c.id,
    c.ownerId,
    q1(c.x),
    q1(c.y),
    q1(c.vx),
    q1(c.vy),
    q2(c.mass),
    q2(c.displayMass),
    Math.round((c.spawnProtect ?? 0) * 10),
  ];
}

export function foodTuple(f: FoodState): FoodTuple {
  return [f.id, q1(f.x), q1(f.y), q2(f.mass), Math.round(f.hue)];
}

export function ejectTuple(e: EjectileState): EjectTuple {
  return [e.id, q1(e.x), q1(e.y), q1(e.vx), q1(e.vy), q2(e.mass), e.color];
}

export function virusTuple(v: VirusState): VirusTuple {
  return [v.id, q1(v.x), q1(v.y), q2(v.mass)];
}

export function hotspotTuple(h: HotspotState): HotspotTuple {
  return [h.id, q1(h.x), q1(h.y), q1(h.radius)];
}

export function beaconTuple(b: BeaconState): BeaconTuple {
  return [b.ownerId, q0(b.x), q0(b.y), q0(b.mass)];
}

/** One mass-weighted centroid per living owner — cheap arrow targets. */
export function ownerBeacons(world: World): BeaconState[] {
  const byOwner = new Map<number, { x: number; y: number; m: number }>();
  for (const c of world.cells) {
    const cur = byOwner.get(c.ownerId);
    if (cur) {
      cur.x += c.x * c.mass;
      cur.y += c.y * c.mass;
      cur.m += c.mass;
    } else {
      byOwner.set(c.ownerId, { x: c.x * c.mass, y: c.y * c.mass, m: c.mass });
    }
  }
  const out: BeaconState[] = [];
  for (const [ownerId, v] of byOwner) {
    if (v.m <= 0) continue;
    out.push({ ownerId, x: v.x / v.m, y: v.y / v.m, mass: v.m });
  }
  return out;
}

export function rosterFor(world: World, sidOf: (ownerId: number) => string): RosterTuple[] {
  const out: RosterTuple[] = [];
  for (const o of world.owners) {
    const hasCells = world.ownerHasCells(o.id);
    if (!o.isPlayer && !hasCells) continue;
    out.push([
      o.id,
      sidOf(o.id),
      o.name,
      o.color,
      personalityCode(o.personality),
      o.isPlayer ? 1 : 0,
      o.alive ? 1 : 0,
      o.kills,
      Math.round(o.timeAlive),
      o.team == null ? -1 : o.team,
    ]);
  }
  return out;
}

export function eventTuples(events: SimEvent[]): EventTuple[] {
  const out: EventTuple[] = [];
  for (const e of events) {
    if (e.type === 'eat') {
      out.push([
        EVENT_KIND.eat,
        q1(e.x),
        q1(e.y),
        e.eaterOwnerId,
        e.eaterId,
        q2(e.preyMass),
        e.preyColor | 0,
        q1(e.eaterX),
        q1(e.eaterY),
      ]);
    } else if (e.type === 'virusPop') out.push([EVENT_KIND.virusPop, q1(e.x), q1(e.y), e.ownerId]);
    else if (e.type === 'death') out.push([EVENT_KIND.death, q1(e.x), q1(e.y), e.ownerId]);
  }
  return out;
}