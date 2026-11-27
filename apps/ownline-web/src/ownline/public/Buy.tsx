import { useEffect, useState } from 'react';
import type { OwnlinePublicNumber } from '@linepool/contracts/ownline';
import { api } from '../api';
import { daysTier, track } from '../analytics';
import { usd } from '../money';
import { EGGS } from './eggs';
import { Button, Card, Empty, ErrorBox, Loading, formatPhone, go, useLoad, useTitle } from '../ui';
import { TierBills, type Tier } from './TierBills';
import { PublicLayout } from './PublicLayout';
import { NUMERALS, Seal } from '../ink';
import type { CSSProperties } from 'react';
import { L } from '../i18n';
import { areaCity } from './areaGeo';

const order = (index: number) => ({ '--i': Math.min(index, 24) }) as CSSProperties;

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
    <div className="ol-page-head"><div><h1>{L('按区号选号码', 'Pick by area code')}</h1><p>{L('美国号码按区号划分，区号通常对应一个城市或地区。不在意的话直接挑号码就行。', 'US numbers are grouped by area code, usually one city or region. If you don’t mind which, just pick any number.')}</p></div>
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
      go(`/buy/checkout?number=${numberId}`);
    } catch (failure) { setError(failure); stock.reload(); }
    finally { setBusy(null); }
  };
  const areaList = (areas.data?.areas ?? []).filter(item => item.available > 0);
  const tiers = stock.data?.tiers ?? [];
  return <PublicLayout active="buy"><main className="ol-main">
    <Steps current={0} />
    <div className="ol-page-head"><div><h1>{L('选一个时长档位', 'Choose a tier')}</h1>
      <p>{L('按号码剩余的天数分三档，越短越便宜。选好档位后系统随机分配一个号码，下单前能看到完整号码；到期后可以按 30 天续费。', 'Numbers are grouped by how many days they have left; shorter is cheaper. Pick a tier and we assign a random number — you see it in full before paying, and can renew every 30 days after.')}</p></div>
      <label className="ol-row" style={{ gap: 10, alignItems: 'center' }}><span className="ol-muted">{L('指定区号', 'Area code')}</span>
        <select className="ol-select" style={{ minWidth: 220 }} value={area} onChange={event => choose(event.target.value)} aria-label={L('指定区号（可选）', 'Area code (optional)')}>
          <option value="">{L('不限区号，随机', 'Any area, random')}</option>
          {area && !areaList.some(item => item.code === area) && <option value={area}>{area}</option>}
          {areaList.map(item => <option key={item.code} value={item.code}>{item.code} · {[areaCity(item.code, item.city), item.state].filter(Boolean).join(', ') || L('美国', 'US')} · {L(`${item.available} 个`, `${item.available}`)}</option>)}
        </select></label></div>
    {Boolean(error) && <div style={{ marginBottom: 16 }}><ErrorBox error={error} /></div>}
    {stock.error ? <ErrorBox error={stock.error} onRetry={stock.reload} /> : !stock.data ? <Loading label={L('正在读取档位', 'Loading tiers')} />
      : !tiers.length ? <Empty title={L('这里没有时长档位', 'No duration tiers here')}>
        <span>{L('这家店可能按固定套餐出售。到自选列表可以查看所有可选号码。', 'This shop may sell fixed packages. Browse every available number in the self-pick list.')}</span>
        <a className="ol-btn ol-btn-primary ol-btn-sm" style={{ marginTop: 12 }} href={`/buy/pick${area ? `?area=${area}` : ''}`}>{L('去自选列表 →', 'Browse the number list →')}</a>
      </Empty>
      : <>
        {area && tiers.every(tier => !tier.available) && <p className="ol-muted" style={{ marginBottom: 12 }}>{L(`区号 ${area} 暂时没有号码了，`, `No numbers left in area ${area}. `)}<button type="button" className="ol-btn ol-btn-quiet ol-btn-sm" onClick={() => choose('')}>{L('换成不限区号', 'Use any area')}</button></p>}
        <TierBills tiers={tiers} monthly={stock.data.monthly} action={(tier, index) => <Button variant={index === 0 ? 'primary' : 'ghost'} disabled={!tier.available || busy !== null} onClick={() => void pick(tier)}>
          {busy === tier.maxDays ? L('正在分配…', 'Assigning…') : tier.available ? L('随机分配一个号码 →', 'Assign me a number →') : L('这一档已售完', 'Sold out')}</Button>} />
        <p className="ol-muted" style={{ marginTop: 14 }}>{L('分配后号码会为你保留 10 分钟。不想要这个号码，返回这里再分配一次即可。', 'The assigned number is held for you for 10 minutes. Not keen on it? Come back and assign again.')}</p>
      </>}
    <div className="ol-row" style={{ marginTop: 28, gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
      <span className="ol-muted">{L('想要指定城市，或者带吉利数字的靓号？', 'Want a particular city or memorable digits?')}</span>
      <a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/buy/pick${area ? `?area=${area}` : ''}`}>{L('自己挑号码 →', 'Pick the number yourself →')}</a>
    </div>
  </main></PublicLayout>;
}

/**
 * /buy/pick — self-pick (restored 2026-11-21): choose an area code and search digits anywhere in the number (server-side),
 * then open the same checkout. Price follows the number's remaining days, exactly as with tiers.
 */
function PickStep() {
  useTitle(L('自己挑号码', 'Pick a number'));
  const params = new URLSearchParams(window.location.search);
  const [area, setArea] = useState(() => /^[2-9]\d{2}$/.test(params.get('area') ?? '') ? params.get('area')! : '');
  const [input, setInput] = useState(() => (params.get('digits') ?? '').replace(/\D/g, '').slice(0, 7));
  const [digits, setDigits] = useState(input);
  useEffect(() => { const timer = window.setTimeout(() => setDigits(input), 350); return () => window.clearTimeout(timer); }, [input]);
  useEffect(() => {
    const next = new URLSearchParams();
    if (area) next.set('area', area);
    if (digits) next.set('digits', digits);
    window.history.replaceState(null, '', `/buy/pick${next.size ? `?${next}` : ''}`);
  }, [area, digits]);
  const areas = useLoad(signal => api.areas(signal));
  const first = useLoad(signal => api.numbers({ area: area || null, digits }, signal), [area, digits]);
  const [pages, setPages] = useState<OwnlinePublicNumber[][]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [more, setMore] = useState<{ loading: boolean; error?: unknown }>({ loading: false });
  useEffect(() => { if (first.data) { setPages([first.data.items]); setCursor(first.data.nextCursor); } }, [first.data]);
  const loadMore = async () => {
    if (!cursor) return;
    setMore({ loading: true });
    try { const next = await api.numbers({ area: area || null, digits, cursor }); setPages(current => [...current, next.items]); setCursor(next.nextCursor); setMore({ loading: false }); }
    catch (error) { setMore({ loading: false, error }); }
  };
  const items = first.loading ? [] : pages.flat();
  const areaList = (areas.data?.areas ?? []).filter(item => item.available > 0);
  const aligned = items.some(item => item.firstDays);
  return <PublicLayout active="buy"><main className="ol-main">
    <Steps current={0} />
    <div className="ol-page-head"><div><h1>{L('自己挑号码', 'Pick the number yourself')}</h1>
      <p>{L('选区号、输入想要的数字（比如 520、888），挑中哪个就买哪个。价格按号码剩余天数计算，和档位一样。', 'Choose an area code and type the digits you want (e.g. 888). Price follows the days the number has left, same as the tiers.')}</p></div>
      <div className="ol-row" style={{ gap: 10, alignItems: 'center' }}>
        <select className="ol-select" style={{ minWidth: 220 }} value={area} onChange={event => { const code = event.target.value; setArea(code); if (code) track('area_select', { area: code }); }} aria-label={L('区号', 'Area code')}>
          <option value="">{L('不限区号', 'Any area')}</option>
          {area && !areaList.some(item => item.code === area) && <option value={area}>{area}</option>}
          {areaList.map(item => <option key={item.code} value={item.code}>{item.code} · {[areaCity(item.code, item.city), item.state].filter(Boolean).join(', ') || L('美国', 'US')} · {L(`${item.available} 个`, `${item.available}`)}</option>)}
        </select>
        <a className="ol-btn ol-btn-quiet ol-btn-sm" href={area ? `/buy/us/${area}` : '/buy'}>{L('← 按档位随机分配', '← Random by tier')}</a></div></div>
    <label className="ol-tail">
      <span>{L('想要的数字', 'Digits you want')}</span>
      <input className="ol-input" inputMode="numeric" maxLength={7} autoComplete="off" value={input} placeholder={L('比如 520', 'e.g. 520')} onChange={event => setInput(event.target.value.replace(/\D/g, ''))} />
      <b>{first.loading ? L('正在找…', 'Searching…') : L(`${items.length}${cursor ? '+' : ''} 个号码`, `${items.length}${cursor ? '+' : ''} numbers`)}</b>
    </label>
    {digits && EGGS[digits] && <p className="ol-tail-egg"><b className="ol-hl">{EGGS[digits]}</b></p>}
    {first.error ? <ErrorBox error={first.error} onRetry={first.reload} /> : first.loading ? <Loading label={L('正在读取号码', 'Loading numbers')} />
      : !items.length ? <Empty title={digits ? L(`没有包含 ${digits} 的号码`, `No number contains ${digits}`) : area ? L('这个区号暂时没有可选号码', 'No numbers in this area code right now') : L('暂时没有可选号码', 'No numbers available right now')}>
        <span>{digits ? L('试着少输几位，或者把区号改成“不限”。', 'Try fewer digits, or set the area code to any.') : L('号码补货后会显示在这里。', 'New numbers will show up here once restocked.')}</span></Empty>
      : <><div className="ol-table-wrap ol-numbers"><table className="ol-table">
        <thead><tr><th>{L('号码', 'Number')}</th><th>{aligned ? L('剩余天数 · 首期价', 'Days left · first period') : L('可选时长', 'Plans')}</th><th aria-label={L('操作', 'Action')} /></tr></thead>
        <tbody>{items.map((item, index) => {
          const view = () => { if (item.fromPoints != null) track('number_view', { days_tier: daysTier(item.firstDays ?? item.planDays[0]), price: item.fromPoints }); };
          return <tr key={item.id} style={order(index)} onClick={() => { view(); go(`/buy/checkout?number=${item.id}`); }} data-clickable>
          <td><a className="ol-number" href={`/buy/checkout?number=${item.id}`} onClick={event => { event.stopPropagation(); view(); }}><Highlight number={item.number} digits={digits} /></a></td>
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

/** +1 (213) 555-0142 with the first match of `digits` (searched after the country code) highlighted. */
function Highlight({ number, digits }: { number: string; digits: string }) {
  const formatted = formatPhone(number);
  if (!digits) return <>{formatted}</>;
  const at = number.replace(/\D/g, '').slice(1).indexOf(digits);
  if (at < 0) return <>{formatted}</>;
  const positions: number[] = [];
  let seen = -1;
  for (let i = 0; i < formatted.length; i++) if (/\d/.test(formatted[i]!)) { seen++; if (seen >= 1) positions.push(i); }
  const start = positions[at], end = positions[at + digits.length - 1];
  if (start === undefined || end === undefined) return <>{formatted}</>;
  return <>{formatted.slice(0, start)}<mark className="ol-hl">{formatted.slice(start, end + 1)}</mark>{formatted.slice(end + 1)}</>;
}

export function NumberSummary({ number }: { number: string }) {
  return <Card><div className="ol-pick"><div><p className="ol-pick-label">{L('你选的号码', 'Your number')}</p><span className="ol-hero-number" style={{ marginTop: 8 }}><mark className="ol-hl">{formatPhone(number)}</mark></span></div><Seal chars={L('就它了', 'THIS ONE')} size={54} stamp /></div></Card>;
}
