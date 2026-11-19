import { useCallback, useMemo, useState, type CSSProperties } from 'react';
import { api } from '../api';
import { LinkButton, go, useLoad, useTitle } from '../ui';
import { PublicLayout } from './PublicLayout';
import { Printer } from './Printer';
import { SignalMap } from './SignalMap';
import { areaCity } from './areaGeo';
import { Seal } from '../ink';
import { L } from '../i18n';
import { EGGS } from './eggs';
import './home.css';
import { usd } from '../money';
import openaiLogo from './logos/openai.svg';
import whatsappLogo from './logos/whatsapp.svg';
import telegramLogo from './logos/telegram.svg';
import googleLogo from './logos/google.svg';
import discordLogo from './logos/discord.svg';
import instagramLogo from './logos/instagram.svg';
import xLogo from './logos/x.svg';
import tiktokLogo from './logos/tiktok.svg';
import microsoftLogo from './logos/microsoft.svg';
import appleLogo from './logos/apple.svg';

const FAQ: [string, string][] = [
  [L('能发短信吗？', 'Can I send SMS?'), L('不能。专属号只接收短信。', 'No. OwnLine numbers only receive SMS.')],
  [L('能看到以前的短信吗？', 'Can I see older messages?'), L('只能看到你租用期间收到的短信，之前和之后的都看不到。', 'You only see messages received during your rental — nothing from before or after.')],
  [L('到期了怎么办？', 'What happens when it expires?'), L('到期后有 7 天保留期，期间可以续费同一个号码；过了保留期号码会被回收。', 'You get a 7-day grace period to renew the same number; after that the number is reclaimed.')],
  [L('保留期内续费要注意什么？', 'Anything to know about renewing during the grace period?'), L('号码到期后会暂停收码。保留期内续费成功后，需要等待几个小时才能恢复；暂停期间发来的短信收不到。想不中断，请在到期前续费。', 'Receiving pauses once the number expires. After you renew in the grace period it takes a few hours to resume, and messages sent during the pause are lost. Renew before it expires to avoid any gap.')],
  [L('号码会断线吗？', 'Can the number go offline?'), L('号码由运营商按月续期，极少数情况下续期会延迟，可能有几个小时收不到短信。', 'The carrier renews numbers monthly. In rare cases the renewal is delayed and SMS may not arrive for a few hours.')],
  [L('怎么付款？', 'How do I pay?'), L('先充值美元余额（USDT 按 1:1 计算），下单时直接从余额扣除；余额长期有效。', 'Top up a US dollar balance (USDT counts 1:1); orders are paid from it. Your balance never expires.')],
];

/** Concrete things people receive codes for. `mono` logos are single-colour dark marks, inverted in dark mode. */
const USES = [
  { name: 'OpenAI', logo: openaiLogo, mono: true, what: L('ChatGPT 注册验证', 'ChatGPT sign-up') },
  { name: 'WhatsApp', logo: whatsappLogo, what: L('激活与登录', 'Activation & login') },
  { name: 'Telegram', logo: telegramLogo, what: L('注册与登录', 'Sign-up & login') },
  { name: 'Google', logo: googleLogo, what: L('账号验证', 'Account verification') },
  { name: 'Discord', logo: discordLogo, what: L('绑定手机', 'Phone verification') },
  { name: 'Instagram', logo: instagramLogo, mono: true, what: L('注册与找回', 'Sign-up & recovery') },
  { name: 'X', logo: xLogo, mono: true, what: L('Twitter 验证', 'Twitter verification') },
  { name: 'TikTok', logo: tiktokLogo, mono: true, what: L('注册验证', 'Sign-up') },
  { name: 'Microsoft', logo: microsoftLogo, what: L('两步验证', '2-step verification') },
  { name: 'Apple', logo: appleLogo, mono: true, what: L('Apple ID 验证', 'Apple ID verification') },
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
  const [mapSec, setMapSec] = useState<HTMLElement | null>(null);
  const readoutTarget = useCallback(() => mapSec?.querySelector<HTMLElement>('.ol-map-code') ?? null, [mapSec]);
  const areaName = (item: { code: string; city: string }) => areaCity(item.code, item.city);
  const egg = EGGS[tail] ? { key: tail, big: tail, line: EGGS[tail]! } : null;
  const fromPoints = s?.minPoints ?? plans[0]?.points;
  // PC-aligned shop: the first period is the number's remaining days, priced by tier; plans are then renewal prices.
  const tiers = s?.tiers ?? null;
  const monthly = plans.find(plan => plan.days === 30)?.points ?? null;
  const buyHref = area ? `/buy/us/${area.code}` : '/buy';

  return <PublicLayout active="home">
    <main className="ol-home">
      <section className="ol-home-hero">
        <div className="ol-home-copy">
          <p className="ol-bracket">{L('[ 美国专属手机号 / 只收不发 / 整号独享 ]', '[ Private US number / receive-only / yours alone ]')}</p>
          <h1>{L(<>一个美国号码，<br />专门收你的<span className="ol-swipe">验证码</span>。</>, <>A US number that<br />only receives your <span className="ol-swipe">codes</span>.</>)}</h1>
          <div className="ol-leader"><span>{tiers ? L('首期', 'First period') : L('每 30 天', 'Every 30 days')}</span><i /><b>{fromPoints === undefined ? '—' : usd(fromPoints)}</b><span>{L('起', 'from')}</span></div>
          <div className="ol-leader is-small"><span>{L('今天在售', 'On sale today')}</span><i /><span>{summary.loading && !s ? L('正在读取…', 'Loading…') : L(`${available} 个号码`, `${available} numbers`)}</span></div>

          <div className="ol-codes-label">{L('常用来收这些验证码', 'Commonly used for codes from')}<span>{L('注册、登录、找回账号、两步验证', 'Sign-up, login, account recovery, 2-step verification')}</span></div>
          <div className="ol-codes ol-uses" role="list">
            {USES.map(use => <a key={use.name} role="listitem" className="ol-code-cell" href="/buy"><img src={use.logo} alt="" width={28} height={28} loading="lazy" data-mono={use.mono || undefined} /><b>{use.name}</b><span>{use.what}</span></a>)}
          </div>
          <p className="ol-uses-note">{L('真实美国手机号，号码在租期内只归你一个人。各平台是否接受以其规则为准。', 'Real US mobile numbers, yours alone for the whole term. Whether a platform accepts a number is up to that platform.')}</p>
          <div className="ol-row" style={{ marginTop: 22, gap: 18 }}>
            <LinkButton href="/buy" size="lg">{L('挑一个号码 →', 'Pick a number →')}</LinkButton>
            {areaList.length > 0 && <a className="ol-btn ol-btn-quiet ol-btn-sm" href="#tail">{L('想要指定城市？按地图挑', 'Want a specific city? Use the map')}</a>}
          </div>
        </div>
        <Printer number={`+1 (${area?.code ?? '213'}) 555-01••`} place={area ? L(`${areaName(area) || area.code} · 示例号码`, `${areaName(area) || area.code} · sample number`) : L('示例号码', 'Sample number')} egg={egg} ready={!areas.loading || !!areas.data} />
      </section>

      {areaList.length > 0 && <section className="ol-sec ol-sec-map" id="tail" ref={setMapSec}>
        <SecHead no="01" title={L('今天，这些城市有号。', 'Cities with numbers today.')} />
        <SignalMap areas={areaList} selected={area?.code} onPick={setPicked} hero={mapSec} target={readoutTarget}
          action={area && <LinkButton href={tail ? `${buyHref}?tail=${tail}` : buyHref}>{L(`查看这 ${area.available} 个号码 →`, `See these ${area.available} numbers →`)}</LinkButton>}
          extra={<form className="ol-tail-search" onSubmit={event => { event.preventDefault(); if (area) go(`${buyHref}${tail ? `?tail=${tail}` : ''}`); }}>
            <label htmlFor="ol-tail">{L('想要的尾号', 'Digits you want')}</label>
            <div><input id="ol-tail" inputMode="numeric" maxLength={7} autoComplete="off" value={tail} onChange={event => setTail(event.target.value.replace(/\D/g, ''))} placeholder={L('比如 520', 'e.g. 520')} />
              <button type="submit" disabled={!area}>{L('去找', 'Find')}</button></div>
            {egg && <p className="ol-tail-hit" key={egg.key}><b className="ol-hl">{egg.big}</b> {egg.line}</p>}
          </form>} />
      </section>}

      <section className="ol-sec" id="plans">
        <SecHead no="02" title={L('你付的钱，买到了什么。', 'What your money buys.')} note={L('号码自带短信额度，用完可加购短信包。目前仅支持美国号码。', 'Each number includes an SMS quota; add an SMS pack when it runs out. US numbers only for now.')} />
        <div className="ol-sec-body">
          {tiers?.length ? <TierBills tiers={tiers} monthly={monthly} href={buyHref} /> : plans.length ? <div className="ol-bills" data-count={plans.length}>{plans.map((plan, index) => <div key={plan.days} className="ol-bill" style={{ '--i': index } as CSSProperties}>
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
            <a className={`ol-btn ${plan.days === longest ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={buyHref}>{L(`选 ${plan.days} 天`, `Choose ${plan.days} days`)}</a>
          </div>)}</div> : <p className="ol-muted">{summary.loading ? L('正在读取…', 'Loading…') : L('暂未开售', 'Not on sale yet')}</p>}
        </div>
      </section>

      <section className="ol-sec" id="help" data-split>
        <SecHead no="03" title={L('验证码没到？按这个顺序查。', 'Code not arriving? Check in this order.')} />
        <ol className="ol-sec-body ol-help">
          {[[L('号码还在租期内吗？', 'Is the number still in its term?'), L('在“我的号码”里看到期时间，到期后会暂停收短信。', 'Check the expiry in "My numbers"; receiving pauses once it expires.')],
            [L('刚续费的话，等几个小时。', 'Just renewed? Give it a few hours.'), L('保留期内续费后要几个小时才恢复，暂停期间的短信收不到。到期前续费就不会中断。', 'Renewing in the grace period takes a few hours to resume, and messages during the pause are lost. Renew before expiry to avoid a gap.')],
            [L('运营商偶尔会晚一点。', 'The carrier is occasionally late.'), L('号码按月续期，极少数情况会延迟几个小时。', 'Numbers renew monthly; rarely this is delayed by a few hours.')],
            [L('还是不行，找我们。', 'Still nothing? Tell us.'), L('把号码和大概时间发给客服，我们帮你查。', 'Send support the number and roughly when and we will check.')]].map(([title, text], index) =>
            <li key={title}><b aria-hidden="true">{'ABCD'[index]}</b><div><h3>{title}</h3><p>{text}</p></div></li>)}
        </ol>
      </section>

      <section className="ol-sec" id="faq" data-split>
        <SecHead no="04" title={L('常见问题', 'Questions people ask')} />
        <div className="ol-sec-body ol-faq">{FAQ.map(([q, a], index) => <details key={q} open={index === 0}><summary><span className="ol-faq-no">{String(index + 1).padStart(2, '0')}</span><span>{q}</span></summary><p>{a}</p></details>)}</div>
      </section>

      <section className="ol-close">
        <h2>{L(<>挑一个号码，<br />今天就开始收码。</>, <>Pick a number.<br />Start receiving today.</>)}</h2>
        <div className="ol-close-go">
          {fromPoints !== undefined && <p><span>{tiers ? L('首期', 'First period') : L('每 30 天', 'Every 30 days')}</span><b>{usd(fromPoints)}</b><span>{L('起', 'from')}</span></p>}
          <LinkButton href={buyHref} size="lg">{L('开始选号 →', 'Pick a number →')}</LinkButton>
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

function Line({ k, v, no = false }: { k: string; v: string; no?: boolean }) {
  return <div className={`ol-li${no ? ' is-no' : ''}`}><span>{k}</span><i /><b>{v}</b></div>;
}

/** Receipts for a PC-aligned shop: one per first-period tier, with the monthly renewal price spelled out. */
function TierBills({ tiers, monthly, href }: { tiers: { minDays: number; maxDays: number; points: number }[]; monthly: number | null; href: string }) {
  return <div className="ol-bills" data-count={tiers.length}>{tiers.map((tier, index) => <div key={tier.maxDays} className="ol-bill" style={{ '--i': index } as CSSProperties}>
    {index === 0 && tiers.length > 1 && <Seal chars={L('最便宜', 'CHEAPEST')} size={44} className="ol-bill-stamp" />}
    <p className="ol-bill-top"><span>OWNLINE</span><span>{L('收据', 'RECEIPT')} #{String(tier.maxDays).padStart(3, '0')}</span></p>
    <h3>{tier.minDays}–{tier.maxDays} DAYS</h3>
    <Line k={L('美国手机号 ×1', 'US number ×1')} v={L('整号独享', 'Yours alone')} />
    <Line k={L('首期', 'First period')} v={L(`${tier.minDays}–${tier.maxDays} 天`, `${tier.minDays}–${tier.maxDays} days`)} />
    <Line k={L('续费', 'Renewal')} v={monthly ? L(`每 30 天 ${usd(monthly)}`, `${usd(monthly)} / 30 days`) : L('可以', 'Yes')} />
    <Line k={L('短信额度', 'SMS quota')} v={L('已含', 'Included')} />
    <Line k={L('锁号 10 分钟', '10-minute hold')} v={L('免费', 'Free')} />
    <Line k={L('发短信 / 打电话', 'Send SMS / calls')} v={L('不提供', 'Not offered')} no />
    <div className="ol-total"><span>{L('首期合计', 'First period')}</span><b>{usd(tier.points)}</b></div>
    <a className={`ol-btn ${index === 0 ? 'ol-btn-primary' : 'ol-btn-ghost'} ol-btn-md`} href={href}>{L('去选号码', 'Pick a number')}</a>
  </div>)}</div>;
}
