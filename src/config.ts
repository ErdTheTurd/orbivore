/** Tunable game constants — keep serializable sim independent of rendering. */

export const TICK_HZ = 60;
export const TICK_DT = 1 / TICK_HZ;

/**
 * Arena footprint. Before: 5200² ≈ 27.0M area.
 * After: 8200² ≈ 67.2M area (~2.49×). Linear scale ≈ 1.58×.
 */
export const WORLD: { width: number; height: number; borderPadding: number } = {
  width: 8200,
  height: 8200,
  borderPadding: 40,
};

/**
 * Pellet budget scales with area so density stays comparable to the old map.
 * Before: 1750 on 27.0M (~64.7 / M). After: 4200 on 67.2M (~62.5 / M).
 */
export const FOOD = {
  count: 4200,
  mass: 3.2,
  respawnPerTick: 7.5,
} as const;

/** Slow-drifting pellet hotspots that give the mid-game somewhere to aim. */
export const HOTSPOT = {
  count: 5,
  radius: 520,
  /** Fraction of respawns biased into a hotspot. */
  bias: 0.3,
  driftSpeed: 28,
} as const;

/** Short pellet lines dropped on open ground between hotspots. */
export const TRAIL = {
  /** Fraction of respawns that start a trail instead of a single pellet. */
  chance: 0.1,
  length: 6,
  /** World units between trail pellets. */
  spacing: 75,
  /** Trail pellets are a little smaller than a normal bloom. */
  massScale: 0.7,
} as const;

export const PLAYER = {
  startMass: 18,
  minMass: 12,
  maxCells: 8,
  /** ~2× min cell so early Space works after a little grazing */
  splitMinMass: 24,
  ejectMinMass: 16,
  ejectMass: 5.5,
  ejectSpeed: 680,
  splitSpeed: 760,
  mergeCooldown: 9.5,
  viewBase: 1000,
} as const;

/**
 * Seconds of spawn protection after a fresh spawn / respawn.
 * Split / bur-pop pieces do not inherit protection.
 */
export const SPAWN = {
  protectSec: 3.6,
  /** Prefer placing spawns at least this far from other living cells. */
  clearRadius: 900,
  margin: 640,
} as const;

/**
 * Ink burs — hand-inked blot hazards that shatter oversized cells.
 * Same gameplay niche as classic “viruses”, original paper-and-ink look.
 */
export const VIRUS = {
  count: 30,
  /** Base mass / size of an ink bur */
  mass: 100,
  /** Cells larger than this (by mass) pop when they hit a bur */
  popMinMass: 55,
  /** How many pieces a popped cell splits into */
  popPieces: 8,
  color: '#c45a3a',
  ink: '#2b2622',
  wash: '#efb24a',
} as const;

export const PHYSICS = {
  /** radius = SCALE * sqrt(mass) */
  radiusScale: 4.2,
  /**
   * Before: baseSpeed 760 / exponent 0.22.
   * After: slightly slower small cells, smoother mass falloff.
   * Friction stays high so steering remains snappy.
   */
  baseSpeed: 620,
  speedMassExponent: 0.28,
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
  /**
   * Bots only chase prey when this much bigger than eatRatio allows.
   * Keeps early bots farming instead of hyper-aggro duels.
   */
  botHuntMargin: 1.45,
} as const;

export const CAMERA = {
  /** Critically-damped follow frequency (Hz). */
  followFreq: 3.2,
  zoomFreq: 2.4,
  /** Extra framing pad so all player pieces stay on screen. */
  framePad: 1.42,
  minZoom: 0.22,
  maxZoom: 1.35,
} as const;

/** Interest radius for host food snapshot culling (world units). */
export const NET_AOI = {
  /** Pad beyond the camera extent so food streams in before it is on screen. */
  foodPad: 500,
  minRadius: 1600,
  /** Reaches the corner of a tall phone viewport (about 2.2:1), not just the width. */
  reach: 1.25,
} as const;

/** Off-screen player arrows (edge indicators). */
export const ARROWS = {
  /** Max arrows drawn at once (nearest first). */
  max: 8,
  /** Screen-edge padding for the arrow tip (room for the paper chip). */
  pad: 32,
  /** Multiplier on the base arrow size so arrows read at a glance. */
  scale: 1.8,
  /** Seconds between re-measuring HUD panels that arrows must avoid. */
  hudRefresh: 0.25,
  /** Ease rate toward the clamped edge position (1/s). */
  ease: 14,
  /** Fade rate for appear / disappear (1/s). */
  fade: 10,
  /** Bots render a bit quieter than humans. */
  botAlpha: 0.72,
  /** Show a tiny name when the arrow is large enough. */
  showNames: true,
} as const;

/** Display face for canvas labels and UI; loaded from self-hosted Baloo 2 (SIL OFL). */
export const FONT_STACK = '"Baloo 2", system-ui, sans-serif';

/**
 * Hand-picked ink-and-paper palette. Every visible color in the game comes from
 * here: 8 cell hues, pellets tint from the same hues, and UI uses paper + ink.
 */
export const PAPER = {
  paper: '#f4efe2',
  card: '#fbf7ec',
  sheet: '#efe7d3',
  ink: '#2b2622',
  inkSoft: '#6f655a',
  ochre: '#efb24a',
  vermilion: '#e0623d',
  danger: '#b8402a',
  cornflower: '#4f78b8',
  teal: '#3c9a8a',
} as const;

export const COLORS = {
  arena: PAPER.paper,
  grid: 'rgba(43, 38, 34, 0.085)',
  border: PAPER.ink,
  ink: PAPER.ink,
  mute: PAPER.inkSoft,
  panel: PAPER.card,
  accent: PAPER.cornflower,
  danger: PAPER.danger,
} as const;

/** Cell hues, ordered so neighbouring spawn indices contrast. */
export const CELL_PALETTE = [
  '#e0623d',
  '#4f78b8',
  '#86a94f',
  '#efb24a',
  '#8a5a9b',
  '#3c9a8a',
  '#e4879f',
  '#5d6f83',
] as const;

/** Team mode: hand-picked red / blue from the limited palette (indices into CELL_PALETTE). */
export const TEAM = {
  red: 0 as const,
  blue: 1 as const,
  labels: ['Red Team', 'Blue Team'] as const,
  /** Subtle arena-half tints (paper wash, not neon). */
  wash: ['rgba(224, 98, 61, 0.055)', 'rgba(79, 120, 184, 0.055)'] as const,
} as const;

export type TeamId = typeof TEAM.red | typeof TEAM.blue;
export type GameMode = 'ffa' | 'teams';
