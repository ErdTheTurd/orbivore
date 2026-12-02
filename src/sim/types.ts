import type { TeamId } from '../config';

export type BotPersonality = 'timid' | 'hunter' | 'opportunist';
export type { TeamId };

export interface CellState {
  id: number;
  ownerId: number;
  x: number;
  y: number;
  /** Previous-tick pose for render interpolation */
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  mass: number;
  /** Visual mass that eases toward mass */
  displayMass: number;
  prevDisplayMass: number;
  color: number;
  name: string;
  isPlayer: boolean;
  personality: BotPersonality | null;
  mergeTimer: number;
  age: number;
  /** Impulse leftover from split/eject boost */
  boost: number;
  /** Seconds of spawn protection remaining (fresh spawn only). */
  spawnProtect: number;
}

export interface FoodState {
  id: number;
  x: number;
  y: number;
  mass: number;
  hue: number;
  alive: boolean;
}

export interface EjectileState {
  id: number;
  x: number;
  y: number;
  prevX: number;
  prevY: number;
  vx: number;
  vy: number;
  mass: number;
  color: number;
  age: number;
  alive: boolean;
}

/** Ink bur hazard — pops oversized cells into pieces. */
export interface VirusState {
  id: number;
  x: number;
  y: number;
  mass: number;
}

/** Slow-drifting pellet hotspot (sim-only; clients infer density from food). */
export interface HotspotState {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
}

/** Low-rate owner centroid for off-screen arrows (display / wire). */
export interface BeaconState {
  ownerId: number;
  x: number;
  y: number;
  mass: number;
}

/** Active power-up timers (seconds remaining) and match loadout on an owner. */
export interface OwnerPowers {
  /** Equipped power ids for this match (host-validated). */
  loadout: [string | null, string | null];
  /** Remaining charges for the two equipped slots this match. */
  charges: [number, number];
  /** Per-slot cooldown remaining (seconds). */
  cooldown: [number, number];
  dash: number;
  magnet: number;
  shield: number;
  ghost: number;
  gulp: number;
  /** Rewind still available this life/match. */
  rewindReady: boolean;
  /** Death pose for rewind. */
  deathX: number;
  deathY: number;
  deathMass: number;
}

export interface OwnerState {
  id: number;
  name: string;
  color: number;
  isPlayer: boolean;
  personality: BotPersonality | null;
  alive: boolean;
  score: number;
  kills: number;
  timeAlive: number;
  /** Anonymous per-session id for multiplayer humans; undefined for bots and offline play. */
  sid?: string;
  /** Teams mode only; null in free-for-all. */
  team: TeamId | null;
  /** Power-up loadout + active timers; omitted on legacy snapshots. */
  powers?: OwnerPowers;
}

export function defaultOwnerPowers(): OwnerPowers {
  return {
    loadout: [null, null],
    charges: [0, 0],
    cooldown: [0, 0],
    dash: 0,
    magnet: 0,
    shield: 0,
    ghost: 0,
    gulp: 0,
    rewindReady: false,
    deathX: 0,
    deathY: 0,
    deathMass: 0,
  };
}

export interface WorldSnapshot {
  tick: number;
  seed: number;
  rngState: number;
  nextId: number;
  cells: CellState[];
  food: FoodState[];
  ejectiles: EjectileState[];
  viruses: VirusState[];
  hotspots: HotspotState[];
  owners: OwnerState[];
  foodDebt: number;
  width: number;
  height: number;
}

export type SimEvent =
  | {
      type: 'eat';
      eaterId: number;
      eaterOwnerId: number;
      preyId: number;
      preyOwnerId: number;
      massGained: number;
      x: number;
      y: number;
      preyMass: number;
      preyColor: number;
      eaterX: number;
      eaterY: number;
    }
  | {
      type: 'eatFood';
      eaterId: number;
      massGained: number;
      x: number;
      y: number;
      eaterX: number;
      eaterY: number;
      eaterRadius: number;
      color: number;
    }
  | { type: 'split'; ownerId: number; parentId: number; childId: number }
  | {
      type: 'merge';
      ownerId: number;
      aId: number;
      bId: number;
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      fromMass: number;
      toMass: number;
      color: number;
    }
  | { type: 'eject'; ownerId: number; x: number; y: number }
  | { type: 'death'; ownerId: number; x: number; y: number; mass: number }
  | { type: 'spawn'; ownerId: number; x: number; y: number }
  | { type: 'virusPop'; ownerId: number; cellId: number; x: number; y: number }
  | { type: 'power'; ownerId: number; power: string; x: number; y: number }
  | { type: 'splitDenied'; ownerId: number; reason: 'mass' | 'maxCells' }
  | { type: 'ejectDenied'; ownerId: number; reason: 'mass' };
