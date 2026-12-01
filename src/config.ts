/** Tunable game constants — keep serializable sim independent of rendering. */

export const TICK_HZ = 60;
export const TICK_DT = 1 / TICK_HZ;

export const WORLD = {
  width: 5200,
  height: 5200,
  borderPadding: 40,
} as const;

export const FOOD = {
  count: 1100,
  mass: 1.25,
  respawnPerTick: 2.0,
} as const;

export const PLAYER = {
  startMass: 18,
  minMass: 12,
  maxCells: 8,
  splitMinMass: 36,
  /** Low enough that early-game W / Eject actually works */
  ejectMinMass: 16,
  ejectMass: 5.5,
  ejectSpeed: 740,
  splitSpeed: 820,
  mergeCooldown: 9.5,
  viewBase: 920,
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
  /** Minimum visual radius for ejectiles (world units) */
  ejectVisualMinRadius: 9,
} as const;

export const COLORS = {
  bgDeep: '#071018',
  bgMid: '#0e2433',
  accent: '#26d0ce',
  accentHot: '#ff7a59',
  accentGold: '#f0c75e',
  ink: '#e8f4f8',
  mute: '#7a98a8',
  danger: '#ff5e78',
  safe: '#5ee0a0',
} as const;

export const CELL_PALETTE = [
  '#26d0ce',
  '#5ec8ff',
  '#7ae0b0',
  '#f0c75e',
  '#ff9a6b',
  '#c48bff',
  '#ff7a9a',
  '#8ad4ff',
  '#6ee7c5',
  '#ffd27a',
] as const;
