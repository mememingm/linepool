import { BRAND, markUrl } from './brand';

/** OwnLine mark plus the two-part word, styled by the host brand slot (`b`/`em`, or `span`/`em`). */
export function BrandWord({ outer = 'b' }: { outer?: 'b' | 'span' }) {
  const Outer = outer;
  return <><img src={markUrl} alt="" title={BRAND.title} aria-hidden="true" width={20} height={20} style={{ verticalAlign: '-3px', marginRight: 6, borderRadius: 4 }} /><Outer>Own</Outer><em>Line</em></>;
}
