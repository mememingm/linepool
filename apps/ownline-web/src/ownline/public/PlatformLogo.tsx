import microsoftMark from './logos/microsoft.svg';
import { PLATFORM_MARKS } from './platform-marks';

/** Relative luminance of a #RRGGBB colour, to pick a readable glyph colour on the brand tile. */
function light(hex: string) {
  const [r, g, b] = [0, 2, 4].map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.5;
}

/** A platform's mark on a rounded tile in its brand colour; unknown platforms get their initial on ink. */
export function PlatformLogo({ id, name, size = 40 }: { id: string; name: string; size?: number }) {
  const mark = PLATFORM_MARKS[id];
  const hex = id === 'microsoft' ? 'FFFFFF' : mark?.hex ?? '1C1C1E';
  const glyph = mark?.glyphHex ? `#${mark.glyphHex}` : light(hex) ? '#111111' : '#FFFFFF';
  return <span aria-hidden="true" style={{ width: size, height: size, borderRadius: size * 0.26, background: `#${hex}`, flex: 'none',
    display: 'inline-grid', placeItems: 'center', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.12)' }}>
    {id === 'microsoft' ? <img src={microsoftMark} alt="" width={size * 0.5} height={size * 0.5} /> : mark
      ? <svg viewBox={mark.viewBox ?? '0 0 24 24'} width={size * 0.66} height={size * 0.58} fill={glyph}><path d={mark.path} /></svg>
      : <span style={{ color: glyph, font: `800 ${Math.round(size * 0.48)}px/1 var(--ol-head, system-ui)` }}>{name.slice(0, 1).toUpperCase()}</span>}
  </span>;
}
