import {
  POWER_BY_ID,
  POWER_SLOT_COUNT,
  POWERS,
  type PowerId,
  crumbsForMatch,
} from './catalog';

const STORAGE_KEY = 'orbivore_crumbs_v1';

export interface CrumbWallet {
  crumbs: number;
  /** Owned charges per power. */
  charges: Record<PowerId, number>;
  /** Up to two equipped power ids for the next match (null = empty slot). */
  equipped: (PowerId | null)[];
}

function emptyCharges(): Record<PowerId, number> {
  const charges = {} as Record<PowerId, number>;
  for (const p of POWERS) charges[p.id] = 0;
  return charges;
}

export function defaultWallet(): CrumbWallet {
  return {
    crumbs: 0,
    charges: emptyCharges(),
    equipped: Array.from({ length: POWER_SLOT_COUNT }, () => null),
  };
}

function isPowerId(v: unknown): v is PowerId {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(POWER_BY_ID, v);
}

export function loadWallet(): CrumbWallet {
  const base = defaultWallet();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Partial<CrumbWallet>;
    const crumbs = Math.max(0, Math.floor(Number(parsed.crumbs) || 0));
    const charges = emptyCharges();
    if (parsed.charges && typeof parsed.charges === 'object') {
      for (const p of POWERS) {
        const n = Math.floor(Number((parsed.charges as Record<string, unknown>)[p.id]) || 0);
        charges[p.id] = Math.max(0, n);
      }
    }
    const equipped: (PowerId | null)[] = Array.from({ length: POWER_SLOT_COUNT }, () => null);
    if (Array.isArray(parsed.equipped)) {
      for (let i = 0; i < POWER_SLOT_COUNT; i++) {
        const id = parsed.equipped[i];
        equipped[i] = isPowerId(id) ? id : null;
      }
    }
    // No duplicate equip.
    const seen = new Set<PowerId>();
    for (let i = 0; i < equipped.length; i++) {
      const id = equipped[i];
      if (!id) continue;
      if (seen.has(id) || charges[id] < 1) equipped[i] = null;
      else seen.add(id);
    }
    return { crumbs, charges, equipped };
  } catch {
    return base;
  }
}

export function saveWallet(wallet: CrumbWallet): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(wallet));
  } catch {
    /* private mode / quota */
  }
}

export function buyCharge(wallet: CrumbWallet, id: PowerId): { ok: boolean; reason?: string } {
  const def = POWER_BY_ID[id];
  if (!def) return { ok: false, reason: 'unknown' };
  if (wallet.crumbs < def.price) return { ok: false, reason: 'broke' };
  wallet.crumbs -= def.price;
  wallet.charges[id] = (wallet.charges[id] ?? 0) + 1;
  saveWallet(wallet);
  return { ok: true };
}

export function equipPower(wallet: CrumbWallet, slot: number, id: PowerId | null): { ok: boolean; reason?: string } {
  if (slot < 0 || slot >= POWER_SLOT_COUNT) return { ok: false, reason: 'slot' };
  if (id != null) {
    if (!POWER_BY_ID[id]) return { ok: false, reason: 'unknown' };
    if ((wallet.charges[id] ?? 0) < 1) return { ok: false, reason: 'no-charge' };
    const other = wallet.equipped.findIndex((e, i) => i !== slot && e === id);
    if (other >= 0) wallet.equipped[other] = null;
  }
  wallet.equipped[slot] = id;
  saveWallet(wallet);
  return { ok: true };
}

/** Award crumbs after a match; returns the amount granted. */
export function awardMatch(
  wallet: CrumbWallet,
  peakMass: number,
  timeAliveSec: number,
  rank: number,
): number {
  const gained = crumbsForMatch(peakMass, timeAliveSec, rank);
  wallet.crumbs += gained;
  saveWallet(wallet);
  return gained;
}

/** Consume one inventory charge when a power is spent in a match. */
export function consumeCharge(wallet: CrumbWallet, id: PowerId): boolean {
  if ((wallet.charges[id] ?? 0) < 1) return false;
  wallet.charges[id] -= 1;
  if (wallet.charges[id] < 1) {
    for (let i = 0; i < wallet.equipped.length; i++) {
      if (wallet.equipped[i] === id) wallet.equipped[i] = null;
    }
  }
  saveWallet(wallet);
  return true;
}

/** Loadout the host should honor for this match (only ids the wallet still owns). */
export function matchLoadout(wallet: CrumbWallet): (PowerId | null)[] {
  return wallet.equipped.map((id) => (id && (wallet.charges[id] ?? 0) > 0 ? id : null));
}
