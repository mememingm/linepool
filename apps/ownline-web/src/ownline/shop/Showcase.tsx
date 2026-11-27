import type { CSSProperties } from 'react';
import type { OwnlineShopShowcase } from '@linepool/contracts/ownline';
import { api } from '../api';
import { ErrorBox, Loading, ThemeToggle, useLoad } from '../ui';
import { L } from '../i18n';
import { SiteNotFound, SiteProvider, useSiteBrand } from '../site';
import { PublicLayout } from '../public/PublicLayout';
import { BrandSymbol } from '../BrandMark';

/** The current domain supplies identity; catalog and account routes keep their existing scope. */
export function ShopHome() {
  const { shop } = useSiteBrand();
  const catalog = useLoad(async signal => {
    const [summary, areas] = await Promise.all([api.summary(signal), api.areas(signal)]);
    return { areas: areas.areas, totalAvailable: summary.countries.reduce((sum, country) => sum + country.available, 0) };
  });
  if (!shop) return <SiteNotFound />;
  if (catalog.error) return <PublicLayout active="home"><main className="ol-main"><ErrorBox error={catalog.error} onRetry={catalog.reload} /></main></PublicLayout>;
  if (!catalog.data) return <PublicLayout active="home"><Loading /></PublicLayout>;
  return <ShopPage shop={{ ...shop, ...catalog.data }} transactional />;
}

/** A public preview remains available on the official domain; buyers use the shop's bound domain. */
export default function Showcase({ slug }: { slug: string }) {
  const shop = useLoad(signal => api.shop(slug, signal), [slug]);
  if (shop.error) return <div className="ol-app"><main className="ol-main ol-narrow"><ErrorBox error={shop.error} onRetry={shop.reload} /></main></div>;
  if (!shop.data) return <div className="ol-app"><Loading /></div>;
  return <SiteProvider site={{ kind: 'SHOP', shop: shop.data }}><ShopPage shop={shop.data} /></SiteProvider>;
}

function ShopPage({ shop: s, transactional = false }: { shop: OwnlineShopShowcase; transactional?: boolean }) {
  const content = <main className="ol-main ol-shop" data-theme-preset={s.theme} style={s.brandColor ? { '--shop': s.brandColor } as CSSProperties : undefined}>
    <section className="ol-shop-hero"><h1>{s.name}</h1>{s.intro && <p className="ol-muted" style={{ marginTop: 10, fontSize: 17, whiteSpace: 'pre-wrap' }}>{s.intro}</p>}
      {transactional && <a className="ol-btn ol-btn-primary" href="/buy/pick" style={{ marginTop: 24 }}>{L('选择专属号码', 'Pick your number')}</a>}
    </section>
    <section style={{ marginTop: 28 }}>
      <div className="ol-page-head"><div><h2 style={{ fontSize: 20 }}>{L('可选号码', 'Available numbers')}</h2><p>{L('美国号码，整号独占、只收短信。共', 'Exclusive US numbers with receive-only SMS. Total')} {s.totalAvailable} {L('个可选。', 'available.')}</p></div></div>
      {s.areas.length ? <div className="ol-choice-grid">{s.areas.map((area, index) => {
        const contents = <><strong className="ol-mono" style={{ fontSize: 18 }}>{area.code}</strong><div>{area.city} · {area.state}</div><div className="ol-muted" style={{ fontSize: 13 }}>{area.available} {L('个可选', 'available')}</div></>;
        const style = { '--i': index } as CSSProperties;
        return transactional ? <a key={area.code} className="ol-shop-area" href={`/buy/pick?area=${area.code}`} style={style}>{contents}</a>
          : <div key={area.code} className="ol-shop-area" style={style}>{contents}</div>;
      })}</div> : <p className="ol-muted">{L('暂时没有可选号码。', 'No numbers available right now.')}</p>}
    </section>
    <section className="ol-card" id="faq" style={{ marginTop: 28 }}>
      <h2 style={{ fontSize: 17 }}>{L('租号与付款', 'Rentals and payment')}</h2>
      <p style={{ marginTop: 10 }}>{L('买家在本店用余额租号。余额由店主充值，你在站外向店主付款，本店不在线收款。', 'Rent a number here from a balance the owner tops up. Pay the owner outside the site; this shop does not take payments online.')}</p>
      <p className="ol-muted" style={{ marginTop: 10 }}>{transactional ? L('请在本店域名注册、登录，租号后在“我的号码”查看验证码。号码只收短信，不能发送。', 'Register and sign in on this shop domain. After renting, view verification codes in My numbers. Numbers receive SMS only and cannot send messages.') : L('这是店铺预览。请向店主索取已绑定的店铺域名，在该域名注册并租号。', 'This is a shop preview. Ask the owner for the bound shop domain to register and rent a number.')}</p>
    </section>
    <section className="ol-card" style={{ marginTop: 28 }}>
      <h2 style={{ fontSize: 17 }}>{L('联系店主', 'Contact the owner')}</h2>
      <p style={{ marginTop: 10, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{s.contact || L('店主暂未填写联系方式。', 'The owner has not added contact details yet.')}</p>
    </section>
  </main>;
  return transactional ? <PublicLayout active="home">{content}</PublicLayout> : <div className="ol-app">
    <header className="ol-top"><div className="ol-brand"><BrandSymbol /><b>{s.name}</b></div><span className="ol-spacer" /><ThemeToggle /></header>
    {content}<footer className="ol-foot">{s.footer || s.name}</footer>
  </div>;
}
