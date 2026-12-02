import type { World } from '../sim/world';
import {
  defaultOwnerPowers,
  type BeaconState,
  type BotPersonality,
  type CellState,
  type EjectileState,
  type FoodState,
  type HotspotState,
  type OwnerPowers,
  type SimEvent,
  type VirusState,
} from '../sim/types';
import { powerCode, powerFromCode } from '../shop/runtime';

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
/**
 * Owner power state. Loadout slots are power codes (0 = empty); cooldowns and timers
 * are tenths of a second clamped to 0–255. Flags bit 0 = Rewind ready.
 */
export type PowersTuple = [
  ownerId: number,
  loadA: number,
  loadB: number,
  ch0: number,
  ch1: number,
  cd0Tenths: number,
  cd1Tenths: number,
  flags: number,
  dashT: number,
  magnetT: number,
  shieldT: number,
  ghostT: number,
  gulpT: number,
];
/** Eat carries extra fields so every client can play the same swallow FX. */
export type EventTuple =
  | [kind: number, x: number, y: number, ownerId: number]
  | [kind: number, x: number, y: number, ownerId: number, powerCode: number]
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

export const EVENT_KIND = { eat: 0, virusPop: 1, death: 2, power: 3 } as const;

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
  /** Owners with a loadout or live power timers; sent on change and at beacon cadence. */
  pw?: PowersTuple[];
}

export interface InputMsg {
  s: string;
  dx: number;
  dy: number;
}

export type ActionKind = 'split' | 'eject' | 'respawn' | 'start' | 'pwr0' | 'pwr1' | 'loadout';

export interface ActionMsg {
  s: string;
  a: ActionKind;
  /** `loadout` only: claimed power ids per slot. */
  l?: (string | null)[];
  /** `loadout` only: charges brought per slot (host caps). */
  n?: number[];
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
    else if (e.type === 'power') out.push([EVENT_KIND.power, q1(e.x), q1(e.y), e.ownerId, powerCode(e.power)]);
  }
  return out;
}

const tenths = (sec: number): number => Math.max(0, Math.min(255, Math.ceil(sec * 10)));

function hasPowerState(p: OwnerPowers): boolean {
  return (
    p.loadout[0] != null ||
    p.loadout[1] != null ||
    p.dash > 0 ||
    p.magnet > 0 ||
    p.shield > 0 ||
    p.ghost > 0 ||
    p.gulp > 0
  );
}

export function powersTuple(ownerId: number, p: OwnerPowers): PowersTuple {
  return [
    ownerId,
    powerCode(p.loadout[0]),
    powerCode(p.loadout[1]),
    p.charges[0] | 0,
    p.charges[1] | 0,
    tenths(p.cooldown[0]),
    tenths(p.cooldown[1]),
    p.rewindReady ? 1 : 0,
    tenths(p.dash),
    tenths(p.magnet),
    tenths(p.shield),
    tenths(p.ghost),
    tenths(p.gulp),
  ];
}

/** Every owner whose power state is worth syncing (others decode as defaults). */
export function powersTuples(world: World): PowersTuple[] {
  const out: PowersTuple[] = [];
  for (const o of world.owners) {
    if (o.powers && hasPowerState(o.powers)) out.push(powersTuple(o.id, o.powers));
  }
  return out;
}

/** Change key ignoring timer countdowns: loadout, charges, rewind, and which timers are live. */
export function powersChangeKey(tuples: readonly PowersTuple[]): string {
  let key = '';
  for (const t of tuples) {
    let live = 0;
    for (let i = 8; i < 13; i++) if (t[i]! > 0) live |= 1 << (i - 8);
    key += `${t[0]}:${t[1]}.${t[2]}.${t[3]}.${t[4]}.${t[7]}.${live}.${t[5] > 0 ? 1 : 0}${t[6] > 0 ? 1 : 0};`;
  }
  return key;
}

export function powersFromTuple(t: PowersTuple): OwnerPowers {
  const p = defaultOwnerPowers();
  p.loadout = [powerFromCode(t[1]), powerFromCode(t[2])];
  p.charges = [Math.max(0, t[3] | 0), Math.max(0, t[4] | 0)];
  p.cooldown = [(t[5] ?? 0) / 10, (t[6] ?? 0) / 10];
  p.rewindReady = ((t[7] ?? 0) & 1) === 1;
  p.dash = (t[8] ?? 0) / 10;
  p.magnet = (t[9] ?? 0) / 10;
  p.shield = (t[10] ?? 0) / 10;
  p.ghost = (t[11] ?? 0) / 10;
  p.gulp = (t[12] ?? 0) / 10;
  return p;
}