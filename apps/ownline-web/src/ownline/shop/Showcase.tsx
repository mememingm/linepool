import { useEffect, type CSSProperties } from 'react';
import { api, OwnlineApiError } from '../api';
import { Loading, ThemeToggle, useLoad } from '../ui';
import { L } from '../i18n';

/**
 * /s/:slug — white-label, read-only agent shop preview (P13). No site brand, no login, no points, no ordering:
 * buyers contact the shop owner and trade off-site. Production serves this on the shop's own domain (later round).
 */
export default function Showcase({ slug }: { slug: string }) {
  const shop = useLoad(signal => api.shop(slug, signal), [slug]);
  const s = shop.data;
  useEffect(() => {
    document.title = s ? s.name : L('店铺', 'Shop');
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (icon) icon.href = 'data:,';
  }, [s]);
  if (shop.error) {
    const missing = shop.error instanceof OwnlineApiError && shop.error.status === 404;
    return <div className="ol-app"><main className="ol-main ol-narrow" style={{ textAlign: 'center', paddingTop: 96 }}>
      <h1 style={{ fontSize: 22 }}>{missing ? L('页面不存在', 'Page not found') : L('暂时无法打开', 'Can\'t open right now')}</h1><p className="ol-muted" style={{ marginTop: 8 }}>{missing ? L('这个地址没有对应的页面。', 'There is no page at this address.') : L('请稍后再试。', 'Please try again later.')}</p></main></div>;
  }
  if (!s) return <div className="ol-app"><Loading /></div>;
  return <div className="ol-app ol-shop" data-theme-preset={s.theme}>
    <main className="ol-main">
      <div className="ol-row" style={{ justifyContent: 'flex-end' }}><ThemeToggle /></div>
      <section className="ol-shop-hero"><h1>{s.name}</h1>{s.intro && <p className="ol-muted" style={{ marginTop: 10, fontSize: 17, whiteSpace: 'pre-wrap' }}>{s.intro}</p>}</section>
      <section style={{ marginTop: 28 }}>
        <div className="ol-page-head"><div><h2 style={{ fontSize: 20 }}>{L('可选号码', 'Available numbers')}</h2><p>{L('美国号码，整号独占、只收短信。共', 'US numbers, exclusively yours, receive-only SMS. Total')} {s.totalAvailable} {L('个可选。', 'available.')}</p></div></div>
        {s.areas.length ? <div className="ol-choice-grid">{s.areas.map((area, index) => <div key={area.code} className="ol-shop-area" style={{ '--i': index } as CSSProperties}>
          <strong className="ol-mono" style={{ fontSize: 18 }}>{area.code}</strong><div>{area.city} · {area.state}</div><div className="ol-muted" style={{ fontSize: 13 }}>{area.available} {L('个可选', 'available')}</div></div>)}</div>
          : <p className="ol-muted">{L('暂时没有可选号码。', 'No numbers available right now.')}</p>}
      </section>
      <section className="ol-card" style={{ marginTop: 28 }}>
        <h2 style={{ fontSize: 17 }}>{L('联系店主', 'Contact the owner')}</h2>
        <p style={{ marginTop: 10, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{s.contact || L('店主暂未填写联系方式。', 'The owner hasn\'t added contact details yet.')}</p>
        <p className="ol-muted" style={{ marginTop: 12, fontSize: 13 }}>{L('本店交易由店主直接处理。', 'Purchases in this shop are handled directly by the owner.')}</p>
      </section>
    </main>
    <footer className="ol-foot">{s.footer || s.name}</footer>
  </div>;
}
