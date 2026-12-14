import { useCallback, useMemo, useState, type CSSProperties } from 'react';
import { api } from '../api';
import { LinkButton, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { Printer } from './Printer';
import { SignalMap } from './SignalMap';
import { areaCity } from './areaGeo';
import { Seal } from '../ink';
import { L, LOCALE } from '../i18n';
import { track } from '../analytics';
import './home.css';
import { usd } from '../money';
import { Line, TierBills } from './TierBills';
import { AppSection } from './AppSection';
const TRUST = [
  L('真实美国实体手机卡', 'Real US SIM numbers'),
  L('30 天起租 · 支持按月续费', '30-day & monthly plans'),
  L('只收不发', 'Receive-only'),
  L('一卡一号一手机', 'One SIM · one number · one phone'),
  L('未分配成功自动退回', 'Automatic refund if unfulfilled'),
  L('支持 Visa / Mastercard 银行卡', 'Visa & Mastercard accepted'),
];
const HOW: [string, string][] = [
  [L('选择美国区号与租期', 'Choose a US area code & plan'), L('按城市区号或时长档位选择你的美国专属号码，支持 30 天及多月周期。', 'Pick a dedicated US mobile number by area code or duration tier, with monthly renewals.')],
  [L('邮箱登录并完成支付', 'Sign in & pay by card'), L('使用邮箱验证码登录并支付订单（支持银行卡支付服务额度），付款后立即分配完整号码。', 'Sign in with your email and pay securely by card; your full number is assigned immediately.')],
  [L('网页 / App 实时收信', 'Receive SMS on web or app'), L('租期内整个号码归你独享，电脑与手机网页直接查看短信（安卓另提供推送 App）。', 'Your number is dedicated to you for the whole term — read messages in any browser or our Android app.')],
];
const WHY: [string, string][] = [
  [L('真实美国手机号，非虚拟号', 'Real US mobile numbers, not VoIP'), L('每个号码均对应真实美国运营商实体 SIM 卡，适用于日常国际通信与账号安全验证。', 'Every number runs on a real US carrier SIM card for reliable everyday messaging and 2FA notifications.')],
  [L('一卡一号一手机，租期独享', 'One SIM, one number, dedicated to you'), L('一张实体卡只对应一个号码，租期内仅归你使用，不与他人共享或混用。', 'Each SIM carries one dedicated number assigned exclusively to you throughout your rental term.')],
  [L('严格隔离历史记录', 'Strict message isolation'), L('你只能看到自己租期内的短信内容，无法查看此前或此后其他用户的任何记录。', 'You only see messages delivered during your own active lease — never before or after.')],
  [L('清晰透明的 30 天续费机制', 'Transparent 30-day renewal rules'), L('无隐藏自动扣款；到期前可手动按月续费，到期后提供 7 天免费保留期，并有人工客服协助。', 'No surprise auto-billing. Renew manually every 30 days with a free 7-day grace period and live support.')],
];
const COMPARE: [string, string, string][] = [
  [L('号段属性', 'Number type'), L('真实美国运营商实体 SIM 卡号', 'Real US carrier SIM number'), L('网络虚拟号（VoIP），兼容度受限', 'Virtual VoIP number, often restricted')],
  [L('号码归属', 'Number exclusivity'), L('一卡一号一手机，租期内整号独享', 'One SIM per device, dedicated for your term'), L('多人共享或短时频繁轮换', 'Shared or frequently recycled pools')],
  [L('隐私隔离', 'Message isolation'), L('按租期严格隔离，仅可见本人租期内短信', 'Strictly isolated to your own active term'), L('公共收件箱或混杂历史记录', 'Shared inbox or mixed message history')],
  [L('长期续费与保留', 'Long-term continuity'), L('支持 30 天按月手动续费与 7 天保留期', 'Monthly manual renewal & 7-day grace period'), L('易被回收失效，难以长期稳定使用', 'Recycled quickly; hard to keep long-term')],
];
const FAQ: [string, string][] = [
  [L('OwnLine 提供什么服务？', 'What service does OwnLine provide?'), L('OwnLine（由 Westripa, LLC 运营）提供基于美国真实运营商实体 SIM 卡的长期专属号码租赁服务（只收不发），适用于合法个人与企业的跨国短信接收、工作沟通及账号 2FA 安全验证。', 'OwnLine (operated by Westripa, LLC) provides receive-only dedicated US mobile SIM number rentals for lawful personal and business SMS reception, international communication, and account 2FA security.')],
  [L('租期和续费怎么算？', 'How do rental terms and renewals work?'), L('每个号码按所选首期天数计费，支持按 30 天周期手动续费，不会擅自自动扣款。到期后提供 7 天免费保留期，可在保留期内继续续费同一号码。', 'Each number is billed for your chosen initial period and can be manually renewed in 30-day cycles with no automatic recurring charges. Expired numbers include a 7-day grace period.')],
  [L('能发短信或打电话吗？', 'Can I send SMS or make calls?'), L('不能。OwnLine 专属号仅支持接收短信，不支持发送短信、语音通话或紧急呼叫。', 'No. OwnLine dedicated numbers are receive-only for SMS and do not support outbound SMS, voice calls, or emergency calling.')],
  [L('所有服务商都会下发短信吗？', 'Does every third-party service deliver SMS?'), L('号码为真实美国运营商手机号，但特定第三方服务是否下发短信由对方规则决定，我们无法对第三方策略作出保证。', 'Numbers are real US carrier mobile numbers, though message delivery from any third-party service is controlled by that service\'s own rules.')],
  [L('能看到以前的短信吗？', 'Can I see older messages?'), L('只能看到你租用期间收到的短信，之前和之后的都看不到。', 'You only see messages received during your own rental term — nothing from before or after.')],
  [L('到期了怎么办？', 'What happens when a rental expires?'), L('到期后有 7 天保留期，期间可以续费同一个号码；过了保留期号码会被回收。', 'You get a 7-day grace period to renew the same number; after that the number is reclaimed.')],
  [L('保留期内续费要注意什么？', 'Anything to know about renewing during the grace period?'), L('号码到期后会暂停收信。保留期内续费成功后，需要等待几个小时才能恢复；暂停期间发来的短信收不到。想不中断，请在到期前续费。', 'Receiving pauses once the number expires. After renewing during the grace period it takes a few hours to resume, and messages sent during the pause are not delivered. Renew before expiry to avoid any gap.')],
  [L('号码会断线吗？', 'Can the number go offline?'), L('号码由运营商按月续期，极少数情况下续期会延迟，可能有几个小时收不到短信。', 'The carrier renews numbers monthly. In rare cases the renewal is delayed and SMS may not arrive for a few hours.')],
  [L('怎么付款？退款规则是什么？', 'How do I pay, and what is the refund policy?'), L('支持银行卡（Stripe 安全处理）以美元支付号码租期与 30 天续费服务额度。服务额度仅限用于支付 OwnLine 站内号码租赁与续费；如订单未成功分配，金额将自动退回。详情请参阅服务条款中的退款规则。', 'Payments are processed securely in USD via Stripe using supported bank cards for number rentals and 30-day renewal service credits. Service credits are used exclusively for OwnLine rentals and renewals. Any unfulfilled order is refunded automatically; see our Terms of Service for full details.')],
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
  // Load live per-tier stock so the home page matches /buy/ (in-stock cheapest badge & current floor price).
  const tierStock = useLoad(signal => api.tierStock(null, signal).catch(() => null));
  const tiers = tierStock.data?.tiers.length ? tierStock.data.tiers : (s?.tiers ?? null);
  const liveInStockMin = tierStock.data?.tiers.filter(t => t.available > 0).reduce((best, t) => Math.min(best, t.points), Infinity);
  const displayFromPoints = liveInStockMin !== undefined && Number.isFinite(liveInStockMin) ? liveInStockMin : fromPoints;
  const monthly = tierStock.data?.monthly ?? plans.find(plan => plan.days === 30)?.points ?? null;
  const buyHref = area ? `/buy/us/${area.code}` : '/buy';
  const liveStatus = useLoad(signal => api.status(signal).catch(() => null), [], 30000);
  const st = liveStatus.data;

  return <PublicLayout active="home">
    <main className="ol-home">
      <section className="ol-home-hero">
        <div className="ol-home-copy">
          <p className="ol-bracket">{L('[ 美国实体手机卡 · 长期专属号码租赁 · 只收不发 ]', '[ Dedicated US SIM Numbers · Monthly Rental · Receive-Only ]')}</p>
          <h1>{L(<>美国专属号，<br />租期内<span className="ol-swipe">只归你</span>。</>, <>Dedicated US<br />SIM <span className="ol-swipe">numbers</span>.</>)}</h1>
          <ul className="ol-trust">{TRUST.map(item => <li key={item}>{item}</li>)}</ul>
          <div className="ol-doors" data-single>
            <a className="ol-door is-lease" href="/buy" onClick={() => track('cta_click', { button: 'pick_number', position: 'hero' })}>
              <span className="ol-door-tag">{L('长期专属号 · 30 天续费', 'Dedicated US Number · Monthly')}</span>
              <span className="ol-door-price">{L(<>{<b>{displayFromPoints === undefined ? '—' : usd(displayFromPoints)}</b>}{tiers ? ' 起 / 首期' : ' 起 / 30 天'}</>, <>From <b>{displayFromPoints === undefined ? '—' : usd(displayFromPoints)}</b>{tiers ? ' / first period' : ' / 30 days'}</>)}</span>
              <span className="ol-door-points">{L('真实美国实体 SIM 卡 · 整号独享 · 到期支持按月续费或 7 天保留', 'Real US carrier SIM · yours alone for the full term · manual 30-day renewal')}</span>
              <span className="ol-door-stock">{summary.loading && !s ? L('正在读取…', 'Loading…') : L(`当前在售 ${available} 个美国号码`, `${available} US ${available === 1 ? 'number' : 'numbers'} available today`)}</span>
              <span className="ol-door-go">{L('挑选专属号码 →', 'Pick a US number →')}</span>
            </a>
          </div>
          <a className="ol-app-hint" href="#app">{L('网页直接可用 · 另有 Android 推送 App →', 'Works in any browser · Android push app available →')}</a>
        </div>
        <Printer number={`+1 (${area?.code ?? '213'}) 555-01••`} place={area ? L(`${areaName(area) || area.code} · 示例号码`, `${areaName(area) || area.code} · sample number`) : L('示例号码', 'Sample number')} ready={!areas.loading || !!areas.data} />
      </section>

      {st && st.totals.total > 0 && <a className="ol-pulse" href="/status" aria-label={L('查看线路运行状态', 'View live line status')}>
        <span className="ol-pulse-live">
          <i className={st.online ? undefined : 'is-idle'} aria-hidden="true" />
          <b>{st.online ? L('线路运行正常', 'Live · Lines online') : L('线路状态检查中', 'Line status')}</b>
        </span>
        <span className="ol-pulse-metrics">
          <span>{L('近 24 小时', 'Last 24h')} <b className="ol-mono">{st.totals.last24h.toLocaleString(LOCALE)}</b> {L('条', 'SMS')}</span>
          <span>{L('近 7 天', 'Last 7d')} <b className="ol-mono">{st.totals.last7d.toLocaleString(LOCALE)}</b> {L('条', 'SMS')}</span>
          <span>{L('累计送达', 'Total')} <b className="ol-mono">{st.totals.total.toLocaleString(LOCALE)}</b> {L('条', 'SMS')}</span>
          {st.activeNumbers > 0 && <span>{L('美国实体号池', 'US SIMs')} <b className="ol-mono">{st.activeNumbers.toLocaleString(LOCALE)}</b></span>}
        </span>
        <span className="ol-pulse-go">{L('查看线路状态 →', 'Line status →')}</span>
      </a>}

      <section className="ol-how" aria-label={L('3 步使用流程', 'How it works in 3 steps')}>
        <p className="ol-how-kicker">{L('[ 3 步开通专属美国号码 / 网页直接可用 ]', '[ 3 steps to your dedicated US number / works on web ]')}</p>
        <ol className="ol-how-grid">
          {HOW.map(([title, text], index) => <li key={title}>
            <span className="ol-how-no" aria-hidden="true">0{index + 1}</span>
            <div><h3>{title}</h3><p>{text}</p></div>
          </li>)}
        </ol>
      </section>

      <section className="ol-sec" id="why">
        <SecHead no="01" title={L('为什么选择实体卡专属号。', 'Why dedicated real SIM numbers.')} />
        <div className="ol-sec-body">
          <div className="ol-why">{WHY.map(([title, text]) => <div key={title}><h3>{title}</h3><p>{text}</p></div>)}</div>
          <div className="ol-compare-wrap">
            <table className="ol-compare" aria-label={L('实体手机卡与虚拟号对比', 'Real SIM vs virtual VoIP comparison')}>
              <thead>
                <tr>
                  <th scope="col">{L('对比项', 'Comparison')}</th>
                  <th scope="col" className="is-ownline">{L('OwnLine 美国实体卡', 'OwnLine Real US SIM')}</th>
                  <th scope="col">{L('常见虚拟号 / VoIP', 'Typical Virtual / VoIP')}</th>
                </tr>
              </thead>
              <tbody>
                {COMPARE.map(([label, own, voip]) => <tr key={label}>
                  <th scope="row">{label}</th>
                  <td className="is-ownline">{own}</td>
                  <td>{voip}</td>
                </tr>)}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <AppSection no="02" />

      {areaList.length > 0 && <section className="ol-sec ol-sec-map" id="tail" ref={setMapSec}>
        <SecHead no="03" title={L('今天这些美国城市有号。', 'US cities with numbers today.')} />
        <SignalMap areas={areaList} selected={area?.code} onPick={code => { setPicked(code); track('area_select', { area: code }); }} hero={mapSec} target={readoutTarget}
          action={area && <LinkButton href={buyHref} onClick={() => track('cta_click', { button: 'pick_number', position: 'map' })}>{L(`选择 ${area.code} 区号号码 →`, `Get a ${area.code} number →`)}</LinkButton>} />
      </section>}

      <section className="ol-sec" id="plans">
        <SecHead no="04" title={L('清晰的租期与续费价格。', 'Clear rental & monthly pricing.')} />
        <div className="ol-sec-body">
          {tiers?.length ? <TierBills tiers={tiers} monthly={monthly} action={(tier, _, isBest) => <a className={`ol-btn ${isBest ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={buyHref} aria-disabled={tier.available === 0 || undefined} onClick={() => track('cta_click', { button: 'pick_number', position: 'pricing' })}>{tier.available === 0 ? L('已售完', 'Sold out') : L('去选号码', 'Pick a number')}</a>} /> : plans.length ? <div className="ol-bills" data-count={plans.length}>{plans.map((plan, index) => <div key={plan.days} className="ol-bill" style={{ '--i': index } as CSSProperties}>
            <p className="ol-bill-top"><span>OWNLINE</span><span>{L(`${plan.days} 天套餐`, `${plan.days}D PLAN`)}</span></p>
            <h3>{L(`${plan.days} 天`, `${plan.days} DAYS`)}</h3>
            {plan.days === longest && plans.length > 1 && <Seal chars={L('最划算', 'BEST VALUE')} size={52} className="ol-bill-stamp" />}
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
        <SecHead no="05" title={L('短信没收到？按这个顺序排查。', 'SMS not arriving? Check in this order.')} />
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
        <h2>{L(<>挑选一个属于你的<br />美国专属号码。</>, <>Pick a dedicated US<br />number of your own.</>)}</h2>
        <div className="ol-close-go">
          <LinkButton href={buyHref} size="lg" onClick={() => track('cta_click', { button: 'pick_number', position: 'closing' })}>{L('挑选专属号码 →', 'Pick a US number →')}</LinkButton>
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

