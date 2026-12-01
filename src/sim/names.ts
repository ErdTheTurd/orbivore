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

export function randomBotName(rng: Rng): string {
  return `${rng.pick(FIRST)} ${rng.pick(LAST)}`;
}

export function randomPersonality(rng: Rng): BotPersonality {
  const r = rng.next();
  if (r < 0.34) return 'timid';
  if (r < 0.67) return 'hunter';
  return 'opportunist';
}
