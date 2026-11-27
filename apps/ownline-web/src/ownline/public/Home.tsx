import { useCallback, useMemo, useState, type CSSProperties } from 'react';
import { api } from '../api';
import { LinkButton, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { Printer } from './Printer';
import { SignalMap } from './SignalMap';
import { areaCity } from './areaGeo';
import { Seal } from '../ink';
import { L } from '../i18n';
import { track } from '../analytics';
import './home.css';
import { usd } from '../money';
import { Line, TierBills } from './TierBills';
import { PlatformLogo } from './PlatformLogo';
import { AppSection } from './AppSection';
const FAQ: [string, string][] = [
  [L('一次性接码和长期专属号有什么区别？', 'One-time code or a long-term number?'), L('一次性接码：按平台买一次验证码，不用注册，15 分钟内收到才扣钱，适合注册完就不再用的账号。长期专属号：整个号码归你，租期内所有短信都能收，适合要反复登录、找回的账号。', 'One-time code: buy one code for one platform, no sign-up, charged only if it arrives within 15 minutes — for accounts you set up once. Long-term number: the whole number is yours and receives every SMS during the term — for accounts you log in to or recover again.')],
  [L('一次性接码没收到怎么办？', 'What if a one-time code never arrives?'), L('15 分钟内没收到验证码，钱全额退回余额，可以直接换一个号码再买。', 'If no code arrives within 15 minutes the full amount returns to your balance, and you can buy again on another number.')],
  [L('能发短信吗？', 'Can I send SMS?'), L('不能。专属号只接收短信。', 'No. OwnLine numbers only receive SMS.')],
  [L('能看到以前的短信吗？', 'Can I see older messages?'), L('只能看到你租用期间收到的短信，之前和之后的都看不到。', 'You only see messages received during your rental — nothing from before or after.')],
  [L('到期了怎么办？', 'What happens when it expires?'), L('到期后有 7 天保留期，期间可以续费同一个号码；过了保留期号码会被回收。', 'You get a 7-day grace period to renew the same number; after that the number is reclaimed.')],
  [L('保留期内续费要注意什么？', 'Anything to know about renewing during the grace period?'), L('号码到期后会暂停收码。保留期内续费成功后，需要等待几个小时才能恢复；暂停期间发来的短信收不到。想不中断，请在到期前续费。', 'Receiving pauses once the number expires. After you renew in the grace period it takes a few hours to resume, and messages sent during the pause are lost. Renew before it expires to avoid any gap.')],
  [L('号码会断线吗？', 'Can the number go offline?'), L('号码由运营商按月续期，极少数情况下续期会延迟，可能有几个小时收不到短信。', 'The carrier renews numbers monthly. In rare cases the renewal is delayed and SMS may not arrive for a few hours.')],
  [L('怎么付款？', 'How do I pay?'), L('先充值美元余额（USDT 按 1:1 计算），下单时直接从余额扣除；余额长期有效。', 'Top up a US dollar balance (USDT counts 1:1); orders are paid from it. Your balance never expires.')],
];

export default function Home() {
  useTitle('');
  const summary = useLoad(signal => api.summary(signal));
  const areas = useLoad(signal => api.areas(signal));
  const s = summary.data;
  const available = s?.countries.reduce((sum, country) => sum + country.available, 0) ?? 0;
  const areaList = useMemo(() => (areas.data?.areas ?? []).filter(area => area.available > 0), [areas.data]);
  const plans = s?.plans ?? [];
  const longest = plans.reduce((best, plan) => Math.max(best, plan.days), 0);
  const [picked, setPicked] = useState<string | null>(null);
  const area = areaList.find(item => item.code === picked) ?? areaList[0];
  const [mapSec, setMapSec] = useState<HTMLElement | null>(null);
  const readoutTarget = useCallback(() => mapSec?.querySelector<HTMLElement>('.ol-map-code') ?? null, [mapSec]);
  const areaName = (item: { code: string; city: string }) => areaCity(item.code, item.city);
  const fromPoints = s?.minPoints ?? plans[0]?.points;
  // PC-aligned shop: the first period is the number's remaining days, priced by tier; plans are then renewal prices.
  const tiers = s?.tiers ?? null;
  const monthly = plans.find(plan => plan.days === 30)?.points ?? null;
  const buyHref = area ? `/buy/us/${area.code}` : '/buy';
  const otp = useLoad(signal => api.otpPlatforms(signal).catch(() => null));
  const otpItems = otp.data?.items ?? [];
  const otpFrom = otpItems.length ? Math.min(...otpItems.map(item => item.points)) : null;

  return <PublicLayout active="home">
    <main className="ol-home">
      <section className="ol-home-hero">
        <div className="ol-home-copy">
          <p className="ol-bracket">{L('[ 美国手机号接码平台 / 一次性 · 长期 ]', '[ US phone numbers for verification codes / one-time · long-term ]')}</p>
          <h1>{L(<>美国手机号，<br />收<span className="ol-swipe">验证码</span>。</>, <>US numbers for<br />your <span className="ol-swipe">codes</span>.</>)}</h1>
          <div className="ol-doors">
            <a className="ol-door is-otp" href="/otp">
              <span className="ol-door-tag">{L('一次性接码', 'One-time code')}</span>
              <span className="ol-door-price"><b>{otpFrom === null ? '—' : usd(otpFrom)}</b>{L(' 起 / 条', ' up / code')}</span>
              <span className="ol-door-points">{L('不用注册 · 选平台就买 · 15 分钟没收到全退', 'No sign-up · pick a platform · full refund if no code in 15 min')}</span>
              <span className="ol-door-logos" aria-hidden="true">{otpItems.slice(0, 6).map(item => <PlatformLogo key={item.id} id={item.id} name={item.name} size={26} />)}{otpItems.length > 6 && <i>+{otpItems.length - 6}</i>}</span>
              <span className="ol-door-go">{L('马上接码 →', 'Get a code →')}</span>
            </a>
            <a className="ol-door is-lease" href="/buy" onClick={() => track('cta_click', { button: 'pick_number', position: 'hero' })}>
              <span className="ol-door-tag">{L('长期专属号', 'Long-term number')}</span>
              <span className="ol-door-price"><b>{fromPoints === undefined ? '—' : usd(fromPoints)}</b>{tiers ? L(' 起 / 首期', ' up / first period') : L(' 起 / 30 天', ' up / 30 days')}</span>
              <span className="ol-door-points">{L('整号独享 · 租期内所有短信都收 · 可续费', 'Yours alone · every SMS in the term · renewable')}</span>
              <span className="ol-door-stock">{summary.loading && !s ? L('正在读取…', 'Loading…') : L(`今天在售 ${available} 个号码`, `${available} numbers on sale today`)}</span>
              <span className="ol-door-go">{L('挑一个号码 →', 'Pick a number →')}</span>
            </a>
          </div>
          <a className="ol-app-hint" href="#app">{L('📱 有 Android App：验证码到了直接弹通知 →', '📱 Android app: codes arrive as notifications →')}</a>
          <p className="ol-uses-note">{L('真实美国手机号，只收不发。各平台是否接受以其规则为准。', 'Real US mobile numbers, receive-only. Whether a platform accepts a number is up to that platform.')}</p>
        </div>
        <Printer number={`+1 (${area?.code ?? '213'}) 555-01••`} place={area ? L(`${areaName(area) || area.code} · 示例号码`, `${areaName(area) || area.code} · sample number`) : L('示例号码', 'Sample number')} ready={!areas.loading || !!areas.data} />
      </section>

      {otpItems.length > 0 && <section className="ol-sec" id="otp">
        <SecHead no="01" title={L('一次性接码：点平台就能买。', 'One-time codes: pick a platform and buy.')} note={L('不用注册，付完款直接拿到号码和取码链接；15 分钟内收到验证码才扣钱。', 'No sign-up. Pay and you get a number and a pickup link; you are charged only if the code arrives within 15 minutes.')} />
        <div className="ol-sec-body ol-otp-wall">{otpItems.map(item => <a key={item.id} className="ol-otp-wall-cell" href={`/otp?platform=${encodeURIComponent(item.id)}`}
          aria-disabled={item.available === 0 || undefined}>
          <PlatformLogo id={item.id} name={item.name} size={34} />
          <span><b>{item.name}</b><small>{item.available === 0 ? L('暂时没号', 'Sold out') : usd(item.points)}</small></span>
        </a>)}</div>
      </section>}

      <AppSection no="02" />

      {areaList.length > 0 && <section className="ol-sec ol-sec-map" id="tail" ref={setMapSec}>
        <SecHead no="03" title={L('长期专属号：今天这些城市有号。', 'Cities with numbers today.')} />
        <SignalMap areas={areaList} selected={area?.code} onPick={code => { setPicked(code); track('area_select', { area: code }); }} hero={mapSec} target={readoutTarget}
          action={area && <LinkButton href={buyHref} onClick={() => track('cta_click', { button: 'pick_number', position: 'map' })}>{L(`要 ${area.code} 区号的号码 →`, `Get a ${area.code} number →`)}</LinkButton>} />
      </section>}

      <section className="ol-sec" id="plans">
        <SecHead no="04" title={L('长期专属号，你付的钱买到了什么。', 'What your money buys.')} note={L('号码自带短信额度，用完可加购短信包。目前仅支持美国号码。', 'Each number includes an SMS quota; add an SMS pack when it runs out. US numbers only for now.')} />
        <div className="ol-sec-body">
          {tiers?.length ? <TierBills tiers={tiers} monthly={monthly} action={(_, index) => <a className={`ol-btn ${index === 0 ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={buyHref} onClick={() => track('cta_click', { button: 'pick_number', position: 'pricing' })}>{L('去选号码', 'Pick a number')}</a>} /> : plans.length ? <div className="ol-bills" data-count={plans.length}>{plans.map((plan, index) => <div key={plan.days} className="ol-bill" style={{ '--i': index } as CSSProperties}>
            {plan.days === longest && plans.length > 1 && <Seal chars={L('最划算', 'BEST VALUE')} size={44} className="ol-bill-stamp" />}
            <p className="ol-bill-top"><span>OWNLINE</span><span>{L('收据', 'RECEIPT')} #{String(plan.days).padStart(3, '0')}</span></p>
            <h3>{plan.days} DAYS</h3>
            <Line k={L('美国手机号 ×1', 'US number ×1')} v={L('整号独享', 'Yours alone')} />
            <Line k={L('租期', 'Term')} v={L(`${plan.days} 天`, `${plan.days} days`)} />
            <Line k={L('短信额度', 'SMS quota')} v={L('已含', 'Included')} />
            <Line k={L('锁号 10 分钟', '10-minute hold')} v={L('免费', 'Free')} />
            <Line k={L('到期保留期', 'Grace period')} v={L('免费', 'Free')} />
            <Line k={L('发短信 / 打电话', 'Send SMS / calls')} v={L('不提供', 'Not offered')} no />
            <div className="ol-total"><span>{L('合计', 'Total')}</span><b>{usd(plan.points)}</b></div>
            <a className={`ol-btn ${plan.days === longest ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={buyHref} onClick={() => track('cta_click', { button: 'pick_number', position: 'pricing' })}>{L(`选 ${plan.days} 天`, `Choose ${plan.days} days`)}</a>
          </div>)}</div> : <p className="ol-muted">{summary.loading ? L('正在读取…', 'Loading…') : L('暂未开售', 'Not on sale yet')}</p>}
        </div>
      </section>

      <section className="ol-sec" id="help" data-split>
        <SecHead no="05" title={L('验证码没到？按这个顺序查。', 'Code not arriving? Check in this order.')} />
        <ol className="ol-sec-body ol-help">
          {[[L('号码还在租期内吗？', 'Is the number still in its term?'), L('在“我的号码”里看到期时间，到期后会暂停收短信。', 'Check the expiry in "My numbers"; receiving pauses once it expires.')],
            [L('刚续费的话，等几个小时。', 'Just renewed? Give it a few hours.'), L('保留期内续费后要几个小时才恢复，暂停期间的短信收不到。到期前续费就不会中断。', 'Renewing in the grace period takes a few hours to resume, and messages during the pause are lost. Renew before expiry to avoid a gap.')],
            [L('运营商偶尔会晚一点。', 'The carrier is occasionally late.'), L('号码按月续期，极少数情况会延迟几个小时。', 'Numbers renew monthly; rarely this is delayed by a few hours.')],
            [L('还是不行，找我们。', 'Still nothing? Tell us.'), L('把号码和大概时间发给客服，我们帮你查。', 'Send support the number and roughly when and we will check.')]].map(([title, text], index) =>
            <li key={title}><b aria-hidden="true">{'ABCD'[index]}</b><div><h3>{title}</h3><p>{text}</p></div></li>)}
        </ol>
      </section>

      <section className="ol-sec" id="faq" data-split>
        <SecHead no="06" title={L('常见问题', 'Questions people ask')} />
        <div className="ol-sec-body ol-faq">{FAQ.map(([q, a], index) => <details key={q} open={index === 0}><summary><span className="ol-faq-no">{String(index + 1).padStart(2, '0')}</span><span>{q}</span></summary><p>{a}</p></details>)}</div>
      </section>

      <section className="ol-close">
        <h2>{L(<>要一个验证码，<br />还是要一个号码？</>, <>Need one code,<br />or a number of your own?</>)}</h2>
        <div className="ol-close-go">
          <LinkButton href="/otp" size="lg">{L(otpFrom === null ? '一次性接码 →' : `一次性接码 ${usd(otpFrom)} 起 →`, otpFrom === null ? 'One-time code →' : `One-time code from ${usd(otpFrom)} →`)}</LinkButton>
          <a className="ol-btn ol-btn-ghost ol-btn-lg ol-close-alt" href={buyHref} onClick={() => track('cta_click', { button: 'pick_number', position: 'closing' })}>{L('长期专属号 →', 'Long-term number →')}</a>
        </div>
      </section>
    </main>
  </PublicLayout>;
}

function SecHead({ no, title, note }: { no: string; title: string; note?: string }) {
  return <div className="ol-sec-head">
    <span className="ol-sec-no" aria-hidden="true">{no}</span>
    <div className="ol-sec-title"><h2>{title}</h2>{note && <p className="ol-sec-note">{note}</p>}</div>
  </div>;
}

