import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { L } from '../../lib/i18n';
import { pointsText } from '../../lib/format';
import { NumberDisplay, NumberSlots } from '../../design/NumberDisplay';
import { copyText } from '../../design/CodeCard';
import { pulse } from '../../design/flow';
import { AreaCodeGrid } from '../../design/AreaCodeGrid';
import { Arrow, Label, LinkButton, Pulse } from '../../design/primitives';
import { PublicShell } from '../shell/PublicShell';
import { HomeSections } from './HomeSections';

/** Sample texts for the home inbox. Labelled "示例" on the page; nothing here comes from a real number. */
const SAMPLE = [
  { name: 'Venmo', from: L('短号 86753', 'Short code 86753'), time: '09:41', before: 'Venmo: Your verification code is ', code: '482913', after: '. Never share this code.' },
  { name: 'Google', from: L('短号 22000', 'Short code 22000'), time: '09:38', before: 'G-', code: '305119', after: ' is your Google verification code.' },
  { name: '+1 415 555 0123', from: L('手机号', 'Mobile'), time: '09:12', before: L('明天下午三点看房还是这个号码联系吗？', 'Is this still the number for tomorrow’s 3pm viewing?'), code: null, after: '' },
];

/** The site's signature action, tried before buying: tap the code in a text and it is copied. */
function SampleInbox() {
  const [copied, setCopied] = useState<string | null>(null);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <div className="dx-sample">
      <div className="dx-sample__head">
        <Label>{L('收件箱 · 示例', 'Inbox · sample')}</Label>
        <span className="dx-sample__hint" aria-live="polite">{copied ? L(`已复制 ${copied}`, `Copied ${copied}`) : L('点验证码试试', 'Tap a code to try')}</span>
      </div>
      <ul className="dx-sample__list">
        {SAMPLE.map(item => (
          <li key={item.name}>
            <span className="dx-sample__top"><strong>{item.name}</strong><span>{item.time}</span></span>
            <span className="dx-sample__from">{item.from}</span>
            <span className="dx-sample__body">
              {item.before}
              {item.code ? (
                <button type="button" className={copied === item.code ? 'dx-bubble__code dx-sample__code--done' : 'dx-bubble__code'}
                  onClick={async event => { const target = event.currentTarget; if (await copyText(item.code!)) { setCopied(item.code); pulse(target, 1.2); } }}>{item.code}</button>
              ) : null}
              {item.after}
            </span>
          </li>
        ))}
      </ul>
      <div className="dx-sample__composer" aria-hidden="true">
        <span>{L('回复短信…', 'Reply…')}</span><span className="dx-sample__soon">{L('发送即将开放', 'Sending soon')}</span>
      </div>
    </div>
  );
}

export function Home() {
  const navigate = useNavigate();
  const areas = useQuery({ queryKey: ['areas'], queryFn: ({ signal }) => api.areas(signal) });
  const summary = useQuery({ queryKey: ['summary'], queryFn: ({ signal }) => api.summary(signal) });
  const list = useMemo(() => (areas.data?.areas ?? []).slice().sort((a, b) => b.available - a.available).slice(0, 9).sort((a, b) => a.code.localeCompare(b.code)), [areas.data]);
  const [area, setArea] = useState<string | null>(null);
  useEffect(() => {
    if (!area && list.length) setArea((list.find(item => item.available > 0) ?? list[0]!).code);
  }, [area, list]);
  const numbers = useQuery({
    queryKey: ['numbers', area],
    queryFn: ({ signal }) => api.numbers(area!, null, signal),
    enabled: Boolean(area) && (list.find(item => item.code === area)?.available ?? 0) > 0,
  });
  const featured = numbers.data?.items[0] ?? null;
  const city = list.find(item => item.code === area);
  const strap = city ? `${city.city.toUpperCase()} — ${city.state.toUpperCase()} — LINE ${city.code}` : undefined;
  const [interacted, setInteracted] = useState(false);
  const total = summary.data?.countries.reduce((sum, country) => sum + country.available, 0) ?? null;

  return (
    <PublicShell strap={strap}>
      <section className="dx-hero">
      <div className="dx-hero__live">
        <span className="dx-hero__dot" aria-hidden="true" />
        {total === null ? L('正在读取在售号码', 'Checking numbers on sale')
          : total > 0 ? L(`现在可租 ${total} 个美国号码`, `${total} US numbers available now`) : L('暂未开售', 'Not on sale yet')}
        {city ? <span className="dx-hero__city">{L(`当前展示 ${city.code} · ${city.city}`, `Showing ${city.code} · ${city.city}`)}</span> : null}
      </div>
      <div className="dx-hero-number" aria-label={L('可以租的号码', 'A number you can rent')}>
        {featured
          ? <NumberDisplay number={featured.number} size="xl" signal={0} thin={2} animate={interacted} />
          : <NumberSlots area={area} label={L('暂时没有可展示的号码', 'No number to show right now')} />}
      </div>

      <div className="dx-home-grid">
        <section className="dx-home-grid__pitch">
          <h1 className="dx-h1" style={{ whiteSpace: 'pre-line' }}>{L('你的美国号码。\n收，也发。', 'Your US number.\nReceive. And send.')}</h1>
          <p className="dx-body-l" style={{ margin: 0, maxWidth: 460 }}>
            {L('一个只属于你的号码：收验证码、收短信，也能和人一来一回地聊。打开浏览器就能用。',
              'A number that is yours alone: get verification codes, receive texts and reply. Right in your browser.')}
          </p>
          <div className="dx-home-quote">
            <strong>{summary.data?.minPoints ? pointsText(summary.data.minPoints) : '—'}</strong>
            <span>{summary.data?.plans.length ? L(`${Math.min(...summary.data.plans.map(plan => plan.days))} 天起 · 美元计价 · 租期内只属于你`, `from ${Math.min(...summary.data.plans.map(plan => plan.days))} days · priced in USD · yours alone`) : L('暂未开售', 'Not on sale yet')}</span>
          </div>
          <div className="dx-cta-row">
            <LinkButton to={featured ? `/buy/${featured.area}?n=${featured.id}` : '/buy'} size="lg">
              {featured ? L('租下这个号码', 'Rent this number') : L('去选号', 'Browse numbers')} <Arrow />
            </LinkButton>
            <LinkButton to="/buy" size="lg" variant="outline">{L('看全部号码', 'All numbers')}</LinkButton>
          </div>
        </section>

        <section className="dx-home-grid__areas">
          <Label>{L('区号', 'Area code')}</Label>
          {areas.isPending ? <Pulse label={L('正在读取区号', 'Loading area codes')} /> : null}
          {areas.isError ? <p className="dx-muted" style={{ margin: 0 }}>{L('区号暂时读不到，请稍后刷新。', 'Area codes are unavailable, please refresh later.')}</p> : null}
          {list.length ? (
            <AreaCodeGrid
              areas={list}
              selected={area}
              onSelect={code => { setInteracted(true); setArea(code); }}
            />
          ) : areas.isSuccess ? <p className="dx-muted" style={{ margin: 0 }}>{L('暂时没有可租的号码。', 'No numbers available right now.')}</p> : null}
          {city ? <p className="dx-muted" style={{ margin: 0, fontSize: 14 }}>{L(`${city.code} · ${city.city}，现有 ${city.available} 个号码`, `${city.code} · ${city.city}, ${city.available} numbers now`)}</p> : null}
          {area ? <button type="button" className="dx-btn dx-btn--ghost" style={{ alignSelf: 'flex-start', paddingLeft: 0 }} onClick={() => navigate(`/buy/${area}`)}>{L(`看 ${area} 的全部号码`, `All ${area} numbers`)} <Arrow /></button> : null}
        </section>

        <section className="dx-home-grid__signal" aria-label={L('示例收件箱', 'Sample inbox')}>
          <SampleInbox />
        </section>
      </div>
      </section>

      <HomeSections plans={summary.data?.plans ?? []} />

    </PublicShell>
  );
}
