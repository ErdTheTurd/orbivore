import type { Rng } from './rng';
import type { BotPersonality } from './types';

const FIRST = [
  'Nibble',
  'Blip',
  'Mochi',
  'Puddle',
  'Quark',
  'Drift',
  'Pip',
  'Glimmer',
  'Wisp',
  'Bounce',
  'Marrow',
  'Kelp',
  'Orbit',
  'Bubble',
  'Silt',
  'Nova',
  'Jelly',
  'Plume',
  'Cinder',
  'Tide',
  'Murmur',
  'Speck',
  'Lumen',
  'Fizz',
  'Dapple',
  'Rift',
  'Glow',
  'Mote',
  'Sprout',
  'Zephyr',
] as const;

const LAST = [
  'Gulp',
  'Wobble',
  'Driftwood',
  'Pulse',
  'Nimbus',
  'Ripple',
  'Marrow',
  'Whisper',
  'Bloom',
  'Spark',
  'Tidepool',
  'Orbit',
  'Hush',
  'Crumb',
  'Vortex',
  'Moss',
  'Latch',
  'Skim',
  'Halo',
  'Pebble',
] as const;

/** Visible bot marker — always displayed with a leading space. */
export const BOT_TAG = '[BOT]';
export const BOT_SUFFIX = ` ${BOT_TAG}`;

const BOT_TAG_RE = /\[BOT\]/gi;

/** Removes marker occurrences repeatedly so nested input like `[B[BOT]OT]` cannot reassemble a tag. */
function stripBotTags(raw: string): string {
  let s = raw;
  let prev: string;
  do {
    prev = s;
    s = s.replace(BOT_TAG_RE, '');
  } while (s !== prev);
  return s.replace(/\s+/g, ' ').trim();
}

/** Strip any player-typed [BOT] marker so humans can never impersonate bots. */
export function sanitizePlayerName(raw: string): string {
  let s = stripBotTags(raw);
  if (!s) s = 'Orb';
  return s.slice(0, 16);
}

/** Ensure a bot display name ends with " [BOT]". */
export function formatBotDisplayName(base: string): string {
  const cleaned = stripBotTags(base) || 'Bot';
  return `${cleaned}${BOT_SUFFIX}`;
}

/** Split a stored display name into base + optional bot tag for dual-style drawing. */
export function splitBotLabel(name: string): { base: string; botTag: string | null } {
  const trimmed = name.trim();
  const m = trimmed.match(/^(.*?)\s*\[BOT\]\s*$/i);
  if (m?.[1] != null && /\[BOT\]/i.test(trimmed)) {
    const base = m[1].replace(/\s+/g, ' ').trim();
    return { base: base || 'Bot', botTag: BOT_TAG };
  }
  return { base: trimmed, botTag: null };
}

export function randomBotName(rng: Rng): string {
  return formatBotDisplayName(`${rng.pick(FIRST)} ${rng.pick(LAST)}`);
}

export function randomPersonality(rng: Rng): BotPersonality {
  const r = rng.next();
  // Bias toward hunters/opportunists so solo play stays threatening
  if (r < 0.22) return 'timid';
  if (r < 0.58) return 'hunter';
  return 'opportunist';
}
