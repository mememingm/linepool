import { usd } from '../../lib/format';
import { L } from '../../lib/i18n';
import { Accordion } from '../../design/feedback';
import { IconChat, IconCode, IconForward, IconShield, IconClock, IconPhone } from '../../design/icons';
import { Arrow, Label, LinkButton } from '../../design/primitives';
import { perMonth, savingPercent } from '../buy/plans';

export function HomeSections({ plans }: { plans: { days: number; points: number }[] }) {
  const quoted = plans.map(plan => ({ ...plan, quoteVersion: 1 }));
  const sorted = quoted.slice().sort((a, b) => a.days - b.days);
  return (
    <>
      <section className="dx-section" aria-labelledby="how">
        <div className="dx-section__head">
          <Label>{L('怎么用', 'How it works')}</Label>
          <h2 id="how" className="dx-h1" style={{ fontSize: 'clamp(28px, 3vw, 44px)' }}>{L('三步，号码就是你的', 'Three steps to your own number')}</h2>
        </div>
        <ol className="dx-steps-row">
          {[
            [L('挑号码', 'Pick'), L('按区号挑一个美国号码。选中后为你锁定 10 分钟，别人看不到。', 'Choose a US number by area code. It is held for you for 10 minutes.')],
            [L('付款', 'Pay'), L('按租期付款，号码马上归你。租得越久越便宜。', 'Pay points for a term and it is yours at once. Longer terms cost less per month.')],
            [L('收和发', 'Use'), L('在任何 App 填这个号码。验证码、短信都在工作台里，也能推到 Telegram。', 'Use it anywhere. Codes and texts land in your workspace and can be pushed to Telegram.')],
          ].map(([title, text], index) => (
            <li key={title}>
              <span className="dx-steps-row__n">{String(index + 1).padStart(2, '0')}</span>
              <strong>{title}</strong>
              <span className="dx-muted">{text}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="dx-section" aria-labelledby="what">
        <div className="dx-section__head">
          <Label>{L('你得到什么', 'What you get')}</Label>
          <h2 id="what" className="dx-h1" style={{ fontSize: 'clamp(28px, 3vw, 44px)' }}>{L('一个真正能用的美国号码', 'A US number that actually works')}</h2>
        </div>
        <div className="dx-feature-grid">
          {[
            [<IconCode key="i" size={26} />, L('收验证码', 'Receive codes'), false, L('自动识别短信里的验证码，一键复制。', 'Codes are picked out automatically; copy in one tap.')],
            [<IconChat key="i" size={26} />, L('收发短信', 'Two-way texts'), true, L('按联系人排成对话，像手机一样来回聊（发送即将开放）。', 'Threads by contact, back and forth like a phone (sending soon).')],
            [<IconForward key="i" size={26} />, L('转发', 'Forwarding'), false, L('验证码推到 Telegram、邮箱、飞书或你自己的 Webhook，免费。', 'Codes pushed to Telegram, email, Feishu or your webhook, free.')],
            [<IconPhone key="i" size={26} />, L('整号独享', 'Yours alone'), false, L('租期内号码只属于你，不和别人共用。', 'During your term nobody else uses it.')],
            [<IconShield key="i" size={26} />, L('保号', 'Keep it'), false, L('暂时不用也能把号码留住，账号找回不用愁。', 'Keep the number even when idle, so account recovery still works.')],
            [<IconClock key="i" size={26} />, L('长租更省', 'Save long-term'), false, L('90 天、180 天、一年，按月折算更便宜。', '90 days, 180 days or a year, cheaper per month.')],
          ].map(([icon, title, soon, text]) => (
            <div key={String(title)} className="dx-feature">
              {icon}
              <strong>{title}{soon ? <span className="dx-side__soon" style={{ marginLeft: 8, verticalAlign: 'middle' }}>{L('即将开放', 'Soon')}</span> : null}</strong>
              <span className="dx-muted">{text}</span>
            </div>
          ))}
        </div>
      </section>

      {sorted.length ? (
        <section className="dx-section" aria-labelledby="plans">
          <div className="dx-section__head">
            <Label>{L('租期与价格', 'Terms and prices')}</Label>
            <h2 id="plans" className="dx-h1" style={{ fontSize: 'clamp(28px, 3vw, 44px)' }}>{L('美元计价，按天计费', 'Priced in US dollars, by the day')}</h2>
          </div>
          <div className="dx-plan-cards">
            {sorted.map(plan => {
              const saving = savingPercent(plan, sorted);
              return (
                <div key={plan.days} className={saving ? 'dx-plan-card dx-plan-card--save' : 'dx-plan-card'}>
                  <span className="dx-label">{L(`${plan.days} 天`, `${plan.days} days`)}</span>
                  <span className="dx-plan-card__price">{usd(plan.points)}</span>
                  <span className="dx-muted">{plan.days > 30 ? L(`折合每 30 天 ${usd(perMonth(plan))}`, `${usd(perMonth(plan))} per 30 days`) : L('含号码自带的短信额度', 'Includes the number’s message allowance')}</span>
                  {saving ? <span className="dx-plan__save" style={{ alignSelf: 'flex-start', marginLeft: 0 }}>{L(`省 ${saving}%`, `Save ${saving}%`)}</span> : null}
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <section className="dx-section" aria-labelledby="faq">
        <div className="dx-section__head">
          <Label>FAQ</Label>
          <h2 id="faq" className="dx-h1" style={{ fontSize: 'clamp(28px, 3vw, 44px)' }}>{L('常见问题', 'Questions')}</h2>
        </div>
        <Accordion items={[
          { q: L('号码会被别人用吗？', 'Will someone else use my number?'), a: L('租期内号码只属于你，不会再卖给别人。到期后先替你保留一段时间，过了保留期才会回收。你只能看到自己租用期间收到的短信。', 'During your term it is yours alone. After it ends it is kept for you for a while before release. You only ever see texts from your own term.') },
          { q: L('能用来注册哪些网站？', 'Which sites can I sign up with?'), a: L('这是运营商的实体号码，大多数需要美国手机号验证的网站和 App 都能收到验证码。个别平台有自己的规则，以平台为准。', 'These are carrier numbers, so most sites that verify US mobiles work. Some platforms have their own rules.') },
          { q: L('能发短信吗？', 'Can I send texts?'), a: L('可以一对一收发短信，按联系人显示成对话。发送功能即将开放，彩信随后跟上。不支持群发营销短信。', 'Yes, one-to-one texting in threads. Sending opens soon, with MMS after. Bulk marketing texts are not allowed.') },
          { q: L('号码会断线吗？', 'Can the number go offline?'), a: L('号码由运营商按月续期，极少数情况下续期会延迟几个小时。到期后会暂停收码，想不中断请在到期前续租。', 'Carriers renew monthly; rarely this is delayed by a few hours. Receiving pauses at the end date, so renew early to avoid gaps.') },
          { q: L('怎么付款？', 'How do I pay?'), a: L('在"余额"页按美元充值，到账后立即可用。失败的订单会自动退回余额。', 'Top up in US dollars on the Balance page; funds are usable immediately. Failed orders are refunded automatically.') },
        ]} />
      </section>

      <section className="dx-cta-band">
        <h2 className="dx-h1" style={{ fontSize: 'clamp(28px, 3.4vw, 52px)', color: 'inherit' }}>{L('现在挑一个号码', 'Pick your number now')}</h2>
        <LinkButton to="/buy" size="lg" variant="ink">{L('去选号', 'Browse numbers')} <Arrow /></LinkButton>
      </section>
    </>
  );
}
