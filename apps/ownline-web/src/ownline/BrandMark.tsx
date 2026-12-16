import { faviconUrl, IS_DUPLEX, markUrl, smallMarkUrl } from './brand';
import { useSiteBrand } from './site';

export function BrandSymbol({ size = 40, small = false }: { size?: number; small?: boolean }) {
  const { isShop, name, shop } = useSiteBrand();
  if (isShop) return shop?.logoUrl
    ? <img className="ol-shop-logo" src={shop.logoUrl} alt="" aria-hidden="true" width={size} height={size} />
    : <span className="ol-shop-monogram" aria-hidden="true" style={{ width: size, height: size }}>{name.slice(0, 1)}</span>;
  if (IS_DUPLEX) {
    if (small) {
      return (
        <svg viewBox="12 12 40 40" width={size} height={size} aria-hidden="true" style={{ display: 'block', flex: 'none' }}>
          <path d="M16 16 H25.5 V38.5 Q25.5 41 28 41 H48 V49 H26.5 Q16 49 16 38.5 Z" fill="#93c5fd" />
          <path d="M29.5 16 H39.5 Q48 16 48 24.5 V35 H39.5 V25.5 Q39.5 23.5 37.5 23.5 H29.5 Z" fill="#e0f2fe" />
          <circle cx="45" cy="19" r="3.2" fill="#34d399" />
        </svg>
      );
    }
    return <img src={faviconUrl} alt="" aria-hidden="true" width={size} height={size} style={{ display: 'block', flex: 'none', borderRadius: Math.round(size * 0.24) }} />;
  }
  const image = `url("${small ? smallMarkUrl : markUrl}")`;
  return <span className="ol-brand-symbol" aria-hidden="true" style={{ width: size, height: size, maskImage: image, WebkitMaskImage: image }} />;
}

/** Render the site's own name; the official wordmark uses the page's font. */
export function BrandWord({ outer = 'b' }: { outer?: 'b' | 'span' }) {
  const Outer = outer;
  const { isShop, name } = useSiteBrand();
  if (IS_DUPLEX) return <><Outer>Noon</Outer><em style={{ color: 'var(--ol-seal)', fontStyle: 'normal' }}>Ping</em></>;
  return <><BrandSymbol size={20} small /><Outer>{isShop ? name : 'Own'}</Outer>{!isShop && <em style={{ color: 'var(--ol-seal)', fontStyle: 'normal' }}>Line</em>}</>;
}
