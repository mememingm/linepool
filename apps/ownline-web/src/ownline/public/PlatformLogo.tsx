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
  const hex = mark?.hex ?? '1C1C1E';
  const glyph = light(hex) ? '#111111' : '#FFFFFF';
  const letter = mark?.letter ?? (mark?.path ? undefined : name.slice(0, 1).toUpperCase());
  return <span aria-hidden="true" style={{ width: size, height: size, borderRadius: size * 0.26, background: `#${hex}`, flex: 'none',
    display: 'inline-grid', placeItems: 'center', boxShadow: 'inset 0 0 0 1px rgba(255,255,255,.12)' }}>
    {letter !== undefined
      ? <span style={{ color: glyph, font: `800 ${Math.round(size * (letter.length > 1 ? 0.36 : 0.48))}px/1 var(--ol-head, system-ui)` }}>{letter}</span>
      : <svg viewBox="0 0 24 24" width={size * 0.56} height={size * 0.56} fill={glyph}><path d={mark!.path} /></svg>}
  </span>;
}
