export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export function parseHex(hex: string): Rgb {
  const h = hex.replace('#', '');
  return {
    r: parseInt(h.slice(0, 2), 16),
    g: parseInt(h.slice(2, 4), 16),
    b: parseInt(h.slice(4, 6), 16),
  };
}

/** Linear blend of two hex colors; t = 0 keeps `a`, t = 1 gives `b`. */
export function mixHex(a: string, b: string, t: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  const k = Math.max(0, Math.min(1, t));
  const r = Math.round(x.r + (y.r - x.r) * k);
  const g = Math.round(x.g + (y.g - x.g) * k);
  const bl = Math.round(x.b + (y.b - x.b) * k);
  return `rgb(${r},${g},${bl})`;
}

export function shadeHex(hex: string, t: number): string {
  const { r, g, b } = parseHex(hex);
  return `rgb(${Math.round(r * t)},${Math.round(g * t)},${Math.round(b * t)})`;
}
