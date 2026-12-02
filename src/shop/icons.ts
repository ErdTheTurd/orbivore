import type { PowerId } from './catalog';

/** Lumpy biscuit crumb used next to every crumb amount. */
export function crumbIconSvg(): string {
  return `<svg class="crumb-ico" viewBox="0 0 32 32" aria-hidden="true"><path d="M7 14c1-5 6-8 11-7 5 0 8 4 8 9 1 5-3 9-8 9-4 1-8 0-10-3-2-2-2-5-1-8z" fill="#efb24a" stroke="#2b2622" stroke-width="2.2" stroke-linejoin="round"/><circle cx="13" cy="14" r="1.6" fill="#2b2622"/><circle cx="19" cy="12" r="1.3" fill="#2b2622"/><circle cx="18" cy="19" r="1.7" fill="#2b2622"/><circle cx="12" cy="20" r="1.1" fill="#2b2622"/><path d="M24 7l2-2M27 10l2-1" stroke="#2b2622" stroke-width="1.8" stroke-linecap="round"/></svg>`;
}

/** Hand-drawn SVG icons — organic strokes, limited palette, no glow/emoji. */
export function powerIconSvg(id: PowerId): string {
  const ink = '#2b2622';
  const paper = '#fbf7ec';
  const ochre = '#efb24a';
  const coral = '#e0623d';
  const teal = '#3c9a8a';
  const blue = '#4f78b8';
  const leaf = '#86a94f';
  switch (id) {
    case 'dash':
      return `<svg viewBox="0 0 64 64" aria-hidden="true"><ellipse cx="28" cy="32" rx="16" ry="11" fill="${coral}" stroke="${ink}" stroke-width="2.4"/><path d="M40 22c8 4 14 7 18 10c-4 3-10 6-18 10" fill="none" stroke="${ink}" stroke-width="2.4" stroke-linecap="round"/><path d="M12 32h14" stroke="${ink}" stroke-width="2.2" stroke-linecap="round"/></svg>`;
    case 'magnet':
      return `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M18 18v16c0 10 8 18 14 18s14-8 14-18V18" fill="none" stroke="${ink}" stroke-width="3" stroke-linecap="round"/><path d="M18 18h10v12c0 4 2 8 4 8s4-4 4-8V18h10" fill="${blue}" stroke="${ink}" stroke-width="2.2"/><circle cx="20" cy="44" r="3" fill="${ochre}"/><circle cx="44" cy="48" r="2.4" fill="${ochre}"/><circle cx="32" cy="52" r="2" fill="${leaf}"/></svg>`;
    case 'shield':
      return `<svg viewBox="0 0 64 64" aria-hidden="true"><ellipse cx="32" cy="32" rx="20" ry="22" fill="${paper}" stroke="${teal}" stroke-width="3.2"/><ellipse cx="32" cy="32" rx="13" ry="14" fill="none" stroke="${ink}" stroke-width="2" stroke-dasharray="4 3"/><circle cx="32" cy="32" r="6" fill="${teal}" stroke="${ink}" stroke-width="2"/></svg>`;
    case 'headstart':
      return `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="34" r="16" fill="${ochre}" stroke="${ink}" stroke-width="2.4"/><circle cx="32" cy="34" r="9" fill="${paper}" stroke="${ink}" stroke-width="2"/><path d="M32 12l3 7h7l-5.5 4.2 2 7L32 26l-6.5 4.2 2-7L22 19h7z" fill="${coral}" stroke="${ink}" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
    case 'ghost':
      return `<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M18 28c0-10 6-18 14-18s14 8 14 18v18l-5-4-5 4-4-4-5 4-4-4-5 4z" fill="${paper}" stroke="${ink}" stroke-width="2.4" opacity="0.85"/><circle cx="26" cy="28" r="2.6" fill="${ink}"/><circle cx="38" cy="28" r="2.6" fill="${ink}"/><path d="M24 36c3 3 13 3 16 0" fill="none" stroke="${ink}" stroke-width="2" stroke-linecap="round"/></svg>`;
    case 'gulp':
      return `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="24" cy="34" r="11" fill="${leaf}" stroke="${ink}" stroke-width="2.2"/><circle cx="40" cy="30" r="14" fill="${coral}" stroke="${ink}" stroke-width="2.4"/><path d="M34 24c4 2 7 6 8 11" fill="none" stroke="${paper}" stroke-width="2" stroke-linecap="round"/><text x="40" y="36" text-anchor="middle" font-size="12" font-family="Baloo 2,sans-serif" fill="${ink}" font-weight="700">2×</text></svg>`;
    case 'rewind':
      return `<svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="32" cy="32" r="18" fill="${paper}" stroke="${ink}" stroke-width="2.4"/><path d="M32 16v16l10 6" fill="none" stroke="${blue}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M20 24c-2 3-3 6-3 10 0 9 7 16 15 16 5 0 9-2 12-5" fill="none" stroke="${ink}" stroke-width="2.4" stroke-linecap="round"/><path d="M18 18v10h10" fill="none" stroke="${ink}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  }
}
