import { useEffect, useState } from 'react';
import type { OwnlinePublicNumber } from '@linepool/contracts/ownline';
import { api } from '../api';
import { Button, Card, Empty, ErrorBox, Loading, formatPhone, go, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { NUMERALS, Seal } from '../ink';
import type { CSSProperties } from 'react';
import { L } from '../i18n';

const order = (index: number) => ({ '--i': Math.min(index, 24) }) as CSSProperties;

const STEPS = [L('国家', 'Country'), L('区号', 'Area code'), L('号码', 'Number'), L('套餐', 'Plan'), L('确认', 'Confirm')];
export function Steps({ current }: { current: number }) {
  return <ol className="ol-steps" aria-label={L('购买步骤', 'Purchase steps')}>{STEPS.map((step, index) =>
    <li key={step} className={index < current ? 'is-done' : ''} aria-current={index === current ? 'step' : undefined}><span className="ol-step-dot" aria-hidden="true">{NUMERALS[index]}</span><span>{step}</span></li>)}</ol>;
}

/** /buy → country (only the US today, skipped automatically), /buy/us → area codes, /buy/us/:area → numbers. */
export default function Buy({ path }: { path: string }) {
  const [, , country, area] = path.split('/');
  if (!country) return <CountryStep />;
  if (country !== 'us') return <PublicLayout active="buy"><main className="ol-main"><Empty title={L('目前仅支持美国号码', 'Only US numbers are available for now')}><a href="/buy/us">{L('去选美国号码', 'Pick a US number')}</a></Empty></main></PublicLayout>;
  return area ? <NumberStep area={area} /> : <AreaStep />;
}

function CountryStep() {
  useTitle(L('选择国家', 'Choose a country'));
  const summary = useLoad(signal => api.summary(signal));
  const countries = summary.data?.countries ?? [];
  useEffect(() => { if (countries.length === 1 && countries[0]!.available > 0) go('/buy/us', true); }, [countries]);
  return <PublicLayout active="buy"><main className="ol-main ol-narrow">
    <Steps current={0} />
    <div className="ol-page-head"><div><h1>{L('选择国家', 'Choose a country')}</h1><p>{L('目前仅支持美国号码。', 'Only US numbers are available for now.')}</p></div></div>
    {summary.error ? <ErrorBox error={summary.error} onRetry={summary.reload} /> : summary.loading && !summary.data ? <Loading /> :
      <div className="ol-choice-grid">{countries.map((c, index) => <a key={c.id} className="ol-choice ol-area-card" style={order(index)} href="/buy/us"><strong>🇺🇸 {L(c.name, c.id === 'us' ? 'United States' : c.name)}</strong><small>{c.available > 0 ? L(`${c.available} 个号码可选`, `${c.available} numbers available`) : L('暂无可选号码', 'No numbers available')}</small></a>)}</div>}
  </main></PublicLayout>;
}

function AreaStep() {
  useTitle(L('选择区号', 'Choose an area code'));
  const areas = useLoad(signal => api.areas(signal));
  const [filter, setFilter] = useState('');
  const list = (areas.data?.areas ?? []).filter(item => !filter || item.code.includes(filter) || item.city.includes(filter) || item.state.toLowerCase().includes(filter.toLowerCase()));
  return <PublicLayout active="buy"><main className="ol-main">
    <Steps current={1} />
    <div className="ol-page-head"><div><h1>{L('选择区号', 'Choose an area code')}</h1><p>{L('美国号码按区号划分，区号通常对应一个城市或地区。', 'US numbers are grouped by area code, which usually maps to a city or region.')}</p></div>
      <input className="ol-input" style={{ maxWidth: 240 }} placeholder={L('搜索区号或城市', 'Search area code or city')} value={filter} onChange={event => setFilter(event.target.value.trim())} aria-label={L('搜索区号或城市', 'Search area code or city')} /></div>
    {areas.error ? <ErrorBox error={areas.error} onRetry={areas.reload} /> : areas.loading && !areas.data ? <Loading /> :
      !list.length ? <Empty title={filter ? L('没有匹配的区号', 'No matching area codes') : L('暂无可选号码', 'No numbers available')}>{!filter && <span>{L('号码补货后会显示在这里。', 'New numbers will show up here once restocked.')}</span>}</Empty> :
      <div className="ol-choice-grid">{list.map((item, index) => <a key={item.code} className="ol-choice ol-area-card" style={order(index)} href={`/buy/us/${item.code}`} aria-disabled={item.available === 0}>
        <strong className="ol-mono">{item.code}</strong><span>{item.city} · {item.state}</span><small>{item.available > 0 ? L(`${item.available} 个可选`, `${item.available} available`) : L('已售完', 'Sold out')}</small>
        <span className="ol-area-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, item.available * 12)}%` }} /></span></a>)}</div>}
  </main></PublicLayout>;
}

function NumberStep({ area }: { area: string }) {
  useTitle(L(`选择号码 · ${area}`, `Pick a number · ${area}`));
  const [pages, setPages] = useState<OwnlinePublicNumber[][]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const first = useLoad(signal => api.numbers(area, null, signal), [area]);
  const [more, setMore] = useState<{ loading: boolean; error?: unknown }>({ loading: false });
  useEffect(() => { if (first.data) { setPages([first.data.items]); setCursor(first.data.nextCursor); } }, [first.data]);
  const loadMore = async () => {
    if (!cursor) return;
    setMore({ loading: true });
    try { const next = await api.numbers(area, cursor); setPages(current => [...current, next.items]); setCursor(next.nextCursor); setMore({ loading: false }); }
    catch (error) { setMore({ loading: false, error }); }
  };
  const items = pages.flat();
  return <PublicLayout active="buy"><main className="ol-main">
    <Steps current={2} />
    <div className="ol-page-head"><div><h1>{L('区号', 'Area code')} <span className="ol-mono">{area}</span> {L('的号码', 'numbers')}</h1><p>{L('点一个号码进入下一步。号码列表公开，去支付时才需要登录。', 'Tap a number to continue. The list is public — you only sign in when you pay.')}</p></div>
      <div className="ol-row"><Button variant="ghost" size="sm" onClick={first.reload}>{L('换一批', 'Shuffle')}</Button><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/buy/us">{L('← 换区号', '← Change area code')}</a></div></div>
    {first.error ? <ErrorBox error={first.error} onRetry={first.reload} /> : first.loading && !items.length ? <Loading label={L('正在读取号码', 'Loading numbers')} /> :
      !items.length ? <Empty title={L('这个区号暂时没有可选号码', 'No numbers in this area code right now')}><a className="ol-btn ol-btn-ghost ol-btn-sm" href="/buy/us">{L('看看其他区号', 'See other area codes')}</a></Empty> : <>
        <div className="ol-choice-grid">{items.map((item, index) => <a key={item.id} className="ol-choice ol-num-card" style={order(index)} href={`/buy/checkout?number=${item.id}`}>
          <span className="ol-num-area">{L('区号', 'Area code')} {area}</span><span className="ol-number">{formatPhone(item.number)}</span><small>{L('可选', 'Plans')} {item.planDays.map(days => L(`${days} 天`, `${days} days`)).join(' / ')}</small></a>)}</div>
        {more.error ? <div style={{ marginTop: 12 }}><ErrorBox error={more.error} onRetry={loadMore} /></div> : null}
        {cursor && <div className="ol-row" style={{ justifyContent: 'center', marginTop: 16 }}><Button variant="ghost" disabled={more.loading} onClick={loadMore}>{more.loading ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
      </>}
  </main></PublicLayout>;
}

export function NumberSummary({ number }: { number: string }) {
  return <Card><div className="ol-pick"><div><p className="ol-muted" style={{ fontFamily: 'var(--ol-brush-font)', letterSpacing: '0.2em' }}>{L('你选的号码', 'Your number')}</p><span className="ol-hero-number" style={{ marginTop: 6 }}>{formatPhone(number)}</span></div><Seal chars="此号" size={58} stamp /></div></Card>;
}
