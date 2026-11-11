import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarClock, CheckCircle2, ChevronRight, Clock3, Info, Search, Send, ShoppingBag, ShoppingCart, Store } from 'lucide-react';
import type { AgentShopAlert, PcConnection, PcSession, User } from '../../../api/contracts';
import { queryClient, workspaceApi as api } from '../../../api/query-client';
import { useDisplayPreferences } from '../../../preferences/useDisplayPreferences';
import { pcError } from '../../pc-components';
import { numberState, numberStateLabels, numberStates, type NumberState } from '../../pc/shared';
import { alertMeta, alertUnits, badAlertKinds, type Tone } from '../diagnosis';
import { alertIcons } from '../icons';
import { SalesTable } from '../SalesTable';
import { Bars, Card, CountUp, Empty, Kpi, LinkButton, Page, PageHead, Pill, PlatformLogo, Ring, SkeletonRows, Sparkline, StackBar, TextLink, Track } from '../primitives';

type Props = { user: User; session: PcSession; connection: PcConnection; onOpenSale: (id: string) => void; onSearch: () => void };
const stateTones: Record<NumberState, Tone> = { AVAILABLE: 'ok', EXPIRED: 'warn', SOURCE_MISSING: 'bad', UNSUPPORTED: 'mute' };

export default function Overview({ user, session, onOpenSale, onSearch }: Props) {
  const p = useDisplayPreferences();
  const [range, setRange] = useState<7 | 14 | 30>(14);
  const overview = useQuery({ queryKey: ['pc-shop-overview', user.id], queryFn: async ({ signal }) => (await api.pcShopOverview({ signal })).data, refetchInterval: 30_000 }, queryClient);
  const recent = useQuery({ queryKey: ['pc-shop-sales', user.id, { pageSize: 6 }], queryFn: ({ signal }) => api.pcShopSales({ pageSize: 6 }, { signal }), refetchInterval: 60_000 }, queryClient);
  const shop = useQuery({ queryKey: ['pc-shop', user.id], queryFn: async ({ signal }) => (await api.pcShop({ signal })).data, staleTime: 30_000 }, queryClient);
  const data = overview.data;
  const now = new Date();
  const hour = now.getHours();
  const greeting = hour < 6 ? '夜深了' : hour < 12 ? '上午好' : hour < 18 ? '下午好' : '晚上好';
  const badAlerts = data?.alerts.filter(alert => badAlertKinds.includes(alert.kind)) ?? [];
  const watchAlerts = data?.alerts.filter(alert => !badAlertKinds.includes(alert.kind)) ?? [];
  const bad = badAlerts.reduce((sum, alert) => sum + alert.count, 0);
  const watch = watchAlerts.reduce((sum, alert) => sum + alert.count, 0) + (data?.endingSoon ?? 0);
  const d = data?.delivery7d;
  const denominator = d ? d.delivered + d.unmatched + d.ambiguous + d.failed : 0;
  const rate = d && denominator ? d.delivered / denominator * 100 : undefined;
  const distribution = d ? [
    { key: 'delivered', label: '已投递', value: d.delivered, tone: 'ok' as Tone },
    { key: 'noBuyer', label: '无对应买家', value: d.noBuyer, tone: 'mute' as Tone },
    { key: 'unmatched', label: '未识别平台', value: d.unmatched + d.ambiguous, tone: 'warn' as Tone },
    { key: 'retrying', label: '重试中', value: d.retrying, tone: 'info' as Tone },
    { key: 'failed', label: '投递失败', value: d.failed, tone: 'bad' as Tone },
  ] : [];
  const distTotal = distribution.reduce((sum, row) => sum + row.value, 0);

  // The overview returns 30 filled days, so the chart no longer samples the newest orders.
  const trendSeries = (data?.ordersByDay ?? []).slice(-range).map((row, index, all) => {
    const day = new Date(`${row.date}T00:00:00`);
    return { key: row.date, label: `${day.getMonth() + 1}/${day.getDate()}`, tip: p.date(day, { month: 'long', day: 'numeric' }), value: row.orders, today: index === all.length - 1 };
  });
  const trend = trendSeries.length ? trendSeries : Array.from({ length: range }, (_, index) => ({ key: String(index), label: '—', tip: '—', value: 0, today: index === range - 1 }));
  const trendTotal = trend.reduce((sum, row) => sum + row.value, 0);
  const best = trend.reduce((top, row) => row.value > top.value ? row : top, trend[0]!);
  const week = (data?.ordersByDay ?? []).slice(-7).map(row => row.orders);
  // ordersByDay is ascending and ends today; compare only when yesterday is present too.
  const days = data?.ordersByDay ?? [];
  const dayDiff = days.length >= 2 ? days[days.length - 1]!.orders - days[days.length - 2]!.orders : undefined;
  const endingSoon = data?.endingSoon ?? 0;

  const nowMs = now.getTime();
  const health = numberStates.map(state => ({ state, value: session.numbers.filter(number => numberState(number, nowMs) === state).length })).filter(row => row.value);
  const products = shop.data?.products ?? [];
  const alertRow = (alert: AgentShopAlert) => {
    const meta = alertMeta[alert.kind]; const Icon = alertIcons[alert.kind];
    return <a className="lp-console-alert" href={meta.href} key={alert.kind}>
      <span className="lp-console-alert-icon" data-tone={meta.tone}><Icon size={18} aria-hidden="true" /></span>
      <span><b>{p.t(meta.title)}</b><small>{p.t(meta.description)}</small></span>
      <span className="lp-console-alert-count">{p.n(alert.count)}<small>{p.t(alertUnits[alert.kind])}</small></span>
      <ChevronRight size={16} className="lp-console-chev" aria-hidden="true" />
    </a>;
  };

  return <Page>
    <PageHead
      eyebrow={<>{p.date(now, { month: 'long', day: 'numeric', weekday: 'long' })} · {data?.shop ? p.t(data.shop.kind === 'OFFICIAL' ? '官方店铺' : '代理店铺') : p.t('尚未开店')}</>}
      title={<>{p.t(greeting)}，<em>{user.displayName}</em></>}
      lead={!data ? p.t('正在汇总你的店铺和号码…') : bad ? <>{p.t('有')} <b>{p.n(bad)}</b> {p.t('个问题会影响买家收码，建议先处理。')}</> : watch ? p.t('没有紧急问题，下面有几项可以留意。') : p.t('一切正常，买家的验证码会自动送达。')}
      actions={<><LinkButton href="/agent/products"><ShoppingBag size={15} aria-hidden="true" />{p.t('管理商品')}</LinkButton><button type="button" className="lp-console-btn" data-variant="primary" onClick={onSearch}><Search size={15} aria-hidden="true" />{p.t('查订单')}</button></>}
    />

    {data && !data.shop && <div className="lp-console-banner"><Store size={17} aria-hidden="true" /><span>{p.t('你的账号还没有店铺，买家暂时不能下单。开店由平台管理员操作；号码和短信仍可正常查看。')}</span></div>}

    {overview.error && !data ? <section className="lp-console-card"><Empty icon={AlertTriangle} title="总览暂时加载不了" description={pcError(overview.error)} action={<button type="button" className="lp-console-btn" onClick={() => void overview.refetch()}>{p.t('重新加载')}</button>} /></section> : <>
      <div className="lp-console-grid">
        <Kpi label="今日订单" icon={ShoppingCart} value={data?.sales.ordersToday} href="/agent/sales" side={<Sparkline values={week} />} foot={data && <><span>{p.t('近 7 天')} {p.n(data.sales.orders7d)} {p.t('单')}</span>{dayDiff !== undefined && <Pill tone={dayDiff > 0 ? 'ok' : 'mute'} dot={false}>{dayDiff > 0 ? p.t('较昨日 +{count}', { count: p.n(dayDiff) }) : dayDiff < 0 ? p.t('较昨日 -{count}', { count: p.n(-dayDiff) }) : p.t('与昨日持平')}</Pill>}</>} />
        <Kpi label="服务中的订单" icon={Clock3} value={data?.sales.activeServices} href="/agent/sales?status=ACTIVE" foot={<Pill tone="mute" dot={false}>{p.t('验证码自动投递给买家')}</Pill>} />
        <Kpi label="投递成功率 · 7 天" icon={Send} value={rate === undefined ? undefined : Number(rate.toFixed(1))} decimals={1} suffix="%" href="/agent/deliveries"
          side={rate !== undefined && <Ring value={rate} tone={rate >= 95 ? 'ok' : rate >= 85 ? 'warn' : 'bad'} />}
          foot={d ? (denominator ? <>{p.n(d.delivered)} {p.t('条已送达买家')}</> : p.t('近 7 天还没有需要投递的短信')) : null} />
        <Kpi label="待处理问题" icon={AlertTriangle} value={data ? bad : undefined} tone={bad ? 'alert' : undefined}
          foot={data && (bad ? <><Pill tone="bad">{p.n(bad)} {p.t('个影响收码')}</Pill>{watch > 0 && <span>{p.t('另有 {count} 项可留意', { count: p.n(watch) })}</span>}</> : watch > 0 ? <Pill tone="warn" dot={false}>{p.t('{count} 项可留意', { count: p.n(watch) })}</Pill> : <Pill tone="ok">{p.t('无紧急问题')}</Pill>)} />
      </div>

      <div className="lp-console-grid">
        <Card span={7} id="lp-console-alerts" title="待处理" description="按影响程度排序，点击直接定位到相关订单或记录">
          {!data ? <SkeletonRows rows={4} /> : badAlerts.length || watchAlerts.length || endingSoon ? <>
            {badAlerts.length > 0 && <><div className="lp-console-alert-group">{p.t('影响收码')}</div><div className="lp-console-alerts">{badAlerts.map(alertRow)}</div></>}
            {(watchAlerts.length > 0 || endingSoon > 0) && <><div className="lp-console-alert-group">{p.t('可留意')}</div><div className="lp-console-alerts">{watchAlerts.map(alertRow)}
              {endingSoon > 0 && <a className="lp-console-alert" href="/agent/sales?status=ACTIVE">
                <span className="lp-console-alert-icon" data-tone="warn"><CalendarClock size={18} aria-hidden="true" /></span>
                <span><b>{p.t('{count} 个服务 3 天内结束', { count: p.n(endingSoon) })}</b><small>{p.t('到期后买家收不到新验证码')}</small></span>
                <span className="lp-console-alert-count">{p.n(endingSoon)}<small>{p.t('笔服务')}</small></span>
                <ChevronRight size={16} className="lp-console-chev" aria-hidden="true" />
              </a>}</div></>}
          </> : <div className="lp-console-allclear"><span className="lp-console-alert-icon" data-tone="ok" style={{ width: 48, height: 48, borderRadius: 14 }}><CheckCircle2 size={22} aria-hidden="true" /></span><b>{p.t('没有需要处理的问题')}</b><span>{p.t('号码、投递和商品都正常。新的问题会第一时间出现在这里。')}</span></div>}
        </Card>

        <Card span={5} title="投递结果 · 近 7 天" description="号码收到的每条短信最终去了哪里" action={<TextLink href="/agent/deliveries">{p.t('明细')}</TextLink>}>
          <div className="lp-console-card-body">{!d ? <SkeletonRows rows={4} /> : <>
            <div className="lp-console-rate"><b><CountUp value={distTotal} /></b><span>{p.t('条短信')}</span></div>
            <StackBar rows={distribution} />
            <ul className="lp-console-legend">{distribution.map(row => <li key={row.key}><i data-tone={row.tone} /><span>{p.t(row.label)}</span><b>{p.n(row.value)}</b><small>{distTotal ? `${Math.round(row.value / distTotal * 100)}%` : '—'}</small></li>)}</ul>
            <div className="lp-console-note"><Info size={15} aria-hidden="true" /><span>{p.t('“无对应买家”指号码收到某平台短信时，该平台没有正在服务的订单，属于正常情况，不计入失败。')}</span></div>
          </>}</div>
        </Card>
      </div>

      <div className="lp-console-grid">
        <Card span={8} title="订单趋势" description="按下单时间统计，本机时区" action={<div className="lp-console-seg" role="group" aria-label={p.t('时间范围')}>{([7, 14, 30] as const).map(value => <button key={value} type="button" aria-pressed={range === value} onClick={() => setRange(value)}>{value} {p.t('天')}</button>)}</div>}>
          {!data ? <SkeletonRows rows={5} /> : <>
            <div className="lp-console-chart-stats"><div><b>{p.n(trendTotal)}</b><span>{p.t('订单数')}</span></div><div><b>{(trendTotal / range).toFixed(1)}</b><span>{p.t('日均')}</span></div><div><b>{best.value ? best.tip : '—'}</b><span>{p.t('最多的一天')}{best.value ? ` · ${p.n(best.value)} ${p.t('单')}` : ''}</span></div></div>
            <div className="lp-console-chart" key={range}>{trendTotal ? <Bars rows={trend} label="订单趋势" unit="单" /> : <Empty icon={ShoppingCart} title="这段时间还没有订单" description="买家在你的店铺下单后，趋势会显示在这里。" />}</div>
          </>}
        </Card>

        <Card span={4} title="号码与货架" description={<>{p.n(session.numbers.length)} {p.t('个号码 · 来自你的 PC 连接')}</>} action={<TextLink href="/agent/inventory">{p.t('查看')}</TextLink>}>
          <div className="lp-console-card-body">
            {health.length ? <div className="lp-console-health">{health.map(row => <div key={row.state}><span>{p.t(numberStateLabels[row.state])}</span><Track value={row.value / session.numbers.length * 100} tone={stateTones[row.state]} /><b>{p.n(row.value)}</b></div>)}</div> : <p className="lp-console-sub" style={{ margin: 0 }}>{p.t('PC 连接还没有同步到号码。')}</p>}
            <div className="lp-console-divider" />
            <div className="lp-console-kicker" style={{ marginBottom: 4 }}>{p.t('店铺货架')}</div>
            {products.length ? <ul className="lp-console-minilist">{products.slice(0, 5).map(product => <li key={product.id}>
              <span><PlatformLogo id={product.platformId} name={product.platformName} /><span>{product.name}</span></span>
              {product.adminHold ? <Pill tone="bad" dot={false}>{p.t('已下架')}</Pill> : !product.isActive ? <Pill tone="mute" dot={false}>{p.t('未上架')}</Pill> : product.availableCount <= 3 ? <Pill tone="warn" dot={false}>{p.t('剩')} {p.n(product.availableCount)}</Pill> : <span className="lp-console-mono lp-console-faint">{p.n(product.availableCount)} {p.t('可售')}</span>}
            </li>)}</ul> : <p className="lp-console-sub" style={{ margin: '6px 0 0' }}>{p.t(shop.data && !shop.data.shop ? '尚未开店。' : '还没有商品。')}</p>}
          </div>
        </Card>
      </div>

      <Card title="最近订单" description="点击查看投递情况和售后诊断" action={<TextLink href="/agent/sales">{p.t('全部订单')}</TextLink>}>
        {recent.isPending ? <SkeletonRows rows={4} /> : recent.data?.data.length ? <SalesTable rows={recent.data.data} onOpen={onOpenSale} compact /> : <Empty icon={ShoppingCart} title="还没有订单" description="买家在你的店铺下单后，订单会出现在这里。" action={<LinkButton href="/agent/products" size="sm"><Store size={14} aria-hidden="true" />{p.t('检查店铺商品')}</LinkButton>} />}
      </Card>
    </>}
  </Page>;
}
