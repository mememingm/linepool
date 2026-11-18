import { useMemo, useState, type CSSProperties } from 'react';
import { api } from '../api';
import { LinkButton, go, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { Printer } from './Printer';
import { Seal } from '../ink';
import { L } from '../i18n';
import { EGGS } from './eggs';
import './home.css';
import { usd } from '../money';

const FAQ: [string, string][] = [
  [L('能发短信吗？', 'Can I send SMS?'), L('不能。专属号只接收短信。', 'No. OwnLine numbers only receive SMS.')],
  [L('能看到以前的短信吗？', 'Can I see older messages?'), L('只能看到你租用期间收到的短信，之前和之后的都看不到。', 'You only see messages received during your rental — nothing from before or after.')],
  [L('到期了怎么办？', 'What happens when it expires?'), L('到期后有 29 天保留期，期间可以续费同一个号码；过了保留期号码会被回收。', 'You get a 29-day grace period to renew the same number; after that the number is reclaimed.')],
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
  const [tail, setTail] = useState('');
  const egg = EGGS[tail] ? { key: tail, big: tail, line: EGGS[tail]! } : null;
  const fromPoints = s?.minPoints ?? plans[0]?.points;

  return <PublicLayout active="home">
    <main className="ol-home">
      <section className="ol-home-hero">
        <div className="ol-home-copy">
          <p className="ol-bracket">{L('[ 美国专属手机号 / 只收不发 / 整号独享 ]', '[ Private US number / receive-only / yours alone ]')}</p>
          <h1>{L(<>一个美国号码，<br />专门收你的<span className="ol-swipe">验证码</span>。</>, <>A US number that<br />only receives your <span className="ol-swipe">codes</span>.</>)}</h1>
          <div className="ol-leader"><span>{L('每 30 天', 'Every 30 days')}</span><i /><b>{fromPoints === undefined ? '—' : usd(fromPoints)}</b><span>{L('起', 'from')}</span></div>
          <div className="ol-leader is-small"><span>{L('今天在售', 'On sale today')}</span><i /><span>{summary.loading && !s ? L('正在读取…', 'Loading…') : L(`${available} 个号码 · ${areaList.length} 个区号`, `${available} numbers · ${areaList.length} area codes`)}</span></div>
          <div className="ol-leader is-small"><span>{L('注册时间', 'Sign-up')}</span><i /><span>{L('付款时再注册，先随便看', 'Only when you pay — browse freely')}</span></div>

          {areaList.length > 0 && <>
            <div className="ol-codes-label">{L('选区号', 'Pick an area code')} <span>{L('点一下，右边的打印机就换成那里的号码', 'The printer switches to that city')}</span></div>
            <div className="ol-codes" role="group" aria-label={L('区号', 'Area codes')}>
              {areaList.slice(0, 10).map(item => <button key={item.code} type="button" className="ol-code-cell" aria-pressed={item.code === area?.code} onClick={() => setPicked(item.code)}>
                <b>{item.code}</b><span>{item.city}</span></button>)}
            </div>
          </>}
          <div className="ol-row" style={{ marginTop: 22, gap: 18 }}>
            {area ? <LinkButton href={`/buy/us/${area.code}`} size="lg">{L(`查看 ${area.code} ${area.city}的 ${area.available} 个号码 →`, `See ${area.available} numbers in ${area.code} ${area.city} →`)}</LinkButton>
              : <LinkButton href="/buy" size="lg">{L('开始选号 →', 'Pick a number →')}</LinkButton>}
            {areaList.length > 10 && <a className="ol-btn ol-btn-quiet ol-btn-sm" href="/buy/us">{L(`全部 ${areaList.length} 个区号`, `All ${areaList.length} area codes`)}</a>}
          </div>
        </div>
        <Printer number={`+1 (${area?.code ?? '213'}) 555-01••`} place={area ? L(`${area.city} · 示例号码`, `${area.city} · sample number`) : L('示例号码', 'Sample number')} egg={egg} ready={!areas.loading || !!areas.data} />
      </section>

      <section className="ol-sec" id="plans" data-split={plans.length <= 2 || undefined}>
        <SecHead no="01" kicker={L('价格明细', 'Pricing')} title={L('先看清楚，你付的钱买到了什么。', 'See exactly what your money buys.')} text={L('每一项都写在小票上。包含的、不包含的，都在这里，没有隐藏费用。', 'Every item is on the receipt — what is included and what is not. No hidden fees.')}
          note={L('号码自带短信额度，用完后可以加购短信包。目前仅支持美国号码。', 'Each number comes with an SMS quota; top up with an SMS pack when it runs out. US numbers only for now.')} />
        <div className="ol-sec-body">
          {plans.length ? <div className="ol-bills" data-count={plans.length}>{plans.map((plan, index) => <div key={plan.days} className="ol-bill" style={{ '--i': index } as CSSProperties}>
            {plan.days === longest && plans.length > 1 && <Seal chars={L('最划算', 'BEST VALUE')} size={44} className="ol-bill-stamp" />}
            <p className="ol-bill-top"><span>OWNLINE</span><span>{L('收据', 'RECEIPT')} #{String(plan.days).padStart(3, '0')}</span></p>
            <h3>{plan.days} DAYS</h3>
            <p className="ol-bill-sub">{plan.days <= 30 ? L('适合先试试 · 收一阵子验证码', 'Try it out · codes for a while') : plan.days <= 90 ? L('适合一个季度的项目', 'For a quarter-long project') : L('适合长期绑定重要账号', 'For accounts you keep for good')}</p>
            <Line k={L('美国手机号 ×1', 'US number ×1')} v={L('整号独享', 'Yours alone')} />
            <Line k={L('租期', 'Term')} v={L(`${plan.days} 天`, `${plan.days} days`)} />
            <Line k={L('短信额度', 'SMS quota')} v={L('已含', 'Included')} />
            <Line k={L('锁号 10 分钟', '10-minute hold')} v={L('免费', 'Free')} />
            <Line k={L('到期保留期', 'Grace period')} v={L('免费', 'Free')} />
            <Line k={L('续费同一个号码', 'Renew the same number')} v={L('可以', 'Yes')} />
            <Line k={L('发短信 / 打电话', 'Send SMS / calls')} v={L('不提供', 'Not offered')} no />
            <div className="ol-total"><span>{L('合计', 'Total')}</span><b>{usd(plan.points)}</b></div>
            <p className="ol-bill-per">{L(`约 ${usd(Math.round(plan.points / plan.days))} / 天`, `≈ ${usd(Math.round(plan.points / plan.days))} / day`)}</p>
            <a className={`ol-btn ${plan.days === longest ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={area ? `/buy/us/${area.code}` : '/buy'}>{L(`选 ${plan.days} 天`, `Choose ${plan.days} days`)}</a>
          </div>)}</div> : <p className="ol-muted">{summary.loading ? L('正在读取…', 'Loading…') : L('暂未开售', 'Not on sale yet')}</p>}
        </div>
      </section>

      <section className="ol-sec" id="tail" data-split>
        <SecHead no="02" kicker={L('挑尾号', 'Pick the digits')} title={L('想要什么尾号，直接打出来。', 'Type the digits you want.')} text={L('生日、门牌、幸运数字。选好区号后在号码列表里按数字筛选。有些数字，打印机会多说一句。', 'Birthdays, house numbers, lucky digits — filter the number list by them. Some digits make the printer say something extra.')} />
        <div className="ol-sec-body">
        <form className="ol-big-search" onSubmit={event => { event.preventDefault(); if (area) go(`/buy/us/${area.code}${tail ? `?tail=${tail}` : ''}`); }}>
          <input inputMode="numeric" maxLength={7} autoComplete="off" value={tail} onChange={event => setTail(event.target.value.replace(/\D/g, ''))} placeholder={L('比如 520', 'e.g. 520')} aria-label={L('想要的数字', 'Digits you want')} />
          <button type="submit" disabled={!area}>{L('去找', 'Find')}<small>{area ? L(`在 ${area.code} ${area.city}`, `in ${area.code} ${area.city}`) : L('暂无在售', 'none on sale')}</small></button>
        </form>
        <p className="ol-search-note" aria-live="polite">{egg ? <><b className="ol-hl">{egg.line}</b> · {L('打印机已经替你记下来了。', 'The printer noted it for you.')}</> : tail ? L(`会在 ${area?.code ?? ''} 的号码里找包含 ${tail} 的。换区号请回到顶部。`, `We'll look for numbers containing ${tail} in ${area?.code ?? ''}. Change the area code at the top.`) : L('匹配的数字会在号码列表里被涂上荧光笔。', 'Matching digits get highlighted in the number list.')}</p>
        {egg && <div className="ol-egg-slip" key={egg.key} aria-hidden="true"><b>{egg.big}</b><span>{egg.line}</span></div>}
        </div>
      </section>

      <section className="ol-sec" id="help" data-split>
        <SecHead no="03" kicker={L('收不到怎么办', 'Codes not arriving')} title={L('如果验证码没到，按这个顺序查。', 'If a code doesn\'t arrive, check in this order.')} text={L('买之前就告诉你，比出了问题再找客服好。', 'Better to know before you buy than to hunt for support later.')} />
        <ol className="ol-sec-body ol-help">
          {[[L('号码还在租期内吗？', 'Is the number still in its term?'), L('在“我的号码”里看到期时间。到期后号码会暂停收短信。', 'Check the expiry in "My numbers". Receiving pauses once it expires.')],
            [L('刚续费的话，等几个小时。', 'Just renewed? Give it a few hours.'), L('保留期内续费成功后，需要几个小时才能恢复收码；暂停期间发来的短信收不到。想不中断，就在到期前续费。', 'After renewing in the grace period it takes a few hours to resume; messages sent during the pause are lost. Renew before expiry to avoid a gap.')],
            [L('运营商偶尔会晚一点。', 'The carrier is occasionally late.'), L('号码由运营商按月续期，极少数情况下续期会延迟，可能有几个小时收不到短信。', 'The carrier renews numbers monthly; in rare cases this is delayed and SMS may not arrive for a few hours.')],
            [L('还是不行，找我们。', 'Still nothing? Tell us.'), L('把号码和大概时间发给客服，我们帮你查这条线路。', 'Send support the number and roughly when — we\'ll check the line.')]].map(([title, text], index) =>
            <li key={title}><b aria-hidden="true">{'ABCD'[index]}</b><div><h3>{title}</h3><p>{text}</p></div></li>)}
        </ol>
      </section>

      <section className="ol-sec" id="faq" data-split>
        <SecHead no="04" kicker="FAQ" title={L('常见问题', 'Questions people ask')} text={L('没找到答案？下单前也可以先问客服。', 'Not here? You can ask support before you buy.')} />
        <div className="ol-sec-body ol-faq">{FAQ.map(([q, a], index) => <details key={q} open={index === 0}><summary><span className="ol-faq-no">{String(index + 1).padStart(2, '0')}</span><span>{q}</span></summary><p>{a}</p></details>)}</div>
      </section>

      <section className="ol-thanks">
        <div><h2>Thank you.</h2><p>{L('OWNLINE · 美国专属号码，只收不发 · 谢谢惠顾，欢迎再来', 'OWNLINE · private US numbers, receive-only · thank you, come again')}</p></div>
        <LinkButton href="/buy" size="lg">{L('开始选号 →', 'Pick a number →')}</LinkButton>
      </section>
    </main>
  </PublicLayout>;
}

function SecHead({ no, kicker, title, text, note }: { no: string; kicker: string; title: string; text?: string; note?: string }) {
  return <div className="ol-sec-head">
    <p className="ol-sec-kicker"><span>§ {no} / 04</span><span>{kicker}</span></p>
    <span className="ol-sec-no" aria-hidden="true">{no}</span>
    <div className="ol-sec-title"><h2>{title}</h2>{text && <p>{text}</p>}{note && <p className="ol-sec-note">{note}</p>}</div>
  </div>;
}

function Line({ k, v, no = false }: { k: string; v: string; no?: boolean }) {
  return <div className={`ol-li${no ? ' is-no' : ''}`}><span>{k}</span><i /><b>{v}</b></div>;
}
