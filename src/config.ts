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
  /** Small cells move briskly; mass slowdown is gentle (classic genre). */
  baseSpeed: 760,
  speedMassExponent: 0.22,
  /**
   * Steer snap rate (1/s). High enough that velocity tracks the pointer with
   * almost no lag — classic genre feel, not floaty glide.
   */
  friction: 28,
  /**
   * Screen-space CSS px beyond the cell's on-screen radius where speed hits
   * full. Independent of zoom — only slows when the cursor is nearly on the cell.
   */
  pointerFullSpeedMarginPx: 40,
  /** Soft leftover of split/eject launch (per tick multiplier). */
  splitDecay: 0.965,
  eatRatio: 1.18,
  eatOverlap: 0.72,
  ejectDecay: 0.984,
  botCount: 32,
  ejectVisualMinRadius: 11,
  /** Display-mass ease rate (1/s) toward true mass. */
  displayMassRate: 9.5,
  /** Same-owner merge glide attract strength. */
  mergeAttract: 2.4,
} as const;

export const CAMERA = {
  /** Critically-damped follow frequency (Hz). */
  followFreq: 3.4,
  zoomFreq: 2.6,
  /** Extra framing pad so all player pieces stay on screen. */
  framePad: 1.42,
  minZoom: 0.28,
  maxZoom: 1.35,
} as const;

export const COLORS = {
  arena: '#f2f3f0',
  grid: 'rgba(40, 55, 45, 0.055)',
  border: 'rgba(40, 55, 45, 0.16)',
  ink: '#1a1a1a',
  mute: '#5c6570',
  panel: 'rgba(24, 28, 32, 0.82)',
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
