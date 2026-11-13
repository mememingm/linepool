import { useRef, type CSSProperties } from 'react';
import { api } from '../api';
import { Brush, Enso, Mountains, NUMERALS, Seal } from '../ink';
import { LinkButton, useLoad, useTitle } from '../ui';
import { BrushCursor, CountUp, InkCanvas, ParticleText, Reveal, SplitText, usePointerVars, useReveal, useStickyProgress } from '../fx/effects';
import '../fx/fx.css';
import { PublicLayout } from './PublicLayout';

const FAQ: [string, string][] = [
  ['能发短信吗？', '不能。专属号只接收短信。'],
  ['能看到以前的短信吗？', '只能看到你租用期间收到的短信，之前和之后的都看不到。'],
  ['到期了怎么办？', '到期后有 7 天保留期，期间可以续费同一个号码；过了保留期号码会被回收。'],
  ['积分怎么来？', '内测期间积分由官方发放。'],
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
          <span className="ol-hero-eyebrow">美国专属号码 · OwnLine</span>
          <h1 className="ol-fx-title">
            <SplitText text="一个号码，" className="ol-split-hero" />
            <br />
            <em><SplitText text="只属于你" className="ol-split-hero" delay={520} /><Brush /></em>
          </h1>
          <p className="ol-lead">挑一个美国专属号码，租期内这个号码收到的所有短信都只发给你。不分用途，不和别人共用，只收不发。</p>
          <div className="ol-row ol-cta">
            <LinkButton href="/buy" size="lg">开始选号</LinkButton>
            <span className="ol-muted">{summary.loading && !s ? '正在读取在售号码…' : s && available > 0
              ? <><i className="ol-live-dot" />现有 {available} 个号码可选{s.minPoints ? ` · ${s.minPoints} 积分起` : ''}</> : '暂未开售'}</span>
          </div>
          <p className="ol-fx-hint" aria-hidden="true">移动鼠标搅动墨色 · 点击落下朱砂</p>
        </div>
        <div className="ol-fx-tilt" aria-hidden="true">
          <div className="ol-scroll">
            <div className="ol-scroll-paper">
              <Seal chars="专属" size={56} stamp />
              <p className="ol-scroll-label">示例 · 号码收到的短信</p>
              <span className="ol-number">+1 (213) 555-01••</span>
              <div className="ol-signal"><i /><i /><i /><i /></div>
              <div className="ol-sms"><small>刚刚</small>Your verification code is <b>••••••</b></div>
              <div className="ol-sms"><small>1 分钟前</small>银行卡尾号 •••• 的登录验证码 <b>••••••</b></div>
              <div className="ol-sms"><small>3 分钟前</small>Use code <b>••••••</b> to sign in</div>
            </div>
          </div>
        </div>
        <a className="ol-fx-down" href="#manifesto" aria-label="向下浏览"><span>展卷</span><i /></a>
      </section>

      <div className="ol-fx-bigline" aria-hidden="true">
        <div className="ol-fx-bigline-track">{[0, 1].map(k => <span key={k}>OWN THE LINE <b>一号一主</b> ONLY YOURS <b>只收不发</b> </span>)}</div>
      </div>

      {areaList.length > 0 && <nav className="ol-marquee" aria-label="在售区号">
        <div className="ol-marquee-track">{[0, 1].map(copy => areaList.map(area =>
          <a key={`${copy}-${area.code}`} href={`/buy/us/${area.code}`} tabIndex={copy ? -1 : undefined} aria-hidden={copy ? true : undefined}>
            <b>{area.code}</b><span>{area.city} · {area.available} 个可选</span></a>))}</div>
      </nav>}

      <section className="ol-fx-manifesto" id="manifesto">
        <ParticleText text="一号一主" sealChars="主" label="一号一主" />
        <Reveal className="ol-fx-manifesto-text"><p>一个号码，同一时间只有一位主人。</p><p>你租下的这段时间里，它收到的每一条短信，都只落在你的纸上。</p></Reveal>
      </section>

      <section className="ol-fx-stats">
        {[[available, '个号码在售', '号'], [areaList.length, '个区号可选', '区'], [10, '分钟锁号', '锁'], [7, '天保留期', '留']].map(([value, label, seal], index) =>
          <Reveal key={label as string} className="ol-fx-stat" delay={index * 120}>
            <Seal chars={seal as string} size={34} tone={index % 2 ? 'hollow' : 'red'} />
            <strong><CountUp value={value as number} /></strong><span>{label}</span>
          </Reveal>)}
      </section>

      <section className="ol-section">
        <Reveal className="ol-section-title"><h2><SplitText text="三个承诺" /></h2><span>own the line</span></Reveal>
        <div className="ol-points">
          {[['独', '整号独占', '租期内号码只属于你一个人，短信不会被别人看到。', 'red'], ['选', '自己挑号', '先选区号，再从列表里挑具体号码，每个号码完整展示。', 'ink'], ['续', '可以续费', '到期后还有保留期，同一个号码可以继续用下去。', 'hollow']].map(([seal, title, text, tone], index) =>
            <Reveal key={title} className="ol-point" delay={index * 140}><span className="ol-point-num" aria-hidden="true">{NUMERALS[index]}</span><Seal chars={seal} size={38} tone={tone as 'red'} /><strong>{title}</strong><p>{text}</p></Reveal>)}
        </div>
      </section>
    </main>

    <Handscroll areaCodes={areaList.map(area => area.code)} plans={plans} />

    <main className="ol-main ol-fx-main">
      <section className="ol-section" id="plans">
        <Reveal className="ol-section-title"><h2><SplitText text="套餐" /></h2><span>plans</span></Reveal>
        {plans.length ? <div className="ol-plans">{plans.map((plan, index) => <Reveal key={plan.days} delay={index * 160} className="ol-fx-plan-wrap">
          <TiltCard href="/buy" className={`ol-plan${plan.days === longest && plans.length > 1 ? ' is-best' : ''}`}>
            {plan.days === longest && plans.length > 1 && <Seal chars="划算" size={46} stamp />}
            <div className="ol-plan-days">{plan.days}<small>天</small></div>
            <div className="ol-plan-points">{plan.points}<small>积分</small></div>
            <p className="ol-plan-note">约 {Math.round(plan.points / plan.days * 10) / 10} 积分 / 天</p>
          </TiltCard></Reveal>)}</div> : <p className="ol-muted">{summary.loading ? '正在读取…' : '暂未开售'}</p>}
        <p className="ol-muted" style={{ marginTop: 18, fontSize: 14 }}>号码卡上自带短信额度，用完后可以加购短信包。目前仅支持美国号码。</p>
      </section>

      <section className="ol-section" id="faq">
        <Reveal className="ol-section-title"><h2><SplitText text="常见问题" /></h2><span>questions</span></Reveal>
        <div className="ol-faq">{FAQ.map(([q, a], index) => <Reveal key={q} delay={index * 80}><details open={index === 0}><summary>{q}</summary><p>{a}</p></details></Reveal>)}</div>
      </section>

      <Reveal as="section" className="ol-closing ol-fx-closing">
        <InkCanvas invert />
        <Enso />
        <div><h2><SplitText text="落笔选号，" /><br /><SplitText text="此号归你。" delay={400} /></h2><p>{available > 0 ? `现有 ${available} 个号码可选` : '号码补货后会第一时间上架'}</p></div>
        <LinkButton href="/buy" size="lg">开始选号</LinkButton>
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
    { title: '选号', text: '选区号，再挑一个具体号码。号码列表公开，不登录也能看。', art: <div className="ol-hs-art ol-hs-codes">{codes.slice(0, 6).map((code, i) => <span key={code} style={v({ '--i': i })}>{code}</span>)}</div> },
    { title: '选时长', text: '选 7 天或 30 天，点"去支付"时再登录或注册。', art: <div className="ol-hs-art ol-hs-tablets">{(plans.length ? plans : [{ days: 7, points: 70 }, { days: 30, points: 200 }]).map(plan => <span key={plan.days}><b>{plan.days}</b>天<small>{plan.points} 积分</small></span>)}</div> },
    { title: '锁号支付', text: '确认后号码为你锁定 10 分钟，一炷香内用积分完成支付。', art: <div className="ol-hs-art ol-hs-incense"><i className="ol-hs-stick" /><i className="ol-hs-ember" /><i className="ol-smoke" /><i className="ol-smoke" /><i className="ol-smoke" /><Seal chars="已锁" size={64} /></div> },
    { title: '收短信', text: '到"我的号码"查看收到的短信，验证码一键复制。', art: <div className="ol-hs-art ol-hs-phone"><div><p>Your code is <b>••••••</b></p><p>验证码 <b>••••••</b></p><p>Use <b>••••••</b> to sign in</p></div></div> },
  ];
  return <section className="ol-hs" ref={section} aria-label="购买步骤">
    <div className="ol-hs-stage" ref={stage}>
      <div className="ol-hs-ridge" aria-hidden="true"><Mountains /></div>
      <div className="ol-hs-sun" aria-hidden="true" />
      <div className="ol-hs-track" ref={track}>
        <div className="ol-hs-panel ol-hs-intro">
          <p className="ol-hero-eyebrow">怎么买</p>
          <h2>一卷看懂，<br />四笔成交。</h2>
          <p className="ol-muted">继续向下滚动，长卷会向左展开。</p>
          <span className="ol-hs-arrow" aria-hidden="true">→</span>
        </div>
        {steps.map((step, index) => <div key={step.title} className="ol-hs-panel" data-step={index + 1}>
          <span className="ol-hs-num" aria-hidden="true">{NUMERALS[index]}</span>
          {step.art}
          <div className="ol-hs-copy"><span className="ol-hs-step">第{NUMERALS[index]}笔</span><h3>{step.title}</h3><p>{step.text}</p></div>
        </div>)}
        <div className="ol-hs-panel ol-hs-end"><Seal chars="成交" size={120} /><a className="ol-btn ol-btn-primary ol-btn-lg" href="/buy">开始选号</a></div>
      </div>
      <div className="ol-hs-progress" aria-hidden="true"><i /></div>
    </div>
  </section>;
}
