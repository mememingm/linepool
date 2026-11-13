import { useRef, type CSSProperties } from 'react';
import { api } from '../api';
import { Brush, Enso, Mountains, NUMERALS, Seal } from '../ink';
import { LinkButton, useLoad, useTitle } from '../ui';
import { BrushCursor, CountUp, InkCanvas, ParticleText, Reveal, SplitText, usePointerVars, useReveal, useStickyProgress } from '../fx/effects';
import '../fx/fx.css';
import { PublicLayout } from './PublicLayout';
import { L } from '../i18n';

const FAQ: [string, string][] = [
  [L('能发短信吗？', 'Can I send SMS?'), L('不能。专属号只接收短信。', 'No. OwnLine numbers only receive SMS.')],
  [L('能看到以前的短信吗？', 'Can I see older messages?'), L('只能看到你租用期间收到的短信，之前和之后的都看不到。', 'You only see messages received during your rental — nothing from before or after.')],
  [L('到期了怎么办？', 'What happens when it expires?'), L('到期后有 29 天保留期，期间可以续费同一个号码；过了保留期号码会被回收。', 'You get a 29-day grace period to renew the same number; after that the number is reclaimed.')],
  [L('保留期内续费要注意什么？', 'Anything to know about renewing during the grace period?'), L('号码到期后会暂停收码。保留期内续费成功后，需要等待几个小时才能恢复；暂停期间发来的短信收不到。想不中断，请在到期前续费。', 'Receiving pauses once the number expires. After you renew in the grace period it takes a few hours to resume, and messages sent during the pause are lost. Renew before it expires to avoid any gap.')],
  [L('号码会断线吗？', 'Can the number go offline?'), L('号码由运营商按月续期，极少数情况下续期会延迟，可能有几个小时收不到短信。', 'The carrier renews numbers monthly. In rare cases the renewal is delayed and SMS may not arrive for a few hours.')],
  [L('积分怎么来？', 'How do I get points?'), L('内测期间积分由官方发放。', 'During the beta, points are issued officially.')],
];
const v = (vars: Record<string, string | number>) => vars as CSSProperties;

export default function Home() {
  useTitle('');
  const summary = useLoad(signal => api.summary(signal));
  const areas = useLoad(signal => api.areas(signal));
  const s = summary.data;
  const available = s?.countries.reduce((sum, country) => sum + country.available, 0) ?? 0;
  const areaList = (areas.data?.areas ?? []).filter(area => area.available > 0);
  const plans = s?.plans ?? [];
  const longest = plans.reduce((best, plan) => Math.max(best, plan.days), 0);
  const hero = usePointerVars<HTMLDivElement>();
  useReveal([plans.length, areaList.length]);
  return <PublicLayout active="home">
    <BrushCursor />
    <div className="ol-home-sky ol-fx-sky" ref={hero} aria-hidden="true">
      <div className="ol-sun" />
      <InkCanvas />
      <svg className="ol-birds" viewBox="0 0 110 40"><path d="M4 16 q8 -8 16 0 q8 -8 16 0" /><path d="M48 8 q6 -6 12 0 q6 -6 12 0" /><path d="M80 26 q5 -5 10 0 q5 -5 10 0" /></svg>
      <div className="ol-parallax ol-parallax-far"><Mountains /></div>
    </div>
    <main className="ol-main ol-fx-main">
      <section className="ol-hero ol-fx-hero">
        <span className="ol-hero-vertical" aria-hidden="true">一号一主 · 只收不发</span>
        <div>
          <span className="ol-hero-eyebrow">{L('美国专属号码 · OwnLine', 'Private US numbers · OwnLine')}</span>
          <h1 className="ol-fx-title">
            <SplitText text={L('一个号码，', 'One number,')} className="ol-split-hero" />
            <br />
            <em><SplitText text={L('只属于你', 'only yours')} className="ol-split-hero" delay={520} /><Brush /></em>
          </h1>
          <p className="ol-lead">{L('挑一个美国专属号码，租期内这个号码收到的所有短信都只发给你。不分用途，不和别人共用，只收不发。', 'Pick a private US number. Every SMS it receives during your rental goes to you alone — for any use, never shared, receive-only.')}</p>
          <div className="ol-row ol-cta">
            <LinkButton href="/buy" size="lg">{L('开始选号', 'Pick a number')}</LinkButton>
            <span className="ol-muted">{summary.loading && !s ? L('正在读取在售号码…', 'Loading numbers on sale…') : s && available > 0
              ? <><i className="ol-live-dot" />{L(`现有 ${available} 个号码可选${s.minPoints ? ` · ${s.minPoints} 积分起` : ''}`, `${available} numbers available${s.minPoints ? ` · from ${s.minPoints} points` : ''}`)}</> : L('暂未开售', 'Not on sale yet')}</span>
          </div>
          <p className="ol-fx-hint" aria-hidden="true">{L('移动鼠标搅动墨色 · 点击落下朱砂', 'Move to stir the ink · Click to drop vermilion')}</p>
        </div>
        <div className="ol-fx-tilt" aria-hidden="true">
          <div className="ol-scroll">
            <div className="ol-scroll-paper">
              <Seal chars="专属" size={56} stamp />
              <p className="ol-scroll-label">{L('示例 · 号码收到的短信', 'Example · messages this number receives')}</p>
              <span className="ol-number">+1 (213) 555-01••</span>
              <div className="ol-signal"><i /><i /><i /><i /></div>
              <div className="ol-sms"><small>{L('刚刚', 'just now')}</small>Your verification code is <b>••••••</b></div>
              <div className="ol-sms"><small>{L('1 分钟前', '1 min ago')}</small>{L('银行卡尾号 •••• 的登录验证码', 'Sign-in code for card ending ••••')} <b>••••••</b></div>
              <div className="ol-sms"><small>{L('3 分钟前', '3 min ago')}</small>Use code <b>••••••</b> to sign in</div>
            </div>
          </div>
        </div>
        <a className="ol-fx-down" href="#manifesto" aria-label={L('向下浏览', 'Scroll down')}><span>{L('展卷', 'Scroll')}</span><i /></a>
      </section>

      <div className="ol-fx-bigline" aria-hidden="true">
        <div className="ol-fx-bigline-track">{[0, 1].map(k => <span key={k}>OWN THE LINE <b>一号一主</b> ONLY YOURS <b>只收不发</b> </span>)}</div>
      </div>

      {areaList.length > 0 && <nav className="ol-marquee" aria-label={L('在售区号', 'Area codes on sale')}>
        <div className="ol-marquee-track">{[0, 1].map(copy => areaList.map(area =>
          <a key={`${copy}-${area.code}`} href={`/buy/us/${area.code}`} tabIndex={copy ? -1 : undefined} aria-hidden={copy ? true : undefined}>
            <b>{area.code}</b><span>{area.city} · {area.available} {L('个可选', 'available')}</span></a>))}</div>
      </nav>}

      <section className="ol-fx-manifesto" id="manifesto">
        <ParticleText text="一号一主" sealChars="主" label="一号一主" />
        <Reveal className="ol-fx-manifesto-text"><p>{L('一个号码，同一时间只有一位主人。', 'One number, one owner at a time.')}</p><p>{L('你租下的这段时间里，它收到的每一条短信，都只落在你的纸上。', 'While you rent it, every message it receives lands on your page alone.')}</p></Reveal>
      </section>

      <section className="ol-fx-stats">
        {[[available, L('个号码在售', 'numbers on sale'), '号'], [areaList.length, L('个区号可选', 'area codes'), '区'], [10, L('分钟锁号', 'min hold'), '锁'], [7, L('天保留期', 'day grace period'), '留']].map(([value, label, seal], index) =>
          <Reveal key={label as string} className="ol-fx-stat" delay={index * 120}>
            <Seal chars={seal as string} size={34} tone={index % 2 ? 'hollow' : 'red'} />
            <strong><CountUp value={value as number} /></strong><span>{label}</span>
          </Reveal>)}
      </section>

      <section className="ol-section">
        <Reveal className="ol-section-title"><h2><SplitText text={L('三个承诺', 'Three promises')} /></h2><span>own the line</span></Reveal>
        <div className="ol-points">
          {[['独', L('整号独占', 'Exclusively yours'), L('租期内号码只属于你一个人，短信不会被别人看到。', 'During your rental the number belongs to you alone. No one else sees its messages.'), 'red'], ['选', L('自己挑号', 'Pick it yourself'), L('先选区号，再从列表里挑具体号码，每个号码完整展示。', 'Choose an area code, then pick the exact number — every number is shown in full.'), 'ink'], ['续', L('可以续费', 'Renewable'), L('到期后还有保留期，同一个号码可以继续用下去。', 'There\'s a grace period after expiry, so you can keep the same number.'), 'hollow']].map(([seal, title, text, tone], index) =>
            <Reveal key={title} className="ol-point" delay={index * 140}><span className="ol-point-num" aria-hidden="true">{NUMERALS[index]}</span><Seal chars={seal} size={38} tone={tone as 'red'} /><strong>{title}</strong><p>{text}</p></Reveal>)}
        </div>
      </section>
    </main>

    <Handscroll areaCodes={areaList.map(area => area.code)} plans={plans} />

    <main className="ol-main ol-fx-main">
      <section className="ol-section" id="plans">
        <Reveal className="ol-section-title"><h2><SplitText text={L('套餐', 'Plans')} /></h2><span>plans</span></Reveal>
        {plans.length ? <div className="ol-plans">{plans.map((plan, index) => <Reveal key={plan.days} delay={index * 160} className="ol-fx-plan-wrap">
          <TiltCard href="/buy" className={`ol-plan${plan.days === longest && plans.length > 1 ? ' is-best' : ''}`}>
            {plan.days === longest && plans.length > 1 && <Seal chars="划算" size={46} stamp />}
            <div className="ol-plan-days">{plan.days}<small>{L('天', 'days')}</small></div>
            <div className="ol-plan-points">{plan.points}<small>{L('积分', 'points')}</small></div>
            <p className="ol-plan-note">{L('约', '≈')} {Math.round(plan.points / plan.days * 10) / 10} {L('积分 / 天', 'points / day')}</p>
          </TiltCard></Reveal>)}</div> : <p className="ol-muted">{summary.loading ? L('正在读取…', 'Loading…') : L('暂未开售', 'Not on sale yet')}</p>}
        <p className="ol-muted" style={{ marginTop: 18, fontSize: 14 }}>{L('号码卡上自带短信额度，用完后可以加购短信包。目前仅支持美国号码。', 'Each number comes with an SMS quota; top up with an SMS pack when it runs out. Only US numbers for now.')}</p>
      </section>

      <section className="ol-section" id="faq">
        <Reveal className="ol-section-title"><h2><SplitText text={L('常见问题', 'FAQ')} /></h2><span>questions</span></Reveal>
        <div className="ol-faq">{FAQ.map(([q, a], index) => <Reveal key={q} delay={index * 80}><details open={index === 0}><summary>{q}</summary><p>{a}</p></details></Reveal>)}</div>
      </section>

      <Reveal as="section" className="ol-closing ol-fx-closing">
        <InkCanvas invert />
        <Enso />
        <div><h2><SplitText text={L('落笔选号，', 'Make your pick,')} /><br /><SplitText text={L('此号归你。', 'this number is yours.')} delay={400} /></h2><p>{available > 0 ? L(`现有 ${available} 个号码可选`, `${available} numbers available`) : L('号码补货后会第一时间上架', 'New numbers go on sale as soon as they arrive')}</p></div>
        <LinkButton href="/buy" size="lg">{L('开始选号', 'Pick a number')}</LinkButton>
      </Reveal>
    </main>
  </PublicLayout>;
}

/** Plan tablet that tilts toward the pointer with a moving sheen. */
function TiltCard({ href, className, children }: { href: string; className: string; children: React.ReactNode }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const onMove = (event: React.PointerEvent<HTMLAnchorElement>) => {
    const el = ref.current; if (!el || event.pointerType !== 'mouse') return;
    const r = el.getBoundingClientRect();
    const x = (event.clientX - r.left) / r.width, y = (event.clientY - r.top) / r.height;
    el.style.setProperty('--rx', `${(0.5 - y) * 14}deg`); el.style.setProperty('--ry', `${(x - 0.5) * 18}deg`);
    el.style.setProperty('--sx', `${x * 100}%`); el.style.setProperty('--sy', `${y * 100}%`);
  };
  const onLeave = () => { const el = ref.current; if (!el) return; el.style.setProperty('--rx', '0deg'); el.style.setProperty('--ry', '0deg'); };
  return <a ref={ref} href={href} className={`${className} ol-fx-tiltcard`} onPointerMove={onMove} onPointerLeave={onLeave}>{children}<span className="ol-fx-sheen" aria-hidden="true" /></a>;
}

/** 长卷: a pinned section; scrolling down unrolls a long painted scroll sideways through the four steps. */
function Handscroll({ areaCodes, plans }: { areaCodes: string[]; plans: { days: number; points: number }[] }) {
  const stage = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const section = useStickyProgress<HTMLElement>(progress => {
    const st = stage.current, tr = track.current;
    if (!st || !tr) return;
    const shift = Math.max(0, tr.scrollWidth - st.clientWidth);
    tr.style.transform = `translate3d(${-progress * shift}px, 0, 0)`;
    st.style.setProperty('--hp', progress.toFixed(4));
    st.dataset.panel = String(Math.min(4, Math.round(progress * 4)));
  });
  const codes = areaCodes.length ? areaCodes : ['213', '305', '415', '512', '646'];
  const steps = [
    { title: L('选号', 'Pick'), text: L('选区号，再挑一个具体号码。号码列表公开，不登录也能看。', 'Choose an area code, then a number. The list is public — no sign-in needed.'), art: <div className="ol-hs-art ol-hs-codes">{codes.slice(0, 6).map((code, i) => <span key={code} style={v({ '--i': i })}>{code}</span>)}</div> },
    { title: L('确认时长', 'Choose duration'), text: L('一次租 30 天，点"去支付"时再登录或注册。', 'Rent for 30 days. You sign in or sign up when you tap "Continue to pay".'), art: <div className="ol-hs-art ol-hs-tablets">{(plans.length ? plans : [{ days: 30, points: 200 }]).map(plan => <span key={plan.days}><b>{plan.days}</b>{L('天', 'days')}<small>{plan.points} {L('积分', 'points')}</small></span>)}</div> },
    { title: L('锁号支付', 'Hold & pay'), text: L('确认后号码为你锁定 10 分钟，一炷香内用积分完成支付。', 'Once confirmed, the number is held for 10 minutes — pay with points before the incense burns out.'), art: <div className="ol-hs-art ol-hs-incense"><i className="ol-hs-stick" /><i className="ol-hs-ember" /><i className="ol-smoke" /><i className="ol-smoke" /><i className="ol-smoke" /><Seal chars="已锁" size={64} /></div> },
    { title: L('收短信', 'Receive SMS'), text: L('到"我的号码"查看收到的短信，验证码一键复制。', 'See your messages in "My numbers" and copy codes in one tap.'), art: <div className="ol-hs-art ol-hs-phone"><div><p>Your code is <b>••••••</b></p><p>{L('验证码', 'Code')} <b>••••••</b></p><p>Use <b>••••••</b> to sign in</p></div></div> },
  ];
  return <section className="ol-hs" ref={section} aria-label={L('购买步骤', 'How to buy')}>
    <div className="ol-hs-stage" ref={stage}>
      <div className="ol-hs-ridge" aria-hidden="true"><Mountains /></div>
      <div className="ol-hs-sun" aria-hidden="true" />
      <div className="ol-hs-track" ref={track}>
        <div className="ol-hs-panel ol-hs-intro">
          <p className="ol-hero-eyebrow">{L('怎么买', 'How to buy')}</p>
          <h2>{L(<>一卷看懂，<br />四笔成交。</>, <>One scroll,<br />four strokes.</>)}</h2>
          <p className="ol-muted">{L('继续向下滚动，长卷会向左展开。', 'Keep scrolling — the scroll unrolls to the left.')}</p>
          <span className="ol-hs-arrow" aria-hidden="true">→</span>
        </div>
        {steps.map((step, index) => <div key={step.title} className="ol-hs-panel" data-step={index + 1}>
          <span className="ol-hs-num" aria-hidden="true">{NUMERALS[index]}</span>
          {step.art}
          <div className="ol-hs-copy"><span className="ol-hs-step">{L(<>第{NUMERALS[index]}笔</>, <>Step {index + 1}</>)}</span><h3>{step.title}</h3><p>{step.text}</p></div>
        </div>)}
        <div className="ol-hs-panel ol-hs-end"><Seal chars="成交" size={120} /><a className="ol-btn ol-btn-primary ol-btn-lg" href="/buy">{L('开始选号', 'Pick a number')}</a></div>
      </div>
      <div className="ol-hs-progress" aria-hidden="true"><i /></div>
    </div>
  </section>;
}
