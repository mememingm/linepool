import { useState } from 'react';
import { api } from '../api';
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
  if (country && country !== 'us' && country !== 'areas') return <PublicLayout active="buy"><main className="ol-main"><Empty title={L('目前仅支持美国号码', 'Only US numbers are available for now')}><a href="/buy">{L('去选美国号码', 'Pick a US number')}</a></Empty></main></PublicLayout>;
  if (country === 'areas') return <AreaStep />;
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
      <div className="ol-choice-grid">{list.map((item, index) => <a key={item.code} className="ol-choice ol-area-card" style={order(index)} href={`/buy/us/${item.code}`}>
        <strong className="ol-mono">{item.code}</strong><span>{[name(item), item.state].filter(Boolean).join(' · ') || L('美国', 'United States')}</span><small>{L(`${item.available} 个可选`, `${item.available} available`)}</small>
        <span className="ol-area-bar" aria-hidden="true"><i style={{ width: `${Math.min(100, item.available * 12)}%` }} /></span></a>)}</div>}
  </main></PublicLayout>;
}

/**
 * /buy — tier selling (2026-11-20): the buyer picks a first-period tier (and optionally an area code); the server picks a
 * random number in it and checkout shows and locks that number. The full number list is never shown.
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
    window.history.replaceState(null, '', code ? `/buy/us/${code}` : '/buy');
  };
  const pick = async (tier: Tier) => {
    setBusy(tier.maxDays); setError(null);
    try {
      const { numberId } = await api.pick({ minDays: tier.minDays, maxDays: tier.maxDays, ...(area ? { area } : {}) });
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
      : !tiers.length ? <Empty title={L('暂未开售', 'Not on sale yet')}><span>{L('号码补货后会显示在这里。', 'Numbers will appear here once restocked.')}</span></Empty>
      : <>
        {area && tiers.every(tier => !tier.available) && <p className="ol-muted" style={{ marginBottom: 12 }}>{L(`区号 ${area} 暂时没有号码了，`, `No numbers left in area ${area}. `)}<button type="button" className="ol-btn ol-btn-quiet ol-btn-sm" onClick={() => choose('')}>{L('换成不限区号', 'Use any area')}</button></p>}
        <TierBills tiers={tiers} monthly={stock.data.monthly} action={(tier, index) => <Button variant={index === 0 ? 'primary' : 'ghost'} disabled={!tier.available || busy !== null} onClick={() => void pick(tier)}>
          {busy === tier.maxDays ? L('正在分配…', 'Assigning…') : tier.available ? L('随机分配一个号码 →', 'Assign me a number →') : L('这一档已售完', 'Sold out')}</Button>} />
        <p className="ol-muted" style={{ marginTop: 14 }}>{L('分配后号码会为你保留 10 分钟。不想要这个号码，返回这里再分配一次即可。', 'The assigned number is held for you for 10 minutes. Not keen on it? Come back and assign again.')}</p>
      </>}
  </main></PublicLayout>;
}

export function NumberSummary({ number }: { number: string }) {
  return <Card><div className="ol-pick"><div><p className="ol-pick-label">{L('你选的号码', 'Your number')}</p><span className="ol-hero-number" style={{ marginTop: 8 }}><mark className="ol-hl">{formatPhone(number)}</mark></span></div><Seal chars={L('就它了', 'THIS ONE')} size={54} stamp /></div></Card>;
}
