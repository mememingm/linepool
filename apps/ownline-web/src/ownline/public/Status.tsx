import { useEffect, useState, type CSSProperties } from 'react';
import { Activity, ArrowRight, CheckCircle2, Clock3, Radio, RefreshCw, ShieldCheck, Smartphone } from 'lucide-react';
import { api } from '../api';
import { ErrorBox, LinkButton, Loading, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { L, LOCALE } from '../i18n';

const fmt = (n: number) => n.toLocaleString(LOCALE);

function clockHms(iso: string) {
  const d = new Date(iso);
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map(v => String(v).padStart(2, '0')).join(':');
}

function hourLabel(iso: string) {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:00`;
}

function relativeTime(iso: string | null, nowMs: number) {
  if (!iso) return L('暂无记录', 'No data yet');
  const sec = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 1000));
  if (sec < 10) return L('刚刚', 'Just now');
  if (sec < 60) return L(`${sec} 秒前`, `${sec}s ago`);
  const min = Math.floor(sec / 60);
  if (min < 60) return L(`${min} 分钟前`, `${min}m ago`);
  const hr = Math.floor(min / 60);
  if (hr < 24) return L(`${hr} 小时前`, `${hr}h ago`);
  return L(`${Math.floor(hr / 24)} 天前`, `${Math.floor(hr / 24)}d ago`);
}

export default function StatusPage() {
  useTitle(L('实时收码状态', 'Live SMS status'));
  const load = useLoad(signal => api.status(signal), [], 15000);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(t);
  }, []);

  const data = load.data;
  const maxHour = Math.max(1, ...(data?.hourly.map(h => h.count) ?? [1]));
  const maxDay = Math.max(1, ...(data?.daily.map(d => d.count) ?? [1]));
  const maxSvc = Math.max(1, ...(data?.topServices.map(s => s.count) ?? [1]));
  const dailyAvg7 = data ? Math.round(data.totals.last7d / 7) : 0;

  return <PublicLayout active="status">
    <main className="ol-main ol-status-page">
      <header className="ol-page-head">
        <div>
          <p className="ol-status-kicker">
            <span className={`ol-status-dot${data && !data.online ? ' is-idle' : ''}`} aria-hidden="true" />
            {data
              ? data.online
                ? L('美国实体卡通道运行中 · 每 15 秒自动刷新', 'US SIM channels online · refreshes every 15s')
                : L('通道同步检查中', 'Checking channel sync')
              : L('正在读取实时状态…', 'Loading live telemetry…')}
          </p>
          <h1>{L('实时收码动态', 'Live SMS status')}</h1>
          <p>{L('来自 OwnLine 美国实体手机卡通道的实时收信统计（只收不发）。为保护用户隐私，所有展示记录均隐去后 7 位号码、验证码数字与短信正文。', 'Real-time SMS reception metrics from OwnLine US SIM channels (receive-only). All feed rows mask the last 7 digits, code digits and message text.')}</p>
        </div>
        <div className="ol-row">
          <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" disabled={load.loading} onClick={load.reload}>
            <RefreshCw size={14} aria-hidden="true" />{load.loading && data ? L('刷新中…', 'Refreshing…') : L('立即刷新', 'Refresh')}
          </button>
        </div>
      </header>

      {load.error && !data ? <ErrorBox error={load.error} onRetry={load.reload} />
        : !data ? <Loading label={L('正在读取实时收码数据…', 'Loading live SMS stats…')} />
        : <>
          <section className="ol-status-kpis" aria-label={L('核心指标', 'Key metrics')}>
            <div className="ol-status-kpi is-highlight">
              <span className="ol-status-kpi-label"><Activity size={14} aria-hidden="true" />{L('近 24 小时收信', 'Last 24 hours')}</span>
              <strong className="ol-mono">{fmt(data.totals.last24h)}</strong>
              <small>{L(`过去 1 小时 +${fmt(data.totals.lastHour)} 条 · 今日 ${fmt(data.totals.today)} 条`, `+${fmt(data.totals.lastHour)} in the last hour · ${fmt(data.totals.today)} today`)}</small>
            </div>
            <div className="ol-status-kpi">
              <span className="ol-status-kpi-label"><Radio size={14} aria-hidden="true" />{L('近 7 天收信', 'Last 7 days')}</span>
              <strong className="ol-mono">{fmt(data.totals.last7d)}</strong>
              <small>{L(`日均约 ${fmt(dailyAvg7)} 条`, `~${fmt(dailyAvg7)} / day average`)}</small>
            </div>
            <div className="ol-status-kpi">
              <span className="ol-status-kpi-label"><CheckCircle2 size={14} aria-hidden="true" />{L('累计送达短信', 'Total received')}</span>
              <strong className="ol-mono">{fmt(data.totals.total)}</strong>
              <small>{L(`近 30 天 ${fmt(data.totals.last30d)} 条`, `${fmt(data.totals.last30d)} in last 30 days`)}</small>
            </div>
            <div className="ol-status-kpi">
              <span className="ol-status-kpi-label"><Smartphone size={14} aria-hidden="true" />{L('美国实体号池', 'US SIM pool')}</span>
              <strong className="ol-mono">{fmt(data.activeNumbers)}</strong>
              <small><Clock3 size={12} aria-hidden="true" /> {L('最近到达：', 'Latest: ')}{relativeTime(data.latestMessageAt, now)}</small>
            </div>
          </section>

          <div className="ol-status-grid">
            <section className="ol-status-box" aria-label={L('实时收码到达屏', 'Live arrival feed')}>
              <div className="ol-status-box-head">
                <div>
                  <h2>{L('实时到达屏（脱敏）', 'Live arrival feed (masked)')}</h2>
                  <p>{L('按收到时间倒序展示最新真实到达记录', 'Most recent real arrivals, newest first')}</p>
                </div>
                <span className="ol-status-privacy"><ShieldCheck size={13} aria-hidden="true" />{L('已隐藏隐私', 'Privacy masked')}</span>
              </div>
              {data.recent.length ? <ol className="ol-status-feed">
                {data.recent.map(item => <li key={item.id}>
                  <span className="ol-status-time ol-mono">{clockHms(item.receivedAt)}</span>
                  <span className="ol-status-svc">{item.service ?? L('短信验证码', 'Verification SMS')}</span>
                  <span className="ol-status-num ol-mono">+1 ({item.area}) •••-••••</span>
                  <span className="ol-status-tag" data-code={item.hasCode || undefined}>
                    {item.hasCode ? L('验证码已送达', 'Code delivered') : L('短信已送达', 'SMS received')}
                  </span>
                  <span className="ol-status-ago">{relativeTime(item.receivedAt, now)}</span>
                </li>)}
              </ol> : <p className="ol-muted" style={{ padding: '24px 0' }}>{L('暂无近期到达记录。', 'No recent arrivals yet.')}</p>}
            </section>

            <div className="ol-status-side">
              <section className="ol-status-box" aria-label={L('近 24 小时逐时收信量', 'Hourly SMS volume (24h)')}>
                <div className="ol-status-box-head">
                  <div>
                    <h2>{L('24 小时逐时脉冲', '24-hour pulse')}</h2>
                    <p>{L('每根柱子代表 1 小时内的真实收信条数', 'Each bar shows real SMS received per hour')}</p>
                  </div>
                </div>
                <div className="ol-status-bars is-hourly" role="img" aria-label={L(`近 24 小时共收信 ${data.totals.last24h} 条`, `${data.totals.last24h} SMS received in the last 24 hours`)}>
                  {data.hourly.map((bucket, idx) => <div key={bucket.hour} className="ol-status-bar"
                    data-now={idx === data.hourly.length - 1 || undefined}
                    title={`${hourLabel(bucket.hour)} · ${fmt(bucket.count)} ${L('条', 'SMS')}`}>
                    <b style={{ '--h': bucket.count ? Math.max(0.06, bucket.count / maxHour) : 0 } as CSSProperties} />
                    <span>{idx % 6 === 0 || idx === data.hourly.length - 1 ? hourLabel(bucket.hour).slice(0, 2) : ''}</span>
                  </div>)}
                </div>
              </section>

              <section className="ol-status-box" aria-label={L('近期活跃收码服务', 'Top active services')}>
                <div className="ol-status-box-head">
                  <div>
                    <h2>{L('近期热门收码服务', 'Top active services')}</h2>
                    <p>{L('基于最新收信样本自动识别（不含金融类）', 'Recognized from recent arrivals (non-financial)')}</p>
                  </div>
                </div>
                {data.topServices.length ? <ul className="ol-status-svcs">
                  {data.topServices.map(svc => <li key={svc.name}>
                    <div className="ol-status-svc-row">
                      {svc.slug
                        ? <a href={`/otp?platform=${encodeURIComponent(svc.slug)}`}><b>{svc.name}</b></a>
                        : <b>{svc.name}</b>}
                      <span className="ol-mono">{fmt(svc.count)}</span>
                    </div>
                    <span className="ol-status-meter"><i style={{ width: `${Math.max(6, Math.round(svc.count / maxSvc * 100))}%` }} /></span>
                  </li>)}
                </ul> : <p className="ol-muted">{L('样本统计中…', 'Gathering samples…')}</p>}
              </section>
            </div>
          </div>

          <section className="ol-status-box ol-status-daily" aria-label={L('近 14 天每日收信量', 'Daily SMS volume (14 days)')}>
            <div className="ol-status-box-head">
              <div>
                <h2>{L('近 14 天每日收信量', 'Daily volume (last 14 days)')}</h2>
                <p>{L(`按 ${data.timeZone} 统计每日真实收信条数`, `Daily real SMS count (${data.timeZone})`)}</p>
              </div>
            </div>
            <div className="ol-status-bars is-daily" role="img" aria-label={L('近 14 天每日收信量柱状图', '14-day daily SMS bar chart')}>
              {data.daily.map((bucket, idx) => <div key={bucket.day} className="ol-status-bar"
                data-now={idx === data.daily.length - 1 || undefined}
                title={`${bucket.day} · ${fmt(bucket.count)} ${L('条', 'SMS')}`}>
                <em>{bucket.count > 0 ? (bucket.count >= 1000 ? `${(bucket.count / 1000).toFixed(1)}k` : bucket.count) : ''}</em>
                <b style={{ '--h': bucket.count ? Math.max(0.05, bucket.count / maxDay) : 0 } as CSSProperties} />
                <span>{bucket.day.slice(5)}</span>
              </div>)}
            </div>
          </section>

          <section className="ol-status-cta">
            <div>
              <h2>{L('真实线路正在稳定收码，马上试试？', 'Real lines are receiving codes right now.')}</h2>
              <p>{L('一次性接码 15 分钟未收到自动全退；长期专属号整号独享、支持银行卡与 USDT。', 'One-time codes refund in full if none arrives in 15 min; long-term US numbers are yours alone.')}</p>
            </div>
            <div className="ol-row" style={{ flexWrap: 'wrap' }}>
              <LinkButton href="/otp" size="lg">{L('一次性接码', 'One-time code')} <ArrowRight size={16} aria-hidden="true" /></LinkButton>
              <LinkButton href="/buy" variant="ghost" size="lg">{L('挑长期专属号', 'Pick a long-term number')} <ArrowRight size={16} aria-hidden="true" /></LinkButton>
            </div>
          </section>
        </>}
    </main>
  </PublicLayout>;
}
