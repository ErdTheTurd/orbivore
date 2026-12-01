/** Tunable game constants — keep serializable sim independent of rendering. */

export const TICK_HZ = 60;
export const TICK_DT = 1 / TICK_HZ;

export const WORLD = {
  width: 5200,
  height: 5200,
  borderPadding: 40,
} as const;

export const FOOD = {
  count: 1750,
  mass: 3.2,
  respawnPerTick: 3.2,
} as const;

export const PLAYER = {
  startMass: 18,
  minMass: 12,
  maxCells: 8,
  /** ~2× min cell so early Space works after a little grazing */
  splitMinMass: 24,
  ejectMinMass: 16,
  ejectMass: 5.5,
  ejectSpeed: 740,
  splitSpeed: 820,
  mergeCooldown: 9.5,
  viewBase: 920,
} as const;

export const VIRUS = {
  count: 22,
  /** Base mass / size of a thorn bush */
  mass: 100,
  /** Cells larger than this (by mass) pop when they hit a virus */
  popMinMass: 55,
  /** How many pieces a popped cell splits into */
  popPieces: 8,
  color: '#3cb85c',
  border: '#1a6b36',
} as const;

export const PHYSICS = {
  /** radius = SCALE * sqrt(mass) */
  radiusScale: 4.2,
  baseSpeed: 340,
  speedMassExponent: 0.38,
  friction: 3.2,
  eatRatio: 1.18,
  eatOverlap: 0.72,
  ejectDecay: 0.982,
  splitDecay: 0.965,
  botCount: 32,
  ejectVisualMinRadius: 11,
} as const;

export const COLORS = {
  arena: '#f4f4f2',
  grid: 'rgba(0, 0, 0, 0.06)',
  border: 'rgba(0, 0, 0, 0.18)',
  ink: '#1a1a1a',
  mute: '#666666',
  panel: 'rgba(28, 28, 28, 0.88)',
  accent: '#2b6cb0',
  danger: '#c53030',
} as const;

/** Flat, bright original palette — not agar's skin set. */
export const CELL_PALETTE = [
  '#e85d4c',
  '#3b82f6',
  '#22a06b',
  '#d97706',
  '#7c3aed',
  '#db2777',
  '#0891b2',
  '#65a30d',
  '#ea580c',
  '#4f46e5',
] as const;
