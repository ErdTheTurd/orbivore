import { PLAYER } from '../config';
import { defaultOwnerPowers, type OwnerPowers, type OwnerState } from '../sim/types';
import { HEADSTART_MASS, POWER_BY_ID, POWER_SLOT_COUNT, type PowerId } from './catalog';

/** Wire codes for loadout slots (0 = empty). Order is part of the protocol. */
export const POWER_IDS: Readonly<Record<PowerId, number>> = Object.freeze({
  dash: 1,
  magnet: 2,
  shield: 3,
  headstart: 4,
  ghost: 5,
  gulp: 6,
  rewind: 7,
});

const POWER_BY_CODE: readonly (PowerId | null)[] = [null, 'dash', 'magnet', 'shield', 'headstart', 'ghost', 'gulp', 'rewind'];

/** Most charges a single slot may bring into one match. */
export const MATCH_CHARGE_CAP = 3;

/** Timed powers that live on OwnerPowers as seconds remaining. */
export type TimedPowerId = 'dash' | 'magnet' | 'shield' | 'ghost' | 'gulp';
export const TIMED_POWERS: readonly TimedPowerId[] = ['dash', 'magnet', 'shield', 'ghost', 'gulp'];

export function isPowerId(v: unknown): v is PowerId {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(POWER_BY_ID, v);
}

export function powerCode(id: string | null | undefined): number {
  return isPowerId(id) ? POWER_IDS[id] : 0;
}

export function powerFromCode(code: number): PowerId | null {
  return POWER_BY_CODE[code | 0] ?? null;
}

export function ensurePowers(owner: OwnerState): OwnerPowers {
  owner.powers ??= defaultOwnerPowers();
  return owner.powers;
}

export function clonePowers(p: OwnerPowers): OwnerPowers {
  return { ...p, loadout: [p.loadout[0], p.loadout[1]], charges: [p.charges[0], p.charges[1]], cooldown: [p.cooldown[0], p.cooldown[1]] };
}

/**
 * Replace an owner's match loadout. Unknown ids and duplicates are dropped; each slot
 * gets `counts[i]` charges (default 1) capped at MATCH_CHARGE_CAP. Timers reset.
 */
export function applyMatchLoadout(
  owner: OwnerState,
  loadout: readonly (string | null | undefined)[],
  counts?: readonly number[],
): OwnerPowers {
  const p = defaultOwnerPowers();
  const seen = new Set<PowerId>();
  for (let i = 0; i < POWER_SLOT_COUNT; i++) {
    const id = loadout[i];
    if (!isPowerId(id) || seen.has(id)) continue;
    const raw = counts?.[i];
    const n = raw == null ? 1 : Math.floor(Number(raw) || 0);
    const charges = Math.max(0, Math.min(MATCH_CHARGE_CAP, n));
    if (charges < 1) continue;
    seen.add(id);
    p.loadout[i] = id;
    p.charges[i] = charges;
  }
  p.rewindReady = slotOf(p, 'rewind') >= 0;
  owner.powers = p;
  return p;
}

/** Slot index holding `id` with charges left, or -1. */
export function slotOf(p: OwnerPowers | undefined, id: PowerId): number {
  if (!p) return -1;
  for (let i = 0; i < POWER_SLOT_COUNT; i++) {
    if (p.loadout[i] === id && p.charges[i]! > 0) return i;
  }
  return -1;
}

export function hasHeadstart(owner: OwnerState): boolean {
  return slotOf(owner.powers, 'headstart') >= 0;
}

/** Spawn mass for a human; does not consume the Head Start charge (see takeHeadstart). */
export function spawnMassFor(owner: OwnerState): number {
  return hasHeadstart(owner) ? HEADSTART_MASS : PLAYER.startMass;
}

/** Spawn mass, spending one Head Start charge when it applies. */
export function takeHeadstart(owner: OwnerState): number {
  const p = owner.powers;
  const slot = slotOf(p, 'headstart');
  if (!p || slot < 0) return PLAYER.startMass;
  p.charges[slot] = p.charges[slot]! - 1;
  return HEADSTART_MASS;
}

/** Re-arm Rewind for a fresh life when a charge is still equipped. */
export function rearmRewind(owner: OwnerState): void {
  const p = owner.powers;
  if (p) p.rewindReady = slotOf(p, 'rewind') >= 0;
}

export function clearPowerTimers(p: OwnerPowers): void {
  for (const id of TIMED_POWERS) p[id] = 0;
}

export function tickPowers(owners: readonly OwnerState[], dt: number): void {
  for (const o of owners) {
    const p = o.powers;
    if (!p) continue;
    p.cooldown[0] = Math.max(0, p.cooldown[0] - dt);
    p.cooldown[1] = Math.max(0, p.cooldown[1] - dt);
    for (const id of TIMED_POWERS) if (p[id] > 0) p[id] = Math.max(0, p[id] - dt);
  }
}

/** Whether slot `slot` could fire right now (ignores alive state). */
export function canActivate(p: OwnerPowers | undefined, slot: number): boolean {
  if (!p || slot < 0 || slot >= POWER_SLOT_COUNT) return false;
  const id = p.loadout[slot];
  if (!isPowerId(id)) return false;
  const def = POWER_BY_ID[id];
  if (def.passive || def.onDeath) return false;
  return p.charges[slot]! > 0 && p.cooldown[slot]! <= 0;
}

export function gulpMul(owner: OwnerState | undefined): number {
  return (owner?.powers?.gulp ?? 0) > 0 ? 2 : 1;
}

export function isShielded(owner: OwnerState | undefined): boolean {
  return (owner?.powers?.shield ?? 0) > 0;
}

export function isGhost(owner: OwnerState | undefined): boolean {
  return (owner?.powers?.ghost ?? 0) > 0;
}

export function isDashing(owner: OwnerState | undefined): boolean {
  return (owner?.powers?.dash ?? 0) > 0;
}

export function isMagnet(owner: OwnerState | undefined): boolean {
  return (owner?.powers?.magnet ?? 0) > 0;
}
