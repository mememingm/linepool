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
import { AppSection } from './AppSection';
const TRUST = [
  L('美区云端工作号码托管', 'Dedicated US cloud business numbers'),
  L('30 天起订 · 按月灵活续期', '30-day & monthly SaaS plans'),
  L('云端收件箱 · 邮件/Webhook 转发', 'Cloud inbox · email & webhook forwarding'),
  L('订阅期内独立专属', 'Exclusive to your workspace'),
  L('未交付订单 3–7 个工作日原路退款', '3–7 business day refund if undelivered'),
  L('在线安全支付 · 美元透明计价', 'Secure online payment · USD pricing'),
];
const HOW: [string, string][] = [
  [L('选择美国区号与订阅周期', 'Choose a US area code & plan'), L('按城市区号或套餐档位选择美区云端工作号码，支持首期及 30 天按期续订。', 'Select a dedicated US cloud work number by city area code or subscription term, with manual 30-day renewals.')],
  [L('邮箱登录并完成订单支付', 'Sign in & complete checkout'), L('使用工作邮箱登录并通过在线安全支付（或人工/银行转账协助）完成套餐订阅，付款后立即生效。', 'Sign in with your email and complete checkout via secure online payment (or invoice/bank transfer support); your workspace activates immediately.')],
  [L('网页收件箱与团队协作转发', 'Cloud inbox & workflow forwarding'), L('订阅期内号码归您独享，在任意浏览器实时查看入站业务通知，并可配置邮件或 Webhook 转发给团队成员。', 'Your number stays exclusive to your account — manage incoming business messages in any browser or forward via email and webhooks.')],
];
const WHY: [string, string][] = [
  [L('稳定美区工作号码，适配跨境业务', 'Reliable US business numbers for global teams'), L('为出海个人、跨境电商与分布式团队提供稳定的美区本地工作号码，集中接收客户订单、物流与重要业务通知。', 'Built for global sellers, founders, and distributed teams who need a consistent US number for order alerts, vendor updates, and business notifications.')],
  [L('独立号码托管与团队协作转发', 'Long-term hosting & team forwarding'), L('订阅期内号码独立分配给您的账户，支持按需将入站消息转发至指定企业邮箱或内部协作 Webhook。', 'Each number is hosted exclusively for your subscription and supports forwarding incoming messages to verified team emails or internal webhooks.')],
  [L('清晰的权限与数据隔离', 'Clean workspace data isolation'), L('您的云端收件箱仅保留当前订阅周期内的消息记录，保障业务通信数据独立、私密、可审计。', 'Your cloud inbox keeps records strictly scoped to your active subscription period for clean, private business communication.')],
  [L('透明按期订阅，无隐藏自动扣款', 'Transparent pricing, no surprise auto-billing'), L('按月或按档期直购明码标价（USD），不开启未经授权的自动续费；到期后提供 7 天宽限期并配备人工邮件客服。', 'Clear USD pricing per plan with no hidden auto-charges. Renew manually every 30 days with a 7-day grace period and dedicated email support.')],
];
const COMPARE: [string, string, string][] = [
  [L('号段稳定性', 'Number reliability'), L('美区本地运营商号段，适合长期业务通知托管', 'US local carrier-grade numbers for long-term hosting'), L('公共临时通道，稳定性与送达率难以保障', 'Shared temporary channels with inconsistent delivery')],
  [L('账户归属', 'Workspace ownership'), L('订阅期内独立专属，绑定您的工作台与协作流程', 'Dedicated to your account throughout your subscription'), L('多人共用或频繁更换号码', 'Shared across multiple users or frequently rotated')],
  [L('协作与转发', 'Team & forwarding'), L('支持网页实时查看、邮件转发、Webhook 与只读 API', 'Web inbox, email forwarding, webhooks & read-only API'), L('缺少团队通知路由与工作流集成', 'No workflow routing or team inbox tools')],
  [L('计费与续期', 'Billing & renewal'), L('按期套餐直付，手动 30 天续期与 7 天宽限期', 'Direct term plans, manual 30-day renewal & 7-day grace'), L('捆绑自动扣款或费用结构不透明', 'Opaque recurring charges or lock-in contracts')],
];
const FAQ: [string, string][] = [
  [L('OwnLine 提供什么服务？', 'What service does OwnLine provide?'), L('OwnLine（getownline.com）是面向出海个人与企业团队的美区云端工作号码与消息收件箱 SaaS 订阅平台，提供长期号码托管、网页消息收件箱、邮件/Webhook 转发与团队协作通知管理。', 'OwnLine (getownline.com) is a cloud US business number and message inbox SaaS platform for cross-border professionals and teams, offering long-term number hosting, a web message inbox, and email/webhook forwarding.')],
  [L('订阅周期和续费怎么算？', 'How do subscription terms and renewals work?'), L('所有套餐均以美元（USD）按选定首期或 30 天周期直接计费，不开启未经确认的自动扣款。到期后提供 7 天免费宽限期，期间可手动续订同一号码。', 'All plans are billed transparently in USD for your chosen initial period and can be manually renewed in 30-day cycles with no automatic recurring charges. A 7-day grace period is included after expiry.')],
  [L('支持哪些消息与协作功能？', 'What messaging and collaboration features are included?'), L('OwnLine 专注于入站业务消息托管与云端收件箱管理，支持网页实时接收、关键词检索、邮件转发、Webhook 推送及只读 API 查询；不包含语音通话、外发短信或紧急呼叫（911）。', 'OwnLine focuses on inbound business message hosting and cloud inbox management, including real-time web viewing, search, email/webhook forwarding, and read-only API access. Outbound SMS, voice calls, and emergency calling (911) are not included.')],
  [L('不同第三方平台的通知策略有何差异？', 'How do third-party notification policies apply?'), L('OwnLine 提供稳定的美区工作号码与云端收件箱服务，但具体第三方平台的通知下发频率与规则由该平台自行决定。', 'OwnLine provides reliable US business number hosting and cloud inbox delivery; notification rules and sending frequency remain controlled by each third-party platform.')],
  [L('收件箱数据的隐私如何保障？', 'How is inbox privacy protected?'), L('您仅能访问当前有效订阅周期内送达至您专属工作台的业务消息，数据按工作台严格隔离，我们不出售任何用户数据。', 'You only access messages delivered to your workspace during your active subscription. Workspace data is strictly isolated and never sold.')],
  [L('订阅到期后号码如何保留？', 'What happens when a subscription expires?'), L('到期后系统提供 7 天免费宽限期，期间您可以随时手动续订同一号码以保持业务连续性；如在宽限期内决定不再续订，到期后服务自动终止。', 'You receive a 7-day free grace period to manually renew the same number for continuity. If you choose not to renew during the grace period, the subscription ends automatically.')],
  [L('宽限期内续订有什么需要注意的？', 'Anything to know about renewing during the grace period?'), L('到期后会暂时停止接收新消息。在宽限期内完成续订后通常需要数小时恢复线路同步，建议在到期前完成续期以免遗漏重要业务通知。', 'Message reception pauses once a plan expires. Renewing during the grace period may take a few hours to re-sync; renew before expiry to avoid interruption.')],
  [L('支持哪些付款方式？退款政策是什么？', 'How do I pay, and what is the refund policy?'), L('我们支持在线安全支付（按页面展示的可用主流支付渠道以 USD 结算），同时为企业及老客户提供人工/银行转账续费协助。如遇未交付、重复扣款或确认的持续服务故障，可发邮件至 support@getownline.com 申请退款，审核通过后 3–7 个工作日内原路退回原支付方式。详情见退款政策页（/refund）。', 'We support secure online payments in USD via available payment channels, plus manual invoice/bank transfer renewal assistance for returning and business customers. For undelivered orders, duplicate charges, or verified service outages, email support@getownline.com — approved refunds return to the original payment method within 3–7 business days. See /refund for full terms.')],
  [L('如何联系客服？工作时间是什么？', 'How can I reach customer support?'), L('请发送邮件至 support@getownline.com（服务时间：周一至周日 09:00–21:00 UTC+8，工作日 24 小时内响应），邮件中附上订单号与注册邮箱即可快速核查。', 'Email us at support@getownline.com (Mon–Sun 09:00–21:00 UTC+8; responses within 24 hours on business days) with your order number and account email.')],
];
const FALLBACK_TIERS = [
  { minDays: 1, maxDays: 10, points: 390, available: undefined },
  { minDays: 11, maxDays: 20, points: 690, available: undefined },
  { minDays: 21, maxDays: 30, points: 990, available: undefined },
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

  return <PublicLayout active="home">
    <main className="ol-home">
      <section className="ol-home-hero">
        <div className="ol-home-copy">
          <p className="ol-bracket">{L('[ 出海个人与企业 · 美区云端工作号码与消息收件箱 SaaS ]', '[ Cloud US Business Numbers · Message Inbox SaaS ]')}</p>
          <h1>{L(<>美区云端工作号，<br />业务消息<span className="ol-swipe">一站托管</span>。</>, <>Cloud US business<br />numbers &amp; <span className="ol-swipe">inbox</span>.</>)}</h1>
          <ul className="ol-trust">{TRUST.map(item => <li key={item}>{item}</li>)}</ul>
          <div className="ol-doors" data-single>
            <a className="ol-door is-lease" href="/buy" onClick={() => track('cta_click', { button: 'pick_number', position: 'hero' })}>
              <span className="ol-door-tag">{L('云端工作号码订阅 · 30 天灵活续期', 'Cloud US Number Subscription · Monthly')}</span>
              <span className="ol-door-price">{L(<>{<b>{displayFromPoints === undefined ? '$3.90' : usd(displayFromPoints)} USD</b>}{tiers ? ' 起 / 首期套餐' : ' 起 / 30 天'}</>, <>From <b>{displayFromPoints === undefined ? '$3.90' : usd(displayFromPoints)} USD</b>{tiers ? ' / first term' : ' / 30 days'}</>)}</span>
              <span className="ol-door-points">{L('独立美区工作号码托管 · 网页收件箱与邮件/Webhook 转发 · 按月透明订阅', 'Dedicated US number hosting · web inbox + email/webhook forwarding · transparent monthly renewal')}</span>
              <span className="ol-door-stock">{summary.loading && !s ? L('正在读取实时库存…', 'Checking live inventory…') : available > 0 ? L(`当前可选 ${available} 个美区工作号码`, `${available} US ${available === 1 ? 'number' : 'numbers'} ready today`) : L('查看全部公开套餐与价格明细', 'View full plans & USD pricing')}</span>
              <span className="ol-door-go">{L('查看套餐并挑选号码 →', 'View plans & pick a number →')}</span>
            </a>
          </div>
          <a className="ol-app-hint" href="#plans">{L('无需登录即可浏览全部 USD 套餐价格与权益 →', 'Browse full USD plan pricing & features without signing in →')}</a>
        </div>
        <Printer number={`+1 (${area?.code ?? '213'}) 555-01••`} place={area ? L(`${areaName(area) || area.code} · 云端工作号示例`, `${areaName(area) || area.code} · sample workspace`) : L('云端工作号示例', 'Sample workspace')} ready={!areas.loading || !!areas.data} />
      </section>

      <section className="ol-how" aria-label={L('3 步使用流程', 'How it works in 3 steps')}>
        <p className="ol-how-kicker">{L('[ 3 步开通美区云端工作号码 / 浏览器即开即用 ]', '[ 3 steps to your US cloud business number / works in any browser ]')}</p>
        <ol className="ol-how-grid">
          {HOW.map(([title, text], index) => <li key={title}>
            <span className="ol-how-no" aria-hidden="true">0{index + 1}</span>
            <div><h3>{title}</h3><p>{text}</p></div>
          </li>)}
        </ol>
      </section>

      <section className="ol-sec" id="why">
        <SecHead no="01" title={L('为什么选择 OwnLine 云端工作号码。', 'Why OwnLine cloud business numbers.')} />
        <div className="ol-sec-body">
          <div className="ol-why">{WHY.map(([title, text]) => <div key={title}><h3>{title}</h3><p>{text}</p></div>)}</div>
          <div className="ol-compare-wrap">
            <table className="ol-compare" aria-label={L('云端工作号码与普通临时通道对比', 'OwnLine cloud workspace vs shared channels')}>
              <thead>
                <tr>
                  <th scope="col">{L('对比项', 'Comparison')}</th>
                  <th scope="col" className="is-ownline">{L('OwnLine 云端工作号 SaaS', 'OwnLine Cloud SaaS')}</th>
                  <th scope="col">{L('普通公共临时通道', 'Shared Temporary Channels')}</th>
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
        <SecHead no="03" title={L('覆盖多个美国主要商业城市区号。', 'US business city area codes available.')} />
        <SignalMap areas={areaList} selected={area?.code} onPick={code => { setPicked(code); track('area_select', { area: code }); }} hero={mapSec} target={readoutTarget}
          action={area && <LinkButton href={buyHref} onClick={() => track('cta_click', { button: 'pick_number', position: 'map' })}>{L(`选择 ${area.code} 区号号码 →`, `Get a ${area.code} number →`)}</LinkButton>} />
      </section>}

      <section className="ol-sec" id="plans">
        <SecHead no="04" title={L('公开透明的美元（USD）订阅价格。', 'Transparent USD subscription pricing.')} note={L('未登录即可查看完整标价与权益，按期直付，无隐藏自动续费。', 'Full pricing and plan benefits visible without sign-in. Direct term billing with no hidden auto-renewal.')} />
        <div className="ol-sec-body">
          {tiers?.length ? <TierBills tiers={tiers} monthly={monthly} action={(tier, _, isBest) => <a className={`ol-btn ${isBest ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={buyHref} aria-disabled={tier.available === 0 || undefined} onClick={() => track('cta_click', { button: 'pick_number', position: 'pricing' })}>{tier.available === 0 ? L('已售完', 'Sold out') : L('立即订阅选号', 'Subscribe & pick')}</a>} /> : plans.length ? <div className="ol-bills" data-count={plans.length}>{plans.map((plan, index) => <div key={plan.days} className="ol-bill" style={{ '--i': index } as CSSProperties}>
            <p className="ol-bill-top"><span>OWNLINE</span><span>{L(`${plan.days} 天订阅`, `${plan.days}D PLAN`)}</span></p>
            <h3>{L(`${plan.days} 天`, `${plan.days} DAYS`)}</h3>
            {plan.days === longest && plans.length > 1 && <Seal chars={L('最划算', 'BEST VALUE')} size={52} className="ol-bill-stamp" />}
            <Line k={L('美区云端工作号 ×1', 'US cloud number ×1')} v={L('订阅期独享', 'Workspace exclusive')} />
            <Line k={L('订阅周期', 'Billing term')} v={L(`${plan.days} 天`, `${plan.days} days`)} />
            <Line k={L('消息收件箱与转发', 'Inbox & forwarding')} v={L('网页 + 邮件 / Webhook', 'Web + Email / Webhook')} />
            <Line k={L('选号锁定', 'Checkout hold')} v={L('10 分钟免费', '10 min · Free')} />
            <Line k={L('到期宽限期', 'Grace period')} v={L('7 天免费', '7 days · Free')} />
            <div className="ol-total"><span>{L('套餐价格', 'Plan total')}</span><b>{usd(plan.points)} USD</b></div>
            <a className={`ol-btn ${plan.days === longest ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={buyHref} onClick={() => track('cta_click', { button: 'pick_number', position: 'pricing' })}>{L(`订阅 ${plan.days} 天`, `Choose ${plan.days} days`)}</a>
          </div>)}</div> : <TierBills tiers={FALLBACK_TIERS} monthly={990} action={(_, __, isBest) => <a className={`ol-btn ${isBest ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={buyHref} onClick={() => track('cta_click', { button: 'pick_number', position: 'pricing' })}>{L('查看实时号码 →', 'Browse live numbers →')}</a>} />}
        </div>
      </section>

      <section className="ol-sec" id="help" data-split>
        <SecHead no="05" title={L('消息接收排查与支持指南。', 'Message delivery checklist & support.')} />
        <ol className="ol-sec-body ol-help">
          {[[L('确认订阅状态有效', 'Check active subscription'), L('在「我的号码」中确认订阅仍在有效期内，到期后会暂停接收新消息。', 'Confirm your plan is active under "My numbers"; reception pauses after expiry.')],
            [L('宽限期续订后等待同步', 'Allow sync after grace renewal'), L('在 7 天宽限期内完成续订后通常需要数小时恢复同步；建议到期前提前续订。', 'Renewing during the 7-day grace period takes a few hours to re-sync. Renew before expiry for continuity.')],
            [L('核对转发规则设置', 'Check forwarding filters'), L('如您启用了邮件或 Webhook 转发，请确认目标邮箱或回调地址可正常接收请求。', 'If email or webhook forwarding is enabled, verify that your destination endpoint is reachable.')],
            [L('联系人工邮件客服协助', 'Contact email support'), L('发送号码尾号、订单号及时间点至 support@getownline.com（每日 09:00–21:00 UTC+8），工作日 24 小时内响应排查。', 'Email support@getownline.com (daily 09:00–21:00 UTC+8, response within 24h on business days) with your order number and timestamp.')]].map(([title, text], index) =>
            <li key={title}><b aria-hidden="true">{'ABCD'[index]}</b><div><h3>{title}</h3><p>{text}</p></div></li>)}
        </ol>
      </section>

      <section className="ol-sec" id="faq" data-split>
        <SecHead no="06" title={L('常见问题', 'Questions people ask')} />
        <div className="ol-sec-body ol-faq">{FAQ.map(([q, a], index) => <details key={q} open={index === 0}><summary><span className="ol-faq-no">{String(index + 1).padStart(2, '0')}</span><span>{q}</span></summary><p>{a}</p></details>)}</div>
      </section>

      <section className="ol-close">
        <h2>{L(<>为您的跨境业务，<br />开通美区云端工作号码。</>, <>Launch a dedicated US<br />cloud workspace number.</>)}</h2>
        <div className="ol-close-go">
          <LinkButton href={buyHref} size="lg" onClick={() => track('cta_click', { button: 'pick_number', position: 'closing' })}>{L('查看套餐与号码 →', 'View plans & numbers →')}</LinkButton>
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

