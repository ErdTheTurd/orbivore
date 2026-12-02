import { CELL_PALETTE, PAPER } from '../config';
import { mixHex, shadeHex } from './color';
import { HAND_SEGMENTS, HAND_TABLES, HAND_VARIANTS, traceHand } from './hand';

/** Pellets are cached as small supersampled sprites: one per hue, shape variant and radius bucket. */
const SUPER = 3;
export const PELLET_VARIANTS = 3;
const RADIUS_STEPS_PER_UNIT = 4;
/** Pellets are tiny: a stronger wobble keeps them from reading as vector circles. */
const PELLET_WOBBLE = 2.4;

export function pelletHueIndex(hue: number): number {
  const h = ((hue % 360) + 360) % 360;
  return Math.floor((h / 360) * CELL_PALETTE.length) % CELL_PALETTE.length;
}

interface Sprite {
  canvas: HTMLCanvasElement;
  half: number;
}

export class PelletSprites {
  private cache = new Map<number, Sprite>();

  /** Draws a hand-inked pellet centred at (x, y) in the current world transform. */
  draw(
    ctx: CanvasRenderingContext2D,
    colorIdx: number,
    variant: number,
    x: number,
    y: number,
    r: number,
  ): void {
    const bucket = Math.max(1, Math.round(r * RADIUS_STEPS_PER_UNIT));
    const key = ((colorIdx * PELLET_VARIANTS + variant) << 12) | bucket;
    let sprite = this.cache.get(key);
    if (!sprite) {
      sprite = build(colorIdx, variant, bucket / RADIUS_STEPS_PER_UNIT);
      this.cache.set(key, sprite);
    }
    ctx.drawImage(sprite.canvas, x - sprite.half, y - sprite.half, sprite.half * 2, sprite.half * 2);
  }
}

function build(colorIdx: number, variant: number, r: number): Sprite {
  const cell = CELL_PALETTE[colorIdx]!;
  const pad = Math.max(1.1, r * 0.2);
  const half = r * 1.12 + pad;
  const px = Math.ceil(half * 2 * SUPER);
  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const g = canvas.getContext('2d')!;
  g.setTransform(SUPER, 0, 0, SUPER, px / 2, px / 2);
  const table = HAND_TABLES[(colorIdx * PELLET_VARIANTS + variant) % HAND_VARIANTS]!;
  traceHand(g, r, table, null, 0, HAND_SEGMENTS, PELLET_WOBBLE);
  g.fillStyle = mixHex(cell, PAPER.card, 0.06);
  g.fill();
  g.strokeStyle = shadeHex(cell, 0.6);
  g.lineWidth = pad;
  g.lineJoin = 'round';
  g.stroke();
  return { canvas, half };
}
