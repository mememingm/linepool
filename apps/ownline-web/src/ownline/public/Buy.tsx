import { useEffect, useState } from 'react';
import type { OwnlinePublicNumber } from '@linepool/contracts/ownline';
import { api } from '../api';
import { daysTier, track } from '../analytics';
import { usd } from '../money';
import { Button, Card, Empty, ErrorBox, Loading, formatPhone, go, useLoad, useTitle } from '../ui';
import { TierBills, type Tier } from './TierBills';
import { PublicLayout } from './PublicLayout';
import { NUMERALS, Seal } from '../ink';
import type { CSSProperties } from 'react';
import { L } from '../i18n';
import { areaCity } from './areaGeo';

const order = (index: number) => ({ '--i': Math.min(index, 24) }) as CSSProperties;

const FALLBACK_BUY_TIERS: Tier[] = [
  { minDays: 1, maxDays: 10, points: 390 },
  { minDays: 11, maxDays: 20, points: 690 },
  { minDays: 21, maxDays: 30, points: 990 },
];

const STEPS = [L('选档位', 'Tier'), L('确认号码', 'Confirm'), L('付款', 'Pay')];
export function Steps({ current }: { current: number }) {
  return <ol className="ol-steps" aria-label={L('购买步骤', 'Purchase steps')}>{STEPS.map((step, index) =>
    <li key={step} className={index < current ? 'is-done' : ''} aria-current={index === current ? 'step' : undefined}><span className="ol-step-dot" aria-hidden="true">{NUMERALS[index]}</span><span>{step}</span></li>)}</ol>;
}

/** /buy and /buy/us → tier cards; /buy/us/:area → the same with that area code preselected (links from the home map). */
export default function Buy({ path }: { path: string }) {
  const [, , country, area] = path.split('/');
  if (country && country !== 'us' && country !== 'areas' && country !== 'pick') return <PublicLayout active="buy"><main className="ol-main"><Empty title={L('目前仅支持美国号码', 'Only US numbers are available for now')}><a href="/buy">{L('去选美国号码', 'Pick a US number')}</a></Empty></main></PublicLayout>;
  if (country === 'areas') return <AreaStep />;
  if (country === 'pick') return <PickStep />;
  return <TierStep key={area ?? 'all'} area={area ?? null} />;
}

/** /buy/areas — the area-code grid (optional path for buyers who want a specific city). */
function AreaStep() {
  useTitle(L('按区号选号码', 'Pick by area code'));
  const areas = useLoad(signal => api.areas(signal));
  const [filter, setFilter] = useState('');
  const name = (item: { code: string; city: string }) => areaCity(item.code, item.city);
  const list = (areas.data?.areas ?? []).filter(item => item.available > 0).filter(item => !filter || item.code.includes(filter)
    || name(item).toLowerCase().includes(filter.toLowerCase()) || item.state.toLowerCase().includes(filter.toLowerCase()));
  return <PublicLayout active="buy"><main className="ol-main">
    <Steps current={0} />
    <div className="ol-page-head"><div><h1>{L('按区号选号码', 'Pick by area code')}</h1><p>{L('区号大致对应城市。', 'An area code roughly maps to a city.')}</p></div>
      <div className="ol-row"><input className="ol-input" style={{ maxWidth: 240 }} placeholder={L('搜索区号或城市', 'Search area code or city')} value={filter} onChange={event => setFilter(event.target.value.trim())} aria-label={L('搜索区号或城市', 'Search area code or city')} />
        <a className="ol-btn ol-btn-quiet ol-btn-sm" href="/buy">{L('← 看全部号码', '← All numbers')}</a></div></div>
    {areas.error ? <ErrorBox error={areas.error} onRetry={areas.reload} /> : areas.loading && !areas.data ? <Loading /> :
      !list.length ? <Empty title={filter ? L('没有匹配的区号', 'No matching area codes') : L('暂无可选号码', 'No numbers available')}>{!filter && <span>{L('号码补货后会显示在这里。', 'New numbers will show up here once restocked.')}</span>}</Empty> :
      <div className="ol-choice-grid">{list.map((item, index) => <a key={item.code} className="ol-choice ol-area-card" style={order(index)} href={`/buy/us/${item.code}`} onClick={() => track('area_select', { area: item.code })}>
        <strong className="ol-mono">{item.code}</strong><span>{[name(item), item.state].filter(Boolean).join(' · ') || L('美国', 'United States')}</span><small>{L(`${item.available} 个可选`, `${item.available} available`)}</small>
        <span className="ol-area-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, item.available * 12)}%` }} /></span></a>)}</div>}
  </main></PublicLayout>;
}

/**
 * /buy — tier selling (2026-11-20): the buyer picks a first-period tier (and optionally an area code); the server picks a
 * random number in it and checkout shows and locks that number. /buy/pick is the optional self-pick list.
 */
function TierStep({ area: initialArea }: { area: string | null }) {
  useTitle(L('选择时长档位', 'Choose a tier'));
  const [area, setArea] = useState(initialArea ?? '');
  const areas = useLoad(signal => api.areas(signal));
  const stock = useLoad(signal => api.tierStock(area || null, signal), [area]);
  const [busy, setBusy] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const choose = (code: string) => {
    setArea(code); setError(null);
    if (code) track('area_select', { area: code });
    window.history.replaceState(null, '', code ? `/buy/us/${code}` : '/buy');
  };
  const pick = async (tier: Tier) => {
    setBusy(tier.maxDays); setError(null);
    try {
      const { numberId } = await api.pick({ minDays: tier.minDays, maxDays: tier.maxDays, ...(area ? { area } : {}) });
      track('number_view', { days_tier: daysTier(tier.maxDays), price: tier.points });
      // pick= lets checkout draw another number by itself if this one is gone by the time it loads.
      go(`/buy/checkout?number=${numberId}&pick=${tier.minDays}-${tier.maxDays}${area ? `&area=${encodeURIComponent(area)}` : ''}`);
    } catch (failure) { setError(failure); stock.reload(); }
    finally { setBusy(null); }
  };
  const areaList = (areas.data?.areas ?? []).filter(item => item.available > 0);
  const tiers = stock.data?.tiers ?? [];
  return <PublicLayout active="buy"><main className="ol-main">
    <Steps current={0} />
    <div className="ol-page-head"><div><h1>{L('选择云端工作号码订阅套餐', 'Choose a US cloud number plan')}</h1>
      <p>{L('公开美元（USD）标价，未登录即可查看各档周期与对应权益；付款后立即分配完整美区工作号码并开通云端收件箱与邮件/Webhook 转发。', 'Transparent USD pricing visible without sign-in. Your dedicated US cloud work number, web inbox, and email/webhook forwarding activate right after payment.')}</p></div>
      <label className="ol-row" style={{ gap: 10, alignItems: 'center' }}><span className="ol-muted">{L('指定区号', 'Area code')}</span>
        <select className="ol-select" style={{ minWidth: 220 }} value={area} onChange={event => choose(event.target.value)} aria-label={L('指定区号（可选）', 'Area code (optional)')}>
          <option value="">{L('不限区号，随机', 'Any area, random')}</option>
          {area && !areaList.some(item => item.code === area) && <option value={area}>{area}</option>}
          {areaList.map(item => <option key={item.code} value={item.code}>{item.code} · {[areaCity(item.code, item.city), item.state].filter(Boolean).join(', ') || L('美国', 'US')} · {L(`${item.available} 个`, `${item.available}`)}</option>)}
        </select></label></div>
    {Boolean(error) && <div style={{ marginBottom: 16 }}><ErrorBox error={error} /></div>}
    {stock.error ? <>
      <TierBills tiers={FALLBACK_BUY_TIERS} monthly={990} action={(_, __, isBest) => <Button variant={isBest ? 'primary' : 'ghost'} onClick={() => stock.reload()}>{L('刷新实时库存', 'Refresh live stock')}</Button>} />
      <div style={{ marginTop: 14 }}><ErrorBox error={stock.error} onRetry={stock.reload} /></div>
    </> : !stock.data ? <>
      <TierBills tiers={FALLBACK_BUY_TIERS} monthly={990} action={(_, __, isBest) => <Button variant={isBest ? 'primary' : 'ghost'} disabled>{L('正在读取实时库存…', 'Loading live stock…')}</Button>} />
    </> : !tiers.length ? <>
      <TierBills tiers={FALLBACK_BUY_TIERS} monthly={990} action={(_, __, isBest) => <a className={`ol-btn ${isBest ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={`/buy/pick${area ? `?area=${area}` : ''}`}>{L('查看自选列表 →', 'Browse number list →')}</a>} />
      <div style={{ marginTop: 14 }}><Empty title={L('当前按区号自选或稍后补货', 'Browse self-pick list or check back soon')}>
        <span>{L('上方为标准 USD 订阅参考价目；可前往自选列表查看可用号码，或联系 support@getownline.com 协助开通。', 'Standard USD subscription pricing is shown above. Browse available numbers in the self-pick list or email support@getownline.com for assistance.')}</span>
      </Empty></div>
    </> : <>
      {area && tiers.every(tier => !tier.available) && <p className="ol-muted" style={{ marginBottom: 12 }}>{L(`区号 ${area} 暂时没有号码了，`, `No numbers left in area ${area}. `)}<button type="button" className="ol-btn ol-btn-quiet ol-btn-sm" onClick={() => choose('')}>{L('换成不限区号', 'Use any area')}</button></p>}
      <TierBills tiers={tiers} monthly={stock.data.monthly} action={(tier, _, isBest) => <Button variant={isBest ? 'primary' : 'ghost'} disabled={!tier.available || busy !== null} onClick={() => void pick(tier)}>
        {busy === tier.maxDays ? L('正在分配…', 'Assigning…') : tier.available ? L('立即订阅并分配号码 →', 'Subscribe & assign number →') : L('这一档已售完', 'Sold out')}</Button>} />
    </>}
    <ul className="ol-buy-facts" aria-label={L('订阅与售后说明', 'Subscription & billing terms')}>
      <li><b>{L('在线安全支付', 'Secure payment')}</b><span>{L('所有套餐均以美元（USD）按期直付结算，支持页面展示的在线安全支付方式；企业及老客户亦可通过 support@getownline.com 申请人工/银行转账续费协助。', 'All plans are billed transparently in USD via available secure online payment methods. Returning and business customers may also request manual invoice or bank transfer renewal via support@getownline.com.')}</span></li>
      <li><b>{L('退款保障（3–7 个工作日）', 'Refunds (3–7 business days)')}</b><span>{L('未成功交付、重复扣款或确认的持续服务异常支持原路退款，审核通过后 3–7 个工作日到账；详见', 'Undelivered orders, duplicate charges, and verified outages qualify for original-method refunds within 3–7 business days; see our')} <a href="/refund">{L('退款政策', 'Refund Policy')}</a>{L('。', '.')}</span></li>
      <li><b>{L('续订与客服支持', 'Renewal & support')}</b><span>{L('不启用隐藏自动扣款；支持手动按 30 天周期续订与 7 天宽限期。客服邮箱 support@getownline.com（周一至周日 09:00–21:00 UTC+8）。', 'No hidden auto-renewal; manual 30-day renewal with a 7-day grace period. Support: support@getownline.com (Mon–Sun 09:00–21:00 UTC+8).')}</span></li>
    </ul>
    <div className="ol-row" style={{ marginTop: 28 }}>
      <a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/buy/pick${area ? `?area=${area}` : ''}`}>{L('按区号自选 · 挑选城市和剩余天数 →', 'Browse by area code · city & days left →')}</a>
    </div>
  </main></PublicLayout>;
}

/**
 * /buy/pick — self-pick by area code and remaining days. Local 7 digits stay masked until payment completes.
 */
function PickStep() {
  useTitle(L('按区号自选', 'Browse by area code'));
  const params = new URLSearchParams(window.location.search);
  const [area, setArea] = useState(() => /^[2-9]\d{2}$/.test(params.get('area') ?? '') ? params.get('area')! : '');
  useEffect(() => {
    const next = new URLSearchParams();
    if (area) next.set('area', area);
    window.history.replaceState(null, '', `/buy/pick${next.size ? `?${next}` : ''}`);
  }, [area]);
  const areas = useLoad(signal => api.areas(signal));
  const first = useLoad(signal => api.numbers({ area: area || null }, signal), [area]);
  const [pages, setPages] = useState<OwnlinePublicNumber[][]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState<{ loading: boolean; error?: unknown }>({ loading: false });
  useEffect(() => { if (first.data) { setPages([first.data.items]); setCursor(first.data.nextCursor); } }, [first.data]);
  const loadMore = async () => {
    if (!cursor) return;
    setMore({ loading: true });
    try { const next = await api.numbers({ area: area || null, cursor }); setPages(current => [...current, next.items]); setCursor(next.nextCursor); setMore({ loading: false }); }
    catch (error) { setMore({ loading: false, error }); }
  };
  const items = first.loading ? [] : pages.flat();
  const areaList = (areas.data?.areas ?? []).filter(item => item.available > 0);
  const areaByCode = new Map(areaList.map(item => [item.code, item]));
  const aligned = items.some(item => item.firstDays);
  return <PublicLayout active="buy"><main className="ol-main">
    <Steps current={0} />
    <div className="ol-page-head"><div><h1>{L('按区号自选', 'Browse by area code')}</h1>
      <p>{L('价格和档位一样，按剩余天数算；付款后立即展示完整号码。', 'Priced by days left, same as the tiers. Full number is revealed right after payment.')}</p></div>
      <div className="ol-row" style={{ gap: 10, alignItems: 'center' }}>
        <select className="ol-select" style={{ minWidth: 220 }} value={area} onChange={event => { const code = event.target.value; setArea(code); if (code) track('area_select', { area: code }); }} aria-label={L('区号', 'Area code')}>
          <option value="">{L('不限区号', 'Any area')}</option>
          {area && !areaList.some(item => item.code === area) && <option value={area}>{area}</option>}
          {areaList.map(item => <option key={item.code} value={item.code}>{item.code} · {[areaCity(item.code, item.city), item.state].filter(Boolean).join(', ') || L('美国', 'US')} · {L(`${item.available} 个`, `${item.available}`)}</option>)}
        </select>
        <a className="ol-btn ol-btn-quiet ol-btn-sm" href={area ? `/buy/us/${area}` : '/buy'}>{L('← 按档位随机分配', '← Random by tier')}</a></div></div>
    {first.error ? <ErrorBox error={first.error} onRetry={first.reload} /> : first.loading ? <Loading label={L('正在读取号码', 'Loading numbers')} />
      : !items.length ? <Empty title={area ? L('这个区号暂时没有可选号码', 'No numbers in this area code right now') : L('暂时没有可选号码', 'No numbers available right now')}>
        <span>{L('号码补货后会显示在这里。', 'New numbers will show up here once restocked.')}</span></Empty>
      : <><div className="ol-table-wrap ol-numbers"><table className="ol-table">
        <thead><tr><th>{L('号码（付款后展示）', 'Number (revealed after payment)')}</th><th>{aligned ? L('剩余天数 · 首期价', 'Days left · first period') : L('可选时长', 'Plans')}</th><th aria-label={L('操作', 'Action')} /></tr></thead>
        <tbody>{items.map((item, index) => {
          const view = () => { if (item.fromPoints != null) track('number_view', { days_tier: daysTier(item.firstDays ?? item.planDays[0]), price: item.fromPoints }); };
          const info = areaByCode.get(item.area);
          const place = [areaCity(item.area, info?.city ?? ''), info?.state ?? ''].filter(Boolean).join(', ');
          return <tr key={item.id} style={order(index)} onClick={() => { view(); go(`/buy/checkout?number=${item.id}`); }} data-clickable>
          <td><a className="ol-number" href={`/buy/checkout?number=${item.id}`} onClick={event => { event.stopPropagation(); view(); }}>{formatPhone(item.number)}</a>{place && <span className="ol-muted" style={{ marginLeft: 10, fontSize: 13 }}>{place}</span>}</td>
          <td className="ol-muted">{item.firstDays ? <><b className="ol-hl">{L(`剩 ${item.firstDays} 天`, `${item.firstDays} days left`)}</b> · <span className="ol-mono">{item.fromPoints ? usd(item.fromPoints) : '—'}</span></>
            : item.planDays.map(days => L(`${days} 天`, `${days} d`)).join(' / ')}</td>
          <td style={{ textAlign: 'right' }}><span className="ol-btn ol-btn-primary ol-btn-sm" aria-hidden="true">{L('选它 →', 'Pick →')}</span></td>
        </tr>; })}</tbody>
      </table></div>
        {more.error ? <div style={{ marginTop: 12 }}><ErrorBox error={more.error} onRetry={loadMore} /></div> : null}
        {cursor && <div className="ol-row" style={{ justifyContent: 'center', marginTop: 16 }}><Button variant="ghost" disabled={more.loading} onClick={loadMore}>{more.loading ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
      </>}
  </main></PublicLayout>;
}

export function NumberSummary({ number }: { number: string }) {
  return <Card><div className="ol-pick"><div><p className="ol-pick-label">{L('你选的号码', 'Your number')}</p><span className="ol-hero-number" style={{ marginTop: 8 }}><mark className="ol-hl">{formatPhone(number)}</mark></span><p className="ol-muted" style={{ marginTop: 10, fontSize: 13 }}>{L('为防恶意滥用，付款前隐藏后 7 位，支付成功后立即展示完整号码。', 'Last 7 digits stay hidden until payment to prevent abuse — revealed right after checkout.')}</p></div><Seal chars={L('就它了', 'THIS ONE')} size={54} stamp /></div></Card>;
}
