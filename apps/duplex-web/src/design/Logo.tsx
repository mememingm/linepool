import { Link } from 'react-router-dom';

export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 30 30" aria-hidden="true">
      <rect x="2" y="2" width="12" height="26" fill="var(--dx-ink)" />
      <rect x="16" y="2" width="12" height="26" fill="var(--dx-signal)" />
    </svg>
  );
}

/** Brand lockup. A white-label shop passes its own name; the mark stays geometric. */
export function Logo({ name = 'DUPLEX', to = '/' }: { name?: string; to?: string }) {
  return (
    <Link to={to} className="dx-logo" aria-label={`${name} · 首页`}>
      <LogoMark />
      <span className="dx-logo__word">{name}</span>
    </Link>
  );
}
