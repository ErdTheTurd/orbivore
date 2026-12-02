/**
 * Hand-inked outline tables. Each variant is a fixed, mean-zero radial wobble
 * (a few low harmonics plus a little grain) so outlines read as drawn, not as
 * perfect vector circles. Tables are static: they never animate, so reduced
 * motion keeps the same imperfect edge.
 */

export const HAND_SEGMENTS = 48;
export const HAND_VARIANTS = 24;

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return ((s >>> 0) % 100000) / 100000;
  };
}

function buildTables(): Float32Array[] {
  const out: Float32Array[] = [];
  for (let v = 0; v < HAND_VARIANTS; v++) {
    const rnd = rng(0x9e3779b1 * (v + 7));
    const harmonics = [2, 3, 4, 5, 7].map((k) => ({
      k,
      a: (k <= 3 ? 0.024 : 0.009) * (0.5 + rnd()),
      p: rnd() * Math.PI * 2,
    }));
    const t = new Float32Array(HAND_SEGMENTS);
    let mean = 0;
    for (let i = 0; i < HAND_SEGMENTS; i++) {
      const ang = (i / HAND_SEGMENTS) * Math.PI * 2;
      let d = 0;
      for (const h of harmonics) d += h.a * Math.sin(h.k * ang + h.p);
      d += (rnd() - 0.5) * 0.01;
      t[i] = d;
      mean += d;
    }
    mean /= HAND_SEGMENTS;
    for (let i = 0; i < HAND_SEGMENTS; i++) t[i]! -= mean;
    out.push(t);
  }
  return out;
}

export const HAND_TABLES: readonly Float32Array[] = buildTables();

export function handTable(id: number): Float32Array {
  return HAND_TABLES[Math.abs(id) % HAND_VARIANTS]!;
}

/**
 * Traces a radial outline centred on the current origin. `offsets` are optional
 * absolute radial displacements (jelly); `from`/`count` trace a partial arc so a
 * caller can stroke a heavier pen stroke over part of the rim. `amp` scales the
 * wobble; small pellets need more of it to read as hand-made at all.
 */
export function traceHand(
  ctx: CanvasRenderingContext2D,
  r: number,
  table: Float32Array,
  offsets: Float32Array | null = null,
  from = 0,
  count = HAND_SEGMENTS,
  amp = 1,
): void {
  ctx.beginPath();
  for (let n = 0; n <= count; n++) {
    const i = (from + n) % HAND_SEGMENTS;
    const ang = (i / HAND_SEGMENTS) * Math.PI * 2;
    const rr = r * (1 + table[i]! * amp) + (offsets ? offsets[i]! : 0);
    const x = Math.cos(ang) * rr;
    const y = Math.sin(ang) * rr;
    if (n === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  if (count >= HAND_SEGMENTS) ctx.closePath();
}
