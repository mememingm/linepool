import { useEffect, useState } from 'react';
import type { OwnlinePublicNumber } from '@linepool/contracts/ownline';
import { api } from '../api';
import { Button, Card, Empty, ErrorBox, Loading, formatPhone, go, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { NUMERALS, Seal } from '../ink';
import { EGGS } from './eggs';
import type { CSSProperties } from 'react';
import { L } from '../i18n';
import { usd } from '../money';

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
  const [tail, setTail] = useState(() => new URLSearchParams(window.location.search).get('tail')?.replace(/\D/g, '').slice(0, 7) ?? '');
  const setTailParam = (value: string) => {
    setTail(value);
    const next = new URLSearchParams(window.location.search);
    if (value) next.set('tail', value); else next.delete('tail');
    window.history.replaceState(null, '', `${window.location.pathname}${next.size ? `?${next}` : ''}`);
  };
  // Filters the numbers loaded so far; "load more" widens the search.
  const shown = tail ? items.filter(item => digits(item.number).slice(1).includes(tail)) : items;
  const aligned = items.some(item => item.firstDays);
  return <PublicLayout active="buy"><main className="ol-main">
    <Steps current={2} />
    <div className="ol-page-head"><div><h1>{L('区号', 'Area code')} <span className="ol-mono">{area}</span> {L('的号码', 'numbers')}</h1><p>{L('点一个号码进入下一步。号码列表公开，去支付时才需要登录。', 'Tap a number to continue. The list is public — you only sign in when you pay.')}</p></div>
      <div className="ol-row"><Button variant="ghost" size="sm" onClick={first.reload}>{L('换一批', 'Shuffle')}</Button><a className="ol-btn ol-btn-quiet ol-btn-sm" href="/buy/us">{L('← 换区号', '← Change area code')}</a></div></div>
    {first.error ? <ErrorBox error={first.error} onRetry={first.reload} /> : first.loading && !items.length ? <Loading label={L('正在读取号码', 'Loading numbers')} /> :
      !items.length ? <Empty title={L('这个区号暂时没有可选号码', 'No numbers in this area code right now')}><a className="ol-btn ol-btn-ghost ol-btn-sm" href="/buy/us">{L('看看其他区号', 'See other area codes')}</a></Empty> : <>
        <label className="ol-tail">
          <span>{L('想要的数字', 'Digits you want')}</span>
          <input className="ol-input" inputMode="numeric" maxLength={7} autoComplete="off" value={tail} placeholder={L('比如 520', 'e.g. 520')} onChange={event => setTailParam(event.target.value.replace(/\D/g, ''))} />
          <b>{tail ? L(`${shown.length} / ${items.length} 个匹配`, `${shown.length} / ${items.length} match`) : L(`${items.length} 个号码`, `${items.length} numbers`)}</b>
        </label>
        {tail && EGGS[tail] && <p className="ol-tail-egg"><b className="ol-hl">{EGGS[tail]}</b></p>}
        {shown.length ? <div className="ol-table-wrap ol-numbers"><table className="ol-table">
          <thead><tr><th>{L('号码', 'Number')}</th><th>{aligned ? L('剩余天数 · 首期价', 'Days left · first period') : L('可选时长', 'Plans')}</th><th aria-label={L('操作', 'Action')} /></tr></thead>
          <tbody>{shown.map((item, index) => <tr key={item.id} style={order(index)} onClick={() => go(`/buy/checkout?number=${item.id}`)} data-clickable>
            <td><a className="ol-number" href={`/buy/checkout?number=${item.id}`} onClick={event => event.stopPropagation()}><Highlight number={item.number} tail={tail} /></a></td>
            <td className="ol-muted">{item.firstDays ? <><b className="ol-hl">{L(`剩 ${item.firstDays} 天`, `${item.firstDays} days left`)}</b> · <span className="ol-mono">{item.fromPoints ? usd(item.fromPoints) : '—'}</span></>
              : item.planDays.map(days => L(`${days} 天`, `${days} d`)).join(' / ')}</td>
            <td style={{ textAlign: 'right' }}><span className="ol-btn ol-btn-primary ol-btn-sm" aria-hidden="true">{L('选它 →', 'Pick →')}</span></td>
          </tr>)}</tbody>
        </table></div> : <Empty title={L(`已加载的号码里没有包含 ${tail} 的`, `No loaded number contains ${tail}`)}>{cursor ? <span>{L('点“加载更多”在更多号码里找，或者只输入后两三位。', 'Load more to search further, or type just the last two or three digits.')}</span> : <span>{L('试着只输入后两三位，或者换个区号。', 'Try just the last two or three digits, or another area code.')}</span>}</Empty>}
        {more.error ? <div style={{ marginTop: 12 }}><ErrorBox error={more.error} onRetry={loadMore} /></div> : null}
        {cursor && <div className="ol-row" style={{ justifyContent: 'center', marginTop: 16 }}><Button variant="ghost" disabled={more.loading} onClick={loadMore}>{more.loading ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
      </>}
  </main></PublicLayout>;
}

const digits = (value: string) => value.replace(/\D/g, '');
/** +1 (213) 555-0142 with the first match of `tail` (searched after the country code) highlighted. */
function Highlight({ number, tail }: { number: string; tail: string }) {
  const formatted = formatPhone(number);
  if (!tail) return <>{formatted}</>;
  const local = digits(number).slice(1);
  const at = local.indexOf(tail);
  if (at < 0) return <>{formatted}</>;
  // map digit positions in `local` to character positions in `formatted` (skipping the leading +1)
  const positions: number[] = [];
  let seen = -1;
  for (let i = 0; i < formatted.length; i++) if (/\d/.test(formatted[i]!)) { seen++; if (seen >= 1) positions.push(i); }
  const start = positions[at], end = positions[at + tail.length - 1];
  if (start === undefined || end === undefined) return <>{formatted}</>;
  const from = start, to = end + 1;
  return <>{formatted.slice(0, from)}<mark className="ol-hl">{formatted.slice(from, to)}</mark>{formatted.slice(to)}</>;
}

export function NumberSummary({ number }: { number: string }) {
  return <Card><div className="ol-pick"><div><p className="ol-pick-label">{L('你选的号码', 'Your number')}</p><span className="ol-hero-number" style={{ marginTop: 8 }}><mark className="ol-hl">{formatPhone(number)}</mark></span></div><Seal chars={L('就它了', 'THIS ONE')} size={54} stamp /></div></Card>;
}
