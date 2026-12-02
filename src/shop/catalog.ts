/** Power-up catalog: prices tuned so a couple of matches buy something. */

export type PowerId =
  | 'dash'
  | 'magnet'
  | 'shield'
  | 'headstart'
  | 'ghost'
  | 'gulp'
  | 'rewind';

export interface PowerDef {
  id: PowerId;
  name: string;
  blurb: string;
  /** Crumbs per charge. */
  price: number;
  /** Active duration in seconds (0 = instant / passive). */
  duration: number;
  /** Seconds before that slot can fire again. */
  cooldown: number;
  /** Passive: applied at spawn instead of on key press. */
  passive?: boolean;
  /** Consumed on death rather than on a hotkey. */
  onDeath?: boolean;
}

export const POWERS: readonly PowerDef[] = [
  {
    id: 'dash',
    name: 'Dash',
    blurb: 'A short speed burst with a squish stretch.',
    price: 28,
    duration: 0.55,
    cooldown: 4.5,
  },
  {
    id: 'magnet',
    name: 'Magnet',
    blurb: 'Pulls nearby pellets for 6 seconds.',
    price: 42,
    duration: 6,
    cooldown: 10,
  },
  {
    id: 'shield',
    name: 'Bubble Shield',
    blurb: "Can't be eaten for 4 seconds.",
    price: 55,
    duration: 4,
    cooldown: 14,
  },
  {
    id: 'headstart',
    name: 'Head Start',
    blurb: 'Spawn a bit bigger next match.',
    price: 36,
    duration: 0,
    cooldown: 0,
    passive: true,
  },
  {
    id: 'ghost',
    name: 'Ghost',
    blurb: 'Slip through ink burs for 8 seconds.',
    price: 48,
    duration: 8,
    cooldown: 16,
  },
  {
    id: 'gulp',
    name: 'Double Gulp',
    blurb: 'Pellets give 2× mass for 15 seconds.',
    price: 44,
    duration: 15,
    cooldown: 18,
  },
  {
    id: 'rewind',
    name: 'Rewind',
    blurb: 'Respawn once where you died, keeping some mass.',
    price: 70,
    duration: 0,
    cooldown: 0,
    onDeath: true,
  },
] as const;

export const POWER_BY_ID: Record<PowerId, PowerDef> = Object.fromEntries(
  POWERS.map((p) => [p.id, p]),
) as Record<PowerId, PowerDef>;

export const POWER_SLOT_COUNT = 2;

/** Mass multiplier when Head Start is equipped. */
export const HEADSTART_MASS = 32;

/** Fraction of peak mass kept on Rewind (clamped). */
export const REWIND_MASS_KEEP = 0.45;
export const REWIND_MASS_MIN = 18;
export const REWIND_MASS_MAX = 90;

/** Dash impulse scale on top of normal speed. */
export const DASH_SPEED_MUL = 2.6;

/** Magnet pull radius and strength. */
export const MAGNET_RADIUS = 420;
export const MAGNET_PULL = 520;

/**
 * Rough earn table (crumbs per match):
 * - mass: floor(peakMass * 0.35)
 * - time: floor(timeAliveSec * 0.55)
 * - rank: 1st 40 · 2nd 28 · 3rd 18 · 4–8 10 · else 4
 * A short farmy solo run (~peak 80, 45s, mid rank) ≈ 28+24+10 ≈ 62 crumbs.
 */
export function crumbsForMatch(peakMass: number, timeAliveSec: number, rank: number): number {
  const mass = Math.floor(Math.max(0, peakMass) * 0.35);
  const time = Math.floor(Math.max(0, timeAliveSec) * 0.55);
  let place = 4;
  if (rank <= 1) place = 40;
  else if (rank === 2) place = 28;
  else if (rank === 3) place = 18;
  else if (rank <= 8) place = 10;
  return Math.max(0, mass + time + place);
}
