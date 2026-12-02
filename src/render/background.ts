import { COLORS, PAPER, TEAM, WORLD } from '../config';

const GRID_WORLD_STEP = 50;
/** The hand-drawn grid repeats every TILE world units, so one tile can be cached and tiled. */
const TILE_CELLS = 10;
const TILE_WORLD = GRID_WORLD_STEP * TILE_CELLS;
const WOBBLE_WORLD = 2.2;

/** Soft off-white paper with a hand-inked grid. The grid is a cached tile, so it costs one fill per frame. */
export class Background {
  private reducedMotion = false;
  private teamMode = false;
  private paper: CanvasPattern | null = null;
  private grid: { pattern: CanvasPattern; key: string } | null = null;

  setReducedMotion(v: boolean): void {
    this.reducedMotion = v;
  }

  setTeamMode(v: boolean): void {
    this.teamMode = v;
  }

  update(_dt: number): void {
    /* static */
  }

  /**
   * Clears the full device-pixel canvas, paints paper + grid in CSS space,
   * then leaves the context in world space (with DPR baked into the transform).
   */
  draw(
    ctx: CanvasRenderingContext2D,
    camX: number,
    camY: number,
    viewW: number,
    viewH: number,
    zoom: number,
    dpr = 1,
    arenaW: number = WORLD.width,
    arenaH: number = WORLD.height,
  ): void {
    // CRITICAL: clear in true device pixels. Filling only CSS-sized extents under
    // an identity transform leaves the rest of a HiDPI canvas uncleared → smear.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = PAPER.paper;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    if (!this.paper) this.paper = makePaperTexture(ctx);
    if (this.paper) {
      ctx.fillStyle = this.paper;
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    }

    const screenStep = GRID_WORLD_STEP * zoom;
    if (screenStep >= 6) {
      const grid = this.gridPattern(ctx, zoom, dpr);
      if (grid) {
        const tx = Math.round(dpr * (viewW / 2 - camX * zoom));
        const ty = Math.round(dpr * (viewH / 2 - camY * zoom));
        grid.pattern.setTransform(new DOMMatrix([1, 0, 0, 1, tx, ty]));
        ctx.fillStyle = grid.pattern;
        ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
      }
    }

    // World border: a hand-drawn wall, DPR is part of the camera matrix so strokes stay crisp
    ctx.setTransform(
      zoom * dpr,
      0,
      0,
      zoom * dpr,
      dpr * (viewW / 2 - camX * zoom),
      dpr * (viewH / 2 - camY * zoom),
    );

    if (this.teamMode) {
      const mid = arenaW * 0.5;
      ctx.fillStyle = TEAM.wash[0];
      ctx.fillRect(0, 0, mid, arenaH);
      ctx.fillStyle = TEAM.wash[1];
      ctx.fillRect(mid, 0, arenaW - mid, arenaH);
      // Soft midline so the halves read without a harsh cut
      ctx.strokeStyle = 'rgba(43, 38, 34, 0.08)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(mid, 8);
      ctx.lineTo(mid, arenaH - 8);
      ctx.stroke();
    }

    ctx.strokeStyle = COLORS.border;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    traceWall(ctx, arenaW, arenaH);
    ctx.stroke();
  }

  /** Re-renders the tile only when zoom or DPR changes; panning just moves the pattern origin. */
  private gridPattern(
    ctx: CanvasRenderingContext2D,
    zoom: number,
    dpr: number,
  ): { pattern: CanvasPattern; key: string } | null {
    const fade = this.reducedMotion
      ? 1
      : Math.min(1, Math.max(0.35, (GRID_WORLD_STEP * zoom - 6) / 18));
    const key = `${zoom}|${dpr}|${fade}`;
    if (this.grid?.key === key) return this.grid;
    const px = Math.max(8, Math.round(TILE_WORLD * zoom * dpr));
    const tile = document.createElement('canvas');
    tile.width = px;
    tile.height = px;
    const g = tile.getContext('2d');
    if (!g) return null;
    const k = px / TILE_WORLD;
    g.setTransform(k, 0, 0, k, 0, 0);
    g.strokeStyle = COLORS.grid;
    g.globalAlpha = fade;
    g.lineWidth = 1 / (zoom * dpr);
    g.lineCap = 'round';
    g.beginPath();
    for (let i = 0; i < TILE_CELLS; i++) {
      strokeLine(g, i, true);
      strokeLine(g, i, false);
    }
    g.stroke();
    g.getImageData(0, 0, 1, 1);
    const pattern = ctx.createPattern(tile, 'repeat');
    if (!pattern) return null;
    this.grid = { pattern, key };
    return this.grid;
  }
}

/**
 * Traces one grid line inside the tile with periodic wobble and a short pen lift.
 * Everything is a function of tile-local world coordinates so the tile repeats seamlessly.
 */
function strokeLine(g: CanvasRenderingContext2D, index: number, vertical: boolean): void {
  const phase = hash(index * 2 + (vertical ? 1 : 0)) / 0xffffffff;
  const lift = 60 + (hash(index * 5 + (vertical ? 3 : 7)) % 300);
  const liftLen = 4 + (hash(index * 11 + (vertical ? 2 : 9)) % 6);
  const at = index * GRID_WORLD_STEP;
  const steps = 40;
  const wobbleAt = (t: number) =>
    WOBBLE_WORLD *
    (0.66 * Math.sin((2 * Math.PI * t) / TILE_WORLD + phase * 6.28) +
      0.34 * Math.sin((4 * Math.PI * t) / TILE_WORLD + phase * 3.1));
  for (let segment = 0; segment < 2; segment++) {
    const from = segment === 0 ? 0 : lift + liftLen;
    const to = segment === 0 ? lift : TILE_WORLD;
    if (to <= from) continue;
    for (let s = 0; s <= steps; s++) {
      const t = from + ((to - from) * s) / steps;
      const x = vertical ? at + wobbleAt(t) : t;
      const y = vertical ? t : at + wobbleAt(t);
      if (s === 0) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
  }
}

function hash(n: number): number {
  let x = (n * 2654435761) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 2246822519) >>> 0;
  x ^= x >>> 13;
  return x >>> 0;
}

function traceWall(ctx: CanvasRenderingContext2D, arenaW: number = WORLD.width, arenaH: number = WORLD.height): void {
  const inset = 12;
  const x0 = inset;
  const y0 = inset;
  const x1 = arenaW - inset;
  const y1 = arenaH - inset;
  const step = 60;
  const corners: Array<[number, number, number, number, number]> = [
    [x0, y0, x1, y0, 0.3],
    [x1, y0, x1, y1, 1.9],
    [x1, y1, x0, y1, 3.1],
    [x0, y1, x0, y0, 4.7],
  ];
  let first = true;
  for (const [ax, ay, bx, by, seed] of corners) {
    const len = Math.hypot(bx - ax, by - ay);
    const n = Math.max(2, Math.ceil(len / step));
    const nx = (by - ay) / len;
    const ny = -(bx - ax) / len;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const d = 2.2 * Math.sin(t * 9.1 + seed) + 1.1 * Math.sin(t * 23.7 + seed * 2);
      const x = ax + (bx - ax) * t + nx * d;
      const y = ay + (by - ay) * t + ny * d;
      if (first) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      first = false;
    }
  }
  ctx.closePath();
}

function makePaperTexture(ctx: CanvasRenderingContext2D): CanvasPattern | null {
  const size = 160;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const g = c.getContext('2d');
  if (!g) return null;
  for (let i = 0; i < 260; i++) {
    const h = hash(i + 991);
    const x = h % size;
    const y = hash(h) % size;
    const a = 0.025 + (hash(h + 3) % 40) / 1000;
    g.fillStyle = `rgba(43, 38, 34, ${a})`;
    g.fillRect(x, y, 1 + (h % 2), 1);
  }
  return ctx.createPattern(c, 'repeat');
}
