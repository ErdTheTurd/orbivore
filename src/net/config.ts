import { PHYSICS } from '../config';

/** Public, browser-safe Supabase project. The project is shared, so all channels are namespaced. */
export const SUPABASE_URL = 'https://qhiddojozadcdafzaptx.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_CLr8K1b9RJwGGDkqMtnQYg__fYYarZa';

/**
 * Channel namespace for FFA rooms.
 * Bumped to `:v2:` after the 8200 arena landed so clients never join a stale
 * pre-resize host still sitting on the old `orbivore:room:` pool (those hosts
 * clamped movement and pellets to 5200×5200 while new clients drew an 8200 wall).
 */
export const ROOM_CHANNEL_PREFIX = 'orbivore:room:v2:';
/** Team-mode rooms are a separate pool so FFA stays unchanged. */
export const TEAM_ROOM_CHANNEL_PREFIX = 'orbivore:room:team:v2:';
export const ROOM_CAPACITY = 12;
export const ROOM_POOL_SIZE = 40;
export const JOIN_TIMEOUT_MS = 6000;
/** Wall-clock lobby length. Host owns the absolute start timestamp so every client shares one clock. */
export const LOBBY_MS = 60_000;
/** How often the host rebroadcasts lobby state so late joiners and skewed clients stay aligned. */
export const LOBBY_REBROADCAST_MS = 1000;

export const NET = {
  /** Host sends a snapshot every N simulation ticks (60 / 4 = 15 Hz). */
  ticksPerSnapshot: 4,
  /** Full food + viruses resync interval for late-joining or lossy clients. */
  fullResyncMs: 15000,
  /** Remote cells are drawn this far behind the newest snapshot for smooth motion. */
  interpDelayMs: 100,
  /** Rough one-way lag used to extrapolate the authoritative pose for local prediction. */
  predictionLeadSec: 0.1,
  /** Local prediction snaps (instead of easing) when the authoritative pose drifts this far. */
  predictionSnapPx: 240,
  /** Input resend cadence while steering changes, and heartbeat while idle. */
  inputMinIntervalMs: 66,
  inputHeartbeatMs: 250,
  /** Host drops a remote direction that has not been refreshed for this long. */
  inputStaleMs: 1500,
  /**
   * Owner-centroid beacons for off-screen arrows, attached every N snapshots
   * (~15 Hz / 4 ≈ 3.75 Hz). Coarse quantization keeps the payload tiny.
   */
  beaconEvery: 4,
} as const;

/** Bots make room for humans: a lone player sees the full field, a full room only a few bots. */
export function botTargetFor(humans: number): number {
  return Math.max(6, PHYSICS.botCount - humans * 2);
}
