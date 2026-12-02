import { HAND_SEGMENTS, handTable } from '../render/hand';

const INK = '#2b2622';
const VERMILION = '#e0623d';
const PAPER_CARD = '#fbf7ec';
const BASE = 92;

interface Letter {
  cx: number;
  angle: number;
  dy: number;
  width: number;
  d: string;
}

/**
 * Hand-set lowercase letters: monoline strokes with round ends, each with its own
 * tilt, baseline offset and pen weight. The O is a cell with the same wobble as the
 * in-game outlines.
 */
const LETTERS: Letter[] = [
  { cx: 104, angle: 2, dy: 1, width: 8, d: 'M98 92V50M98 66C98 56 107 50 120 50' },
  { cx: 152, angle: -2, dy: -1.5, width: 7.5, d: 'M134 14L133 92M134 50C148 40 170 44 170 71C170 96 148 98 134 88' },
  { cx: 182, angle: 3, dy: 1, width: 8.5, d: 'M182 50L181 92' },
  { cx: 207, angle: -2.5, dy: -1, width: 7.5, d: 'M194 50L207 92L220 50' },
  { cx: 253, angle: 1.5, dy: 1.5, width: 8, d: 'M253 50C266 50 272 60 272 71C272 84 264 92 253 92C240 92 234 82 234 71C234 60 240 50 253 50Z' },
  { cx: 296, angle: -2, dy: -1, width: 8.5, d: 'M284 92V50M284 66C284 56 293 50 306 50' },
  { cx: 333, angle: 2.5, dy: 1, width: 7.8, d: 'M318 72H348C348 58 341 50 333 50C324 50 318 60 318 71C318 84 325 92 336 92C341 92 346 90 350 86' },
];

function cellO(): string {
  const table = handTable(7);
  const cx = 40;
  const cy = 70;
  const r = 32;
  let d = '';
  for (let i = 0; i < HAND_SEGMENTS; i++) {
    const ang = (i / HAND_SEGMENTS) * Math.PI * 2;
    const rr = r * (1 + table[i]! * 2.2);
    const x = cx + Math.cos(ang) * rr;
    const y = cy + Math.sin(ang) * rr * 0.97;
    d += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return (
    `<g transform="rotate(-4 ${cx} ${cy})">` +
    `<path d="${d}Z" fill="${VERMILION}" stroke="${INK}" stroke-width="6" stroke-linejoin="round"/>` +
    `<path d="M18 62C20 50 28 45 37 43" fill="none" stroke="${PAPER_CARD}" stroke-width="3.6" stroke-linecap="round"/>` +
    `</g>`
  );
}

export function wordmarkSvg(): string {
  const letters = LETTERS.map(
    (l) =>
      `<g transform="rotate(${l.angle} ${l.cx} ${BASE - 21}) translate(0 ${l.dy})">` +
      `<path d="${l.d}" fill="none" stroke="${INK}" stroke-width="${l.width}" stroke-linecap="round" stroke-linejoin="round"/>` +
      `</g>`,
  ).join('');
  const dot = `<circle cx="182" cy="31" r="5.5" fill="${INK}" transform="rotate(3 182 71) translate(0 1)"/>`;
  const swash = `<path d="M26 106C110 102 220 110 340 103" fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round"/>`;
  return (
    `<svg class="wordmark" viewBox="0 0 360 112" role="img" aria-label="Orbivore" focusable="false">` +
    cellO() +
    letters +
    dot +
    swash +
    `</svg>`
  );
}
