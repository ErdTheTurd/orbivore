/**
 * Hand-drawn panel art. Each panel's border, paper fill, grain and hard offset
 * shadow are rendered as one SVG and set as a pseudo-element background, so the
 * shapes can be irregular without changing layout. Geometry is seeded, so a
 * given panel keeps the same outline across resizes and reloads.
 */

const INK = '#2b2622';
const CARD = '#fbf7ec';
const SHEET = '#efe7d3';
const OCHRE = '#efb24a';
const STROKE = 2.5;

export type InkKind = 'menu' | 'leader' | 'chip' | 'lobby';

const MARGIN: Record<InkKind, { t: number; r: number; b: number; l: number }> = {
  menu: { t: 8, r: 12, b: 12, l: 8 },
  leader: { t: 6, r: 12, b: 12, l: 6 },
  chip: { t: 4, r: 12, b: 12, l: 6 },
  lobby: { t: 16, r: 12, b: 12, l: 8 },
};

type Pt = [number, number];

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function wave(rnd: () => number): (s: number) => number {
  const k1 = 0.03 + rnd() * 0.03;
  const k2 = 0.09 + rnd() * 0.08;
  const p1 = rnd() * Math.PI * 2;
  const p2 = rnd() * Math.PI * 2;
  return (s) => 0.65 * Math.sin(s * k1 + p1) + 0.35 * Math.sin(s * k2 + p2);
}

function edge(out: Pt[], x0: number, y0: number, x1: number, y1: number, amp: number, f: (s: number) => number, step: number): void {
  const len = Math.hypot(x1 - x0, y1 - y0);
  if (len < 0.5) return;
  const n = Math.max(1, Math.round(len / step));
  const nx = -(y1 - y0) / len;
  const ny = (x1 - x0) / len;
  for (let i = 0; i < n; i++) {
    const t = i / n;
    const off = amp * f(t * len + x0 * 0.5 + y0 * 0.25);
    out.push([x0 + (x1 - x0) * t + nx * off, y0 + (y1 - y0) * t + ny * off]);
  }
}

function roundedPts(
  w: number,
  h: number,
  radii: [number, number, number, number],
  amp: number,
  step: number,
  rnd: () => number,
): Pt[] {
  const [tl, tr, br, bl] = radii;
  const f = wave(rnd);
  const out: Pt[] = [];
  const arc = (cx: number, cy: number, rad: number, a0: number, a1: number) => {
    const steps = Math.max(3, Math.round((Math.abs(a1 - a0) * rad) / 2.5));
    for (let i = 0; i < steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      out.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
    }
  };
  arc(tl, tl, tl, Math.PI, Math.PI * 1.5);
  edge(out, tl, 0, w - tr, 0, amp, f, step);
  arc(w - tr, tr, tr, Math.PI * 1.5, Math.PI * 2);
  edge(out, w, tr, w, h - br, amp, f, step);
  arc(w - br, h - br, br, 0, Math.PI / 2);
  edge(out, w - br, h, bl, h, amp, f, step);
  arc(bl, h - bl, bl, Math.PI / 2, Math.PI);
  edge(out, 0, h - bl, 0, tl, amp, f, step);
  return out;
}

function toPath(pts: Pt[]): string {
  return (
    'M' +
    pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join('L') +
    'Z'
  );
}

/** Menu card: soft corners with bowed sides, the shape of a folded index card. */
function menuBody(w: number, h: number, rnd: () => number): Pt[] {
  return roundedPts(w, h, [22, 18, 24, 16], 1.8, 4, rnd);
}

/** Leaderboard: a torn-off sheet, rough top edge and square lower corners. */
function leaderBody(w: number, h: number, rnd: () => number): Pt[] {
  const pts = roundedPts(w, h, [2, 2, 4, 4], 0.7, 4, rnd);
  return pts.map(([x, y]) => {
    if (y < 3 && x > 3 && x < w - 3) return [x, y + (rnd() - 0.5) * 3.4] as Pt;
    return [x, y] as Pt;
  });
}

/** Score chip: a ticket with half-round notches cut into both ends. */
function chipBody(w: number, h: number, rnd: () => number): Pt[] {
  const r = Math.min(12, h / 2);
  const pts = roundedPts(w, h, [r, r, r, r], 0.5, 1.5, rnd);
  const mid = h / 2;
  const notch = 6;
  return pts.map(([x, y]) => {
    const dy = y - mid;
    if (Math.abs(dy) >= notch) return [x, y] as Pt;
    const inset = Math.sqrt(notch * notch - dy * dy);
    if (x < 1.6) return [inset, y] as Pt;
    if (x > w - 1.6) return [w - inset, y] as Pt;
    return [x, y] as Pt;
  });
}

/** Lobby card: rounded, uneven corners; the tape pieces are added separately. */
function lobbyBody(w: number, h: number, rnd: () => number): Pt[] {
  return roundedPts(w, h, [24, 14, 20, 26], 1.1, 4, rnd);
}

function bodyFor(kind: InkKind, w: number, h: number, rnd: () => number): Pt[] {
  switch (kind) {
    case 'menu':
      return menuBody(w, h, rnd);
    case 'leader':
      return leaderBody(w, h, rnd);
    case 'chip':
      return chipBody(w, h, rnd);
    case 'lobby':
      return lobbyBody(w, h, rnd);
  }
}

function tapes(kind: InkKind, w: number): string {
  if (kind !== 'lobby') return '';
  const tape = (cx: number, cy: number, deg: number, len: number) =>
    `<rect x="${cx - len / 2}" y="${cy - 8}" width="${len}" height="16" fill="${OCHRE}" fill-opacity="0.72" transform="rotate(${deg} ${cx} ${cy})"/>`;
  return tape(34, -1, -10, 58) + tape(w - 36, -2, 8, 54);
}

/**
 * Shadow treatment differs per panel so the HUD does not share one
 * "wobbly border + hard offset" motif everywhere.
 * - menu: hard ink block shadow (pinned card)
 * - leader: double outline, no fill shadow (torn scrap)
 * - chip: soft sheet underlay, small offset
 * - lobby: no offset shadow — the tape holds it up
 */
function shadowLayer(kind: InkKind, d: string): string {
  switch (kind) {
    case 'menu':
      return `<path d="${d}" transform="translate(5 6)" fill="${INK}"/>`;
    case 'leader':
      return (
        `<path d="${d}" transform="translate(3 3)" fill="none" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round" opacity="0.55"/>` +
        `<path d="${d}" transform="translate(1.5 1.5)" fill="none" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round" opacity="0.35"/>`
      );
    case 'chip':
      return `<path d="${d}" transform="translate(3 3)" fill="${SHEET}"/>`;
    case 'lobby':
      return '';
  }
}

/** Builds the complete SVG for one panel at a given CSS size. */
export function panelSvg(kind: InkKind, w: number, h: number, seed: number): string {
  const m = MARGIN[kind];
  const W = Math.round(w + m.l + m.r);
  const H = Math.round(h + m.t + m.b);
  const pts = bodyFor(kind, w, h, rng(seed));
  const d = toPath(pts);
  const grainOpacity = kind === 'leader' ? 0.28 : kind === 'chip' ? 0.16 : 0.22;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<defs><filter id="g" x="0" y="0" width="100%" height="100%">` +
    `<feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed="${seed}"/>` +
    `<feColorMatrix type="matrix" values="0 0 0 0 0.17  0 0 0 0 0.15  0 0 0 0 0.13  0 0 0 -2.4 1.1"/>` +
    `<feComposite in2="SourceGraphic" operator="in"/></filter></defs>` +
    `<g transform="translate(${m.l} ${m.t})">` +
    shadowLayer(kind, d) +
    `<path d="${d}" fill="${CARD}"/>` +
    `<path d="${d}" fill="#000" filter="url(#g)" opacity="${grainOpacity}"/>` +
    tapes(kind, w) +
    `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${STROKE}" stroke-linejoin="round"/>` +
    `</g></svg>`
  );
}

/**
 * Sets the art on every `[data-ink]` element under root and keeps it current
 * as the panel resizes. The art lives on ::after, so layout and text are unchanged.
 */
export function mountInkPanels(root: HTMLElement): void {
  const apply = (el: HTMLElement): void => {
    const kind = el.dataset.ink as InkKind;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    if (!kind || w < 8 || h < 8) return;
    const key = `${w}x${h}`;
    if (el.dataset.inkSize === key) return;
    el.dataset.inkSize = key;
    const m = MARGIN[kind];
    const seed = Number(el.dataset.inkSeed ?? 1);
    const svg = panelSvg(kind, w, h, seed);
    el.style.setProperty('--ink-art', `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
    el.style.setProperty('--ink-inset', `-${m.t}px -${m.r}px -${m.b}px -${m.l}px`);
  };
  const targets = root.querySelectorAll<HTMLElement>('[data-ink]');
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) apply(entry.target as HTMLElement);
  });
  targets.forEach((el) => {
    observer.observe(el);
    apply(el);
  });
}
