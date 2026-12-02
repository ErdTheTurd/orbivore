import { HAND_SEGMENTS, handTable } from '../render/hand';

const INK = '#2b2622';
const INK_SHADOW = '#6f655a';
const VERMILION = '#e0623d';
const PAPER_CARD = '#fbf7ec';
const OCHRE = '#efb24a';

type Pt = [number, number];

/**
 * Builds a filled outline around a centerline with a per-vertex half-width.
 * Thick downstrokes and thin entries/exits come from the width array, not a
 * stroked line — so the logo never looks like a monoline font.
 */
function taperPath(pts: Pt[], half: number[]): string {
  const n = pts.length;
  if (n < 2) return '';
  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const [x, y] = pts[i]!;
    const prev = pts[Math.max(0, i - 1)]!;
    const next = pts[Math.min(n - 1, i + 1)]!;
    let dx = next[0] - prev[0];
    let dy = next[1] - prev[1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const nx = -dy;
    const ny = dx;
    const w = half[i]!;
    left.push([x + nx * w, y + ny * w]);
    right.push([x - nx * w, y - ny * w]);
  }
  const cap = (p: Pt, q: Pt, r: number, outward: Pt): string => {
    const mid: Pt = [
      p[0] * 0.5 + q[0] * 0.5 + outward[0] * r * 0.9,
      p[1] * 0.5 + q[1] * 0.5 + outward[1] * r * 0.9,
    ];
    return `Q${mid[0].toFixed(1)} ${mid[1].toFixed(1)} ${q[0].toFixed(1)} ${q[1].toFixed(1)}`;
  };
  const sDir = normalize(sub(pts[1]!, pts[0]!));
  const eDir = normalize(sub(pts[n - 1]!, pts[n - 2]!));
  let d = `M${left[0]![0].toFixed(1)} ${left[0]![1].toFixed(1)}`;
  for (let i = 1; i < n; i++) d += `L${left[i]![0].toFixed(1)} ${left[i]![1].toFixed(1)}`;
  d += cap(left[n - 1]!, right[n - 1]!, half[n - 1]!, eDir);
  for (let i = n - 2; i >= 0; i--) d += `L${right[i]![0].toFixed(1)} ${right[i]![1].toFixed(1)}`;
  d += cap(right[0]!, left[0]!, half[0]!, [-sDir[0], -sDir[1]]);
  return d + 'Z';
}

function sub(a: Pt, b: Pt): Pt {
  return [a[0] - b[0], a[1] - b[1]];
}

function normalize(v: Pt): Pt {
  const l = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / l, v[1] / l];
}

function cubic(
  p0: Pt,
  p1: Pt,
  p2: Pt,
  p3: Pt,
  steps: number,
  w0: number,
  w1: number,
  ease: (t: number) => number = (t) => t,
): { pts: Pt[]; half: number[] } {
  const pts: Pt[] = [];
  const half: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
    const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
    pts.push([x, y]);
    half.push(w0 + (w1 - w0) * ease(t));
  }
  return { pts, half };
}

function line(a: Pt, b: Pt, steps: number, w0: number, w1: number): { pts: Pt[]; half: number[] } {
  const pts: Pt[] = [];
  const half: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    half.push(w0 + (w1 - w0) * t);
  }
  return { pts, half };
}

function join(...parts: { pts: Pt[]; half: number[] }[]): { pts: Pt[]; half: number[] } {
  const pts: Pt[] = [];
  const half: number[] = [];
  for (const part of parts) {
    const start = pts.length === 0 ? 0 : 1;
    for (let i = start; i < part.pts.length; i++) {
      pts.push(part.pts[i]!);
      half.push(part.half[i]!);
    }
  }
  return { pts, half };
}

function pathEl(d: string, fill: string, cls = ''): string {
  return `<path class="${cls}" d="${d}" fill="${fill}"/>`;
}

/** Shadow + ink for one filled stroke. Shadow is a flat offset in a darker palette tone. */
function inkStroke(d: string): string {
  return (
    `<path class="wm-shadow" d="${d}" fill="${INK_SHADOW}" transform="translate(2.2 2.6)"/>` +
    pathEl(d, INK, 'wm-ink')
  );
}

function stroke(...parts: { pts: Pt[]; half: number[] }[]): string {
  const all = join(...parts);
  return inkStroke(taperPath(all.pts, all.half));
}

/**
 * Hand-lettered "rbivore" — filled tapered paths, near-touching joins, each
 * letter a slightly different shape. The leading O is a separate drawn cell.
 */
function letterR(): string {
  // Ascender stem (thick downstroke) + shoulder into a short arm that near-touches the b.
  const stem = line([102, 16], [100, 94], 10, 2.8, 5.4);
  const arm = cubic([100, 54], [118, 46], [136, 48], [142, 58], 10, 2.2, 3.8);
  return stroke(stem) + stroke(arm);
}

function letterB(): string {
  // Tall stem + one open bowl that finishes near the i.
  const stem = line([152, 14], [149, 94], 12, 3.0, 5.6);
  const bowl = join(
    cubic([149, 52], [170, 42], [190, 48], [188, 66], 10, 2.0, 4.4),
    cubic([188, 66], [186, 86], [168, 96], [150, 88], 10, 4.4, 2.4),
  );
  return stroke(stem) + stroke(bowl);
}

function letterI(): string {
  const stem = line([208, 48], [206, 94], 8, 2.6, 5.2);
  const dotPts: Pt[] = [
    [205, 30],
    [210, 24],
    [216, 28],
    [214, 36],
    [208, 36],
    [205, 30],
  ];
  const dotHalf = [2.6, 3.2, 2.8, 2.4, 2.2, 2.6];
  return stroke(stem) + inkStroke(taperPath(dotPts, dotHalf));
}

function letterV(): string {
  // Left thin→thick, right thick→thin; apex sits on the baseline.
  const left = line([226, 48], [242, 94], 9, 2.4, 5.6);
  const right = line([242, 94], [264, 46], 9, 5.6, 2.2);
  return stroke(left, right);
}

function letterO(): string {
  // Closed oval with pressure that thickens on the right downstroke.
  const a = cubic([294, 50], [316, 46], [328, 60], [324, 76], 10, 2.2, 4.6);
  const b = cubic([324, 76], [318, 96], [292, 100], [276, 84], 10, 4.6, 3.2);
  const c = cubic([276, 84], [264, 68], [270, 50], [294, 50], 10, 3.2, 2.2);
  return stroke(a, b, c);
}

function letterR2(): string {
  // Short r: stem from x-height + a lighter ear that reaches toward the e.
  const stem = line([344, 48], [342, 94], 8, 2.6, 5.2);
  const ear = cubic([342, 54], [358, 44], [376, 48], [378, 60], 9, 2.0, 3.4);
  return stroke(stem) + stroke(ear);
}

function letterE(): string {
  // Classic single-stroke e: thin crossbar entry, heavy right downstroke, light exit.
  const cross = line([392, 70], [436, 66], 7, 1.8, 3.0);
  const bowl = join(
    cubic([436, 66], [452, 58], [450, 44], [428, 42], 9, 3.0, 4.2),
    cubic([428, 42], [402, 42], [388, 56], [392, 72], 9, 4.2, 3.4),
    cubic([392, 72], [398, 92], [420, 102], [446, 94], 11, 3.4, 5.0),
    cubic([446, 94], [458, 90], [462, 82], [458, 76], 6, 3.2, 1.6),
  );
  return stroke(cross, bowl);
}

function cellO(): string {
  const table = handTable(7);
  const cx = 44;
  const cy = 68;
  const r = 34;
  let d = '';
  for (let i = 0; i < HAND_SEGMENTS; i++) {
    const ang = (i / HAND_SEGMENTS) * Math.PI * 2 - 0.35;
    const rr = r * (1 + table[i]! * 2.4);
    const x = cx + Math.cos(ang) * rr;
    const y = cy + Math.sin(ang) * rr * 0.96;
    d += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  d += 'Z';
  // Tiny pellet the cell is mid-swallow.
  const pellet = 'M64 48C68 46 72 50 70 54C68 58 62 56 64 48Z';
  const tick = taperPath(
    [
      [24, 58],
      [30, 50],
      [40, 46],
    ],
    [1.3, 2.1, 1.1],
  );
  return (
    `<g transform="rotate(-5 ${cx} ${cy})">` +
    `<path class="wm-shadow" d="${d}" fill="${INK_SHADOW}" transform="translate(2.2 2.6)"/>` +
    pathEl(d, VERMILION, 'wm-ink') +
    `<path class="wm-ink" d="${d}" fill="none" stroke="${INK}" stroke-width="5.5" stroke-linejoin="round"/>` +
    pathEl(pellet, OCHRE, 'wm-ink') +
    `<path class="wm-ink" d="${pellet}" fill="none" stroke="${INK}" stroke-width="2.2" stroke-linejoin="round"/>` +
    pathEl(tick, PAPER_CARD, 'wm-ink') +
    `</g>`
  );
}

function swash(): string {
  // Underline flourish: thin entry, heavy belly, thin exit with an upward flick.
  const a = cubic([22, 114], [130, 106], [280, 122], [455, 110], 28, 1.2, 1.2);
  const half = a.half.map((_, i) => {
    const t = i / (a.half.length - 1);
    return 1.1 + 2.6 * Math.sin(t * Math.PI);
  });
  const flick = cubic([455, 110], [472, 106], [480, 98], [476, 92], 7, 2.2, 0.9);
  return inkStroke(taperPath(a.pts, half)) + stroke(flick);
}

/** Outer class is animated; inner group keeps the letter's hand tilt. */
function letter(cls: string, rotate: string, content: string): string {
  return `<g class="${cls}"><g transform="${rotate}">${content}</g></g>`;
}

export function wordmarkSvg(): string {
  return (
    `<svg class="wordmark" viewBox="0 0 500 130" role="img" aria-label="Orbivore" focusable="false">` +
    letter('wm-o', '', cellO()) +
    letter('wm-r', 'rotate(2.2 120 70)', letterR()) +
    letter('wm-b', 'rotate(-2 170 70) translate(0 -1)', letterB()) +
    letter('wm-i', 'rotate(3 210 70)', letterI()) +
    letter('wm-v', 'rotate(-2.5 244 70) translate(0 1)', letterV()) +
    letter('wm-o2', 'rotate(1.5 298 70)', letterO()) +
    letter('wm-r2', 'rotate(-2.2 358 70)', letterR2()) +
    letter('wm-e', 'rotate(2.4 420 70) translate(0 1)', letterE()) +
    letter('wm-swash-g', '', swash()) +
    `</svg>`
  );
}

/** Compact favicon: the cell O with a tiny pellet, no word. */
export function faviconSvg(): string {
  const table = handTable(7);
  const cx = 32;
  const cy = 32;
  const r = 22;
  let d = '';
  for (let i = 0; i < HAND_SEGMENTS; i++) {
    const ang = (i / HAND_SEGMENTS) * Math.PI * 2 - 0.35;
    const rr = r * (1 + table[i]! * 2.2);
    const x = cx + Math.cos(ang) * rr;
    const y = cy + Math.sin(ang) * rr * 0.96;
    d += `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  d += 'Z';
  const pellet = 'M42 22C45 20 48 23 46 26C44 29 40 27 42 22Z';
  const tick = 'M18 26C20 20 26 17 32 16';
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<path d="${d}" fill="${VERMILION}" stroke="${INK}" stroke-width="4" stroke-linejoin="round"/>` +
    `<path d="${pellet}" fill="${OCHRE}" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>` +
    `<path d="${tick}" fill="none" stroke="${PAPER_CARD}" stroke-width="2.4" stroke-linecap="round"/>` +
    `</svg>`
  );
}

/** Install the simplified cell favicon (replaces the old flat circle). */
export function mountFavicon(): void {
  const href = `data:image/svg+xml,${encodeURIComponent(faviconSvg())}`;
  let link = document.querySelector<HTMLLinkElement>("link[rel='icon']");
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  link.type = 'image/svg+xml';
  link.href = href;
}
