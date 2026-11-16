import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../../lib/api';
import { L } from '../../lib/i18n';
import { pointsText } from '../../lib/format';
import { NumberDisplay, NumberSlots } from '../../design/NumberDisplay';
import { SignalBars, type Signal } from '../../design/SignalBars';
import { AreaCodeGrid } from '../../design/AreaCodeGrid';
import { Arrow, Label, LinkButton, Pulse } from '../../design/primitives';
import { PublicShell } from '../shell/PublicShell';
import { HomeSections } from './HomeSections';

/** A fixed illustration of the "one bar = one message" idea. Explicitly labelled as an illustration on the page. */
const ILLUSTRATION: Signal[] = [42, 88, 30, 120, 64, 150, 36, 72, 110, 50, 168, 28, 96, 58, 140, 80, 44, 126, 34, 100, 62, 176, 40, 84, 118, 26, 70, 132, 48, 90, 160, 38, 76, 108, 54, 146]
  .map((length, index) => ({ id: `i${index}`, length, direction: [3, 7, 10, 14, 19, 21, 26, 30, 34].includes(index) ? 'out' : 'in' }));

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

  return (
    <PublicShell strap={strap}>
      <section className="dx-hero-number" aria-label={L('可以租的号码', 'A number you can rent')}>
        {featured
          ? <NumberDisplay number={featured.number} size="xl" signal={0} thin={2} animate={interacted} />
          : <NumberSlots area={area} label={L('暂时没有可展示的号码', 'No number to show right now')} />}
      </section>

      <div className="dx-home-grid">
        <section className="dx-home-grid__pitch">
          <h1 className="dx-h1" style={{ whiteSpace: 'pre-line' }}>{L('你的美国号码。\n收，也发。', 'Your US number.\nReceive. And send.')}</h1>
          <p className="dx-body-l" style={{ margin: 0, maxWidth: 460 }}>
            {L('一个只属于你的号码：收验证码、收短信，也能和人一来一回地聊。打开浏览器就能用。',
              'A number that is yours alone: get verification codes, receive texts and reply. Right in your browser.')}
          </p>
          <div className="dx-cta-row">
            <LinkButton to={featured ? `/buy/${featured.area}?n=${featured.id}` : '/buy'} size="lg">
              {featured ? L('租下这个号码', 'Rent this number') : L('去选号', 'Browse numbers')} <Arrow />
            </LinkButton>
            <LinkButton to="/buy" size="lg" variant="outline">{L('看全部号码', 'All numbers')}</LinkButton>
          </div>
        </section>

        <section className="dx-home-grid__signal" aria-label={L('信号示意', 'Signal illustration')}>
          <Label>{L('SIGNAL · 示意：一根竖线是一条短信', 'SIGNAL · illustration: one bar is one message')}</Label>
          <SignalBars signals={ILLUSTRATION} />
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
          <div className="dx-home-price">
            <span className="dx-muted" style={{ fontSize: 14 }}>
              {summary.data?.plans.length ? L(`${Math.min(...summary.data.plans.map(plan => plan.days))} 天起`, `From ${Math.min(...summary.data.plans.map(plan => plan.days))} days`) : L('租期', 'Term')}
            </span>
            <strong>{summary.data?.minPoints ? pointsText(summary.data.minPoints) : '—'}</strong>
          </div>
          {area ? <button type="button" className="dx-btn dx-btn--ghost" style={{ alignSelf: 'flex-start', paddingLeft: 0 }} onClick={() => navigate(`/buy/${area}`)}>{L(`看 ${area} 的全部号码`, `All ${area} numbers`)} <Arrow /></button> : null}
        </section>
      </div>

      <HomeSections plans={summary.data?.plans ?? []} />

    </PublicShell>
  );
}
