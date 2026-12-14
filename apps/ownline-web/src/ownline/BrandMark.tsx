import { IS_DUPLEX, markUrl, smallMarkUrl } from './brand';
import { useSiteBrand } from './site';

export function BrandSymbol({ size = 40, small = false }: { size?: number; small?: boolean }) {
  const { isShop, name, shop } = useSiteBrand();
  if (isShop) return shop?.logoUrl
    ? <img className="ol-shop-logo" src={shop.logoUrl} alt="" aria-hidden="true" width={size} height={size} />
    : <span className="ol-shop-monogram" aria-hidden="true" style={{ width: size, height: size }}>{name.slice(0, 1)}</span>;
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
