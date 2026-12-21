import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import {
  ArrowRight,
  Check,
  CheckCheck,
  ChevronDown,
  Copy,
  Lock,
  Menu,
  MessageSquare,
  RotateCcw,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { BrandSymbol, BrandWord } from '../BrandMark';
import { api } from '../api';
import { L, LANG, setLang } from '../i18n';
import { useTitle } from '../ui';
import { navigate } from '../../app/router';
import { track } from '../analytics';
import { TelegramFab, useTelegramLinks } from '../TelegramEntry';
import './noonping-public.css';

const SUPPORT_EMAIL = 'support@noonping.com';
const SUPPORT_HOURS_ZH = '周一至周日 09:00–21:00 (UTC+8)，工作日 24 小时内响应';
const SUPPORT_HOURS_EN = 'Mon–Sun 09:00–21:00 (UTC+8), response within 24 hours on business days';

type TermDays = 30 | 90 | 180 | 365;
type PreviewScenario = 'two-way' | 'alerts' | 'hosting';
type DemoSendState = 'draft' | 'sending' | 'sent' | 'delivered';

const TERM_OPTIONS: readonly {
  days: TermDays;
  inboxUsd: number;
  twoWayUsd: number;
  mmsUsd: number;
  mmsVoiceUsd: number;
  voiceUsd: number;
}[] = [
  { days: 30, inboxUsd: 6.0, twoWayUsd: 8.0, mmsUsd: 11.0, mmsVoiceUsd: 14.0, voiceUsd: 18.0 },
  { days: 90, inboxUsd: 16.5, twoWayUsd: 22.5, mmsUsd: 31.0, mmsVoiceUsd: 39.5, voiceUsd: 51.0 },
  { days: 180, inboxUsd: 31.0, twoWayUsd: 43.0, mmsUsd: 59.0, mmsVoiceUsd: 76.0, voiceUsd: 98.0 },
  { days: 365, inboxUsd: 58.0, twoWayUsd: 82.0, mmsUsd: 112.0, mmsVoiceUsd: 145.0, voiceUsd: 188.0 },
];

const SCENARIO_ORDER: readonly PreviewScenario[] = ['two-way', 'alerts', 'hosting'];

function formatUsd(amount: number) {
  return `$${amount.toFixed(2)}`;
}

function onSpaNav(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(href, false, true);
}

export default function NoonPingHome() {
  useTitle(L('美区云端工作号码与双向商务消息工作台', 'Cloud US Business Numbers & Two-Way Messaging SaaS'));

  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scenario, setScenario] = useState<PreviewScenario>('two-way');
  const [demoSend, setDemoSend] = useState<DemoSendState>('delivered');
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');
  const [termDays, setTermDays] = useState<TermDays>(30);
  const [openFaq, setOpenFaq] = useState<number>(0);
  const [signedIn, setSignedIn] = useState(false);

  const tg = useTelegramLinks();
  const baseId = useId();
  const headerRef = useRef<HTMLElement | null>(null);
  const menuBtnRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const demoTimersRef = useRef<number[]>([]);
  const termTabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const scenarioTabRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    let active = true;
    api.me().then(() => { if (active) setSignedIn(true); }).catch(() => { if (active) setSignedIn(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 10);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
        menuBtnRef.current?.focus();
      }
    };
    const onPointerDown = (e: globalThis.MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [menuOpen]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      for (const t of demoTimersRef.current) window.clearTimeout(t);
    };
  }, []);

  const clearDemoTimers = () => {
    for (const t of demoTimersRef.current) window.clearTimeout(t);
    demoTimersRef.current = [];
  };

  const triggerDemoSend = () => {
    clearDemoTimers();
    const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setDemoSend('delivered');
      return;
    }
    setDemoSend('sending');
    demoTimersRef.current.push(
      window.setTimeout(() => setDemoSend('sent'), 280),
      window.setTimeout(() => setDemoSend('delivered'), 920),
    );
  };

  const resetDemoSend = () => {
    clearDemoTimers();
    setDemoSend('draft');
  };

  const handleCopySampleRef = async () => {
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText('US-84921');
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
    }
    copyTimerRef.current = window.setTimeout(() => setCopyStatus('idle'), 2200);
  };

  const onTermKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % TERM_OPTIONS.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + TERM_OPTIONS.length) % TERM_OPTIONS.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = TERM_OPTIONS.length - 1;
    else return;
    e.preventDefault();
    const option = TERM_OPTIONS[next];
    if (option) {
      setTermDays(option.days);
      termTabRefs.current[next]?.focus();
    }
  };

  const onScenarioKeyDown = (e: KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let next = idx;
    if (e.key === 'ArrowRight') next = (idx + 1) % SCENARIO_ORDER.length;
    else if (e.key === 'ArrowLeft') next = (idx - 1 + SCENARIO_ORDER.length) % SCENARIO_ORDER.length;
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = SCENARIO_ORDER.length - 1;
    else return;
    e.preventDefault();
    const nextScenario = SCENARIO_ORDER[next];
    if (nextScenario) {
      setScenario(nextScenario);
      scenarioTabRefs.current[next]?.focus();
    }
  };

  const activeTerm = TERM_OPTIONS.find(t => t.days === termDays) ?? TERM_OPTIONS[0]!;

  const navLinks = [
    { href: '#features', label: L('核心能力', 'Features') },
    { href: '#pricing', label: L('透明定价', 'Pricing') },
    { href: '/claim/usimbox', label: L('USIMBox 云托管', 'USIMBox Hosting'), spa: true },
    { href: '/team', label: L('团队号池', 'Teams'), spa: true },
    { href: '#faq', label: L('常见问题', 'FAQ') },
  ];

  const allTiers = [
    {
      name: L('基础收件箱', 'Cloud Inbox'),
      price: activeTerm.inboxUsd,
      inbound: true,
      outbound: false,
      mms: false,
      voice: false,
    },
    {
      name: L('双向商务短信', 'Two-Way SMS'),
      price: activeTerm.twoWayUsd,
      inbound: true,
      outbound: true,
      mms: false,
      voice: false,
      featured: true,
    },
    {
      name: L('彩信图文 MMS', 'MMS Photo'),
      price: activeTerm.mmsUsd,
      inbound: true,
      outbound: true,
      mms: true,
      voice: false,
    },
    {
      name: L('彩信语音 MMS Voice', 'MMS Voice'),
      price: activeTerm.mmsVoiceUsd,
      inbound: true,
      outbound: true,
      mms: true,
      voice: true,
      voiceNote: L('语音消息', 'Audio'),
    },
    {
      name: L('全功能云端通话', 'Full Cloud Voice'),
      price: activeTerm.voiceUsd,
      inbound: true,
      outbound: true,
      mms: true,
      voice: true,
      voiceNote: 'SIP',
    },
  ];

  const faqs = [
    {
      q: L('会自动扣费或默认续订吗？', 'Will I be billed automatically or enrolled in hidden renewals?'),
      a: L(
        '绝不会。NoonPing 采用公开美元（USD）按期套餐订阅（支持自选 30 / 90 / 180 / 365 天），无任何未经授权的自动扣款或隐性续费。周期临近结束时，您可自由决定是否手动续订。',
        'Never. NoonPing uses transparent USD term plans (30, 90, 180, or 365 days) with no unauthorized auto-renewing charges. When a term approaches expiry, you decide whether to renew manually.'
      ),
    },
    {
      q: L('支持哪些付款方式？开通后多久可用？', 'Which payment methods are supported, and how fast is activation?'),
      a: L(
        `支持页面展示的在线安全支付方式（美元 USD 结算），同时为企业及老客户提供人工/银行转账续费协助（联系 ${SUPPORT_EMAIL}）。订单支付确认后，系统即刻为您开通美区云端工作号码与消息工作台。`,
        `We support secure online payment in USD via available payment channels, plus manual invoice/bank transfer renewal assistance for returning and business customers (${SUPPORT_EMAIL}). Your US cloud workspace activates immediately upon confirmation.`
      ),
    },
    {
      q: L('订阅到期忘记续订怎么办？', 'What happens if I forget to renew before expiry?'),
      a: L(
        '号码到期后享有 7 天免费保留宽限期，期间您可以随时手动续订同一号码（暂停收发期间发来的消息无法补收，建议到期前完成续期以免中断）。宽限期届满未续订则服务自动终止，工作台数据严格隔离。',
        'Expired subscriptions include a 7-day free grace period during which you can manually renew the same number (messages sent while paused cannot be recovered, so renewing early avoids gaps). If not renewed, the subscription ends with strict workspace isolation.'
      ),
    },
    {
      q: L('通信隐私与数据安全如何保障？', 'How are my messaging privacy and data protected?'),
      a: L(
        '全站与工作台均采用全程 TLS 加密传输（TLS Encryption in Transit），采用独立工作台与账号严格隔离机制，绝不向第三方出售通信数据，消息正文满保留期后自动清理。若您按需开启可选 AI 中英商务副驾，系统自动过滤敏感信息且仅生成草稿，始终由您本人确认后再发送。',
        'All traffic uses TLS Encryption in Transit with strict per-workspace isolation. We never sell communications data, and message bodies are purged after retention. If you opt in to the optional AI bilingual copilot, sensitive info is filtered and drafts require manual confirmation.'
      ),
    },
    {
      q: L('遇到账单疑问、通道异常或需要退款怎么联系？', 'How do I get support for billing questions, delivery issues, or refunds?'),
      a: L(
        `请直接发送邮件至 ${SUPPORT_EMAIL}（服务时间：${SUPPORT_HOURS_ZH}）并附上注册邮箱与订单号。核准的退款将在 3–7 个工作日内原路退回原支付方式，详细规则请参阅《退款与争议政策》（/refund）。`,
        `Email ${SUPPORT_EMAIL} (${SUPPORT_HOURS_EN}) with your account email and order reference. Approved refunds return to your original payment method within 3–7 business days. See our Refund Policy (/refund) for full details.`
      ),
    },
  ];

  const drawerId = `${baseId}-mobile-nav`;

  return (
    <div className="np-page">
      {/* Sticky Navigation */}
      <header ref={headerRef} className="np-header" data-scrolled={scrolled ? 'true' : 'false'}>
        <div className="np-container">
          <div className="np-header-inner">
            <a href="/" className="np-brand" onClick={e => onSpaNav(e, '/')}>
              <span className="np-brand-mark" aria-hidden="true">
                <BrandSymbol size={20} small />
              </span>
              <span><BrandWord /></span>
            </a>

            <nav className="np-nav" aria-label={L('主导航', 'Primary navigation')}>
              {navLinks.map(item => (
                <a key={item.href} href={item.href} onClick={item.spa ? e => onSpaNav(e, item.href) : undefined}>{item.label}</a>
              ))}
            </nav>

            <div className="np-header-actions">
              <button
                type="button"
                className="np-lang-btn"
                onClick={() => setLang(LANG === 'zh' ? 'en' : 'zh')}
                aria-label={LANG === 'zh' ? 'Switch to English' : '切换到中文'}
              >
                {LANG === 'zh' ? 'EN' : '中文'}
              </button>

              <div className="np-header-auth">
                {signedIn ? (
                  <a href="/app" className="np-btn np-btn-primary np-btn-sm" onClick={e => onSpaNav(e, '/app')}>
                    <span>{L('进入工作台', 'Open Console')}</span>
                  </a>
                ) : (
                  <>
                    <a href="/login" className="np-btn np-btn-ghost np-btn-sm" onClick={e => onSpaNav(e, '/login')}>
                      <span>{L('登录', 'Sign in')}</span>
                    </a>
                    <a href="/register" className="np-btn np-btn-primary np-btn-sm" onClick={e => onSpaNav(e, '/register')}>
                      <span>{L('免费注册', 'Sign up')}</span>
                    </a>
                  </>
                )}
              </div>

              <button
                ref={menuBtnRef}
                type="button"
                className="np-menu-toggle"
                aria-expanded={menuOpen}
                aria-controls={drawerId}
                aria-label={menuOpen ? L('关闭菜单', 'Close menu') : L('打开菜单', 'Open menu')}
                onClick={() => setMenuOpen(open => !open)}
              >
                {menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
              </button>
            </div>
          </div>

          <div id={drawerId} className="np-mobile-drawer-wrap" data-open={menuOpen ? 'true' : 'false'}>
            <nav
              className="np-mobile-drawer"
              aria-label={L('移动端导航', 'Mobile navigation')}
              aria-hidden={!menuOpen}
              inert={!menuOpen ? true : undefined}
            >
              {navLinks.map(item => (
                <a key={item.href} href={item.href} onClick={e => { setMenuOpen(false); if (item.spa) onSpaNav(e, item.href); }}>
                  {item.label}
                </a>
              ))}
              <div className="np-mobile-drawer-auth">
                {signedIn ? (
                  <a href="/app" className="np-btn np-btn-primary np-btn-sm" onClick={e => { setMenuOpen(false); onSpaNav(e, '/app'); }}>
                    {L('进入 Web 工作台', 'Open Console')}
                  </a>
                ) : (
                  <>
                    <a href="/login" className="np-btn np-btn-ghost np-btn-sm" onClick={e => { setMenuOpen(false); onSpaNav(e, '/login'); }}>
                      {L('登录账号', 'Sign in')}
                    </a>
                    <a href="/register" className="np-btn np-btn-primary np-btn-sm" onClick={e => { setMenuOpen(false); onSpaNav(e, '/register'); }}>
                      {L('免费注册', 'Sign up')}
                    </a>
                  </>
                )}
              </div>
            </nav>
          </div>
        </div>
      </header>

      <main>
        {/* Hero Section */}
        <section className="np-hero">
          <div className="np-container">
            <div className="np-hero-grid">
              <div className="np-hero-copy">
                <div className="np-eyebrow">
                  <span className="np-eyebrow-dot" aria-hidden="true" />
                  <span>{L('美区云端工作号码 · 透明 USD 订阅 · 无自动扣款', 'US Cloud Business Numbers · Transparent USD · No Auto-Billing')}</span>
                </div>

                <h1 className="np-hero-title">
                  {L(
                    <>美区云端工作号码<br /><span className="np-hero-accent">双向商务消息工作台</span></>,
                    <>US Cloud Business Numbers<br /><span className="np-hero-accent">Two-Way Messaging Workspace</span></>
                  )}
                </h1>

                <p className="np-hero-sub">
                  {L(
                    '为出海个人与跨境团队提供独立托管的美区工作号码：集中接收订单、物流与账单通知，直接与美国客户、房东及供应商双向美语对话，并支持 USIMBox eSIM 一键入云。',
                    'Dedicated US cloud numbers for global founders and teams — receive order and logistics alerts, reply directly to US clients, landlords, and vendors by two-way SMS, or host your USIMBox eSIM in the cloud.'
                  )}
                </p>

                <div className="np-hero-cta">
                  <a href={signedIn ? '/app' : '/register'} className="np-btn np-btn-primary np-btn-lg" onClick={e => onSpaNav(e, signedIn ? '/app' : '/register')}>
                    <span>{signedIn ? L('进入 Web 工作台', 'Open Web Console') : L('注册并进入工作台', 'Create Free Account')}</span>
                    <ArrowRight size={16} aria-hidden="true" />
                  </a>

                  <a
                    href="/claim/usimbox"
                    className="np-btn np-btn-ghost np-btn-lg"
                    onClick={e => onSpaNav(e, '/claim/usimbox')}
                  >
                    <span>{L('USIMBox eSIM 云托管（$2/月起）', 'USIMBox Hosting ($2/mo)')}</span>
                  </a>
                </div>

                <dl className="np-fact-strip" aria-label={L('核心服务承诺', 'Key service facts')}>
                  <div className="np-fact-item">
                    <dt>{L('美国商业区号', 'US Area Codes')}</dt>
                    <dd className="np-mono">55+</dd>
                  </div>
                  <div className="np-fact-item">
                    <dt>{L('按期美元直付', 'Prepaid USD Terms')}</dt>
                    <dd className="np-mono">{L('30–365 天', '30–365d')}</dd>
                  </div>
                  <div className="np-fact-item">
                    <dt>{L('到期保号宽限', 'Grace Period')}</dt>
                    <dd className="np-mono">{L('7 天免费', '7 Days Free')}</dd>
                  </div>
                </dl>
              </div>

              {/* Right: Interactive Moebius Ligne Claire Workspace Preview */}
              <div className="np-phone-stage" aria-label={L('NoonPing 工作台交互示例', 'NoonPing interactive workspace preview')}>
                <div className="np-phone">
                  <div className="np-phone-chrome">
                    <div className="np-phone-header">
                      <div>
                        <div className="np-phone-num np-mono">+1 (267) 306-1344</div>
                        <div className="np-phone-loc">{L('宾夕法尼亚 · 费城 · 双向商务短信档', 'Philadelphia, PA · Two-Way Business SMS')}</div>
                      </div>
                      <span className="np-status-chip">
                        <span className="np-status-dot" aria-hidden="true" />
                        <span>{L('云端托管中', 'Hosted Active')}</span>
                      </span>
                    </div>

                    <div className="np-stage-tabs" role="tablist" aria-label={L('切换工作台场景示例', 'Switch workspace preview scenario')}>
                      {SCENARIO_ORDER.map((key, idx) => (
                        <button
                          key={key}
                          ref={el => { scenarioTabRefs.current[idx] = el; }}
                          id={`${baseId}-scen-tab-${key}`}
                          type="button"
                          role="tab"
                          aria-selected={scenario === key}
                          aria-controls={`${baseId}-scen-panel-${key}`}
                          tabIndex={scenario === key ? 0 : -1}
                          data-active={scenario === key ? 'true' : 'false'}
                          className="np-stage-tab"
                          onClick={() => setScenario(key)}
                          onKeyDown={e => onScenarioKeyDown(e, idx)}
                        >
                          {key === 'two-way'
                            ? L('双向对话', 'Two-Way')
                            : key === 'alerts'
                              ? L('业务通知', 'Alerts')
                              : L('云托管', 'Cloud Host')}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Scenario 1: Two-Way Thread + Interactive Draft Preview */}
                  {scenario === 'two-way' && (
                    <div
                      id={`${baseId}-scen-panel-two-way`}
                      role="tabpanel"
                      aria-labelledby={`${baseId}-scen-tab-two-way`}
                      className="np-thread"
                    >
                      <div className="np-bubble-in">
                        <div className="np-bubble-sender">
                          <span>{L('房东 · Pine St Leasing', 'Landlord · Pine St Leasing')}</span>
                          <span className="np-mono">10:18 AM</span>
                        </div>
                        <p className="np-bubble-body">
                          Hi, your Apt 4B lease addendum is ready. Please confirm Oct 14 move-in and the $1,450 deposit before Friday 5 PM.
                        </p>
                      </div>

                      <div className="np-copilot-box">
                        <div className="np-copilot-head">
                          <span className="np-inline-icon">
                            <Sparkles size={13} aria-hidden="true" />
                            <span>{L('可选中英副驾 · 要点提炼', 'Optional Copilot · Summary')}</span>
                          </span>
                          <span>{L('仅出草稿', 'Draft Only')}</span>
                        </div>
                        <div className="np-copilot-summary">
                          {L(
                            '要点：Apt 4B 租约附件已就绪；需确认 10 月 14 日入住，并在周五 17:00 前支付 $1,450 押金。',
                            'Key details: Apt 4B addendum ready; confirm Oct 14 move-in and $1,450 deposit due Friday 5 PM.'
                          )}
                        </div>
                        <div className="np-copilot-draft">
                          &ldquo;Thanks! Oct 14 works for move-in, and I&apos;ll send the $1,450 deposit before Friday at 5 PM.&rdquo;
                        </div>
                        <div className="np-copilot-actions">
                          <span className="np-copilot-foot">{L('自动过滤敏感信息 · 本人确认发送', 'Filters sensitive data · Manual send')}</span>
                          {demoSend === 'draft' ? (
                            <button type="button" className="np-stage-action" onClick={triggerDemoSend}>
                              <Send size={12} aria-hidden="true" />
                              <span>{L('预览发送回执', 'Preview receipt')}</span>
                            </button>
                          ) : (
                            <button type="button" className="np-stage-action np-stage-action--ghost" onClick={resetDemoSend}>
                              <RotateCcw size={12} aria-hidden="true" />
                              <span>{L('重演回执', 'Replay')}</span>
                            </button>
                          )}
                        </div>
                      </div>

                      {demoSend !== 'draft' && (
                        <>
                          <div className="np-bubble-out">
                            Thanks! Oct 14 works for move-in, and I&apos;ll send the $1,450 deposit before Friday at 5 PM.
                          </div>
                          <div className="np-receipts" role="status" aria-live="polite">
                            <span className="np-receipt-pill" data-state={demoSend === 'sent' || demoSend === 'delivered' ? 'active' : 'pending'}>
                              <Check size={12} aria-hidden="true" />
                              <span>{demoSend === 'sending' ? L('提交网关中…', 'Queuing…') : L('已发出', 'Sent')}</span>
                            </span>
                            <span className="np-receipt-pill" data-state={demoSend === 'delivered' ? 'delivered' : 'pending'}>
                              <CheckCheck size={12} aria-hidden="true" />
                              <span>{demoSend === 'delivered' ? L('已送达', 'Delivered') : L('等待终端回执', 'Awaiting handset')}</span>
                            </span>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {/* Scenario 2: Inbound Business Alerts + Real Clipboard Copy */}
                  {scenario === 'alerts' && (
                    <div
                      id={`${baseId}-scen-panel-alerts`}
                      role="tabpanel"
                      aria-labelledby={`${baseId}-scen-tab-alerts`}
                      className="np-thread"
                    >
                      <div className="np-otp-card">
                        <div>
                          <div className="np-otp-label">
                            <ShieldCheck size={13} aria-hidden="true" />
                            <span>{L('物流运单提醒 · UPS Dispatch · 刚刚', 'Shipment Alert · UPS Dispatch · Just now')}</span>
                          </div>
                          <div className="np-otp-code np-mono">US-84921</div>
                        </div>
                        <button
                          type="button"
                          className="np-otp-copy"
                          data-state={copyStatus}
                          onClick={() => void handleCopySampleRef()}
                        >
                          {copyStatus === 'copied' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                          <span>
                            {copyStatus === 'copied'
                              ? L('已复制', 'Copied')
                              : copyStatus === 'failed'
                                ? L('请手动复制', 'Select to copy')
                                : L('复制单号', 'Copy ref')}
                          </span>
                        </button>
                      </div>

                      <div className="np-bubble-in">
                        <div className="np-bubble-sender">
                          <span>{L('供应商账单 · Pacific Freight', 'Vendor Billing · Pacific Freight')}</span>
                          <span className="np-mono">09:42 AM</span>
                        </div>
                        <p className="np-bubble-body">
                          Invoice #PF-2094 ($1,280.00) cleared. Warehouse pickup window confirmed for Thu 10:00–14:00 PST.
                        </p>
                      </div>

                      <div className="np-bubble-in">
                        <div className="np-bubble-sender">
                          <span>{L('独立租期隔离 · 保留期自动清理', 'Per-Lease Isolation · Auto-Purge')}</span>
                          <span className="np-mono">TLS</span>
                        </div>
                        <p className="np-bubble-body">
                          {L(
                            '所有入站通知严格归属您的独立租期窗口，不与其他租户共享号码，网页与移动端同步可查。',
                            'Every inbound message stays strictly scoped to your active lease window—never shared across tenants.'
                          )}
                        </p>
                      </div>
                    </div>
                  )}

                  {/* Scenario 3: USIMBox Cloud Hosting Preview */}
                  {scenario === 'hosting' && (
                    <div
                      id={`${baseId}-scen-panel-hosting`}
                      role="tabpanel"
                      aria-labelledby={`${baseId}-scen-tab-hosting`}
                      className="np-thread"
                    >
                      <div className="np-stage-host-banner">
                        <div>
                          <div className="np-stage-host-title">{L('USIMBox eSIM 一键云托管', 'USIMBox eSIM Cloud Hosting')}</div>
                          <div className="np-stage-host-sub">{L('美国原生卡写入云端专用槽位 · 双向短信即刻可用', 'Install native USIMBox eSIM into a dedicated cloud slot')}</div>
                        </div>
                        <div className="np-stage-host-price np-mono">$2.00<span>/30d</span></div>
                      </div>

                      <ol className="np-mini-steps" aria-label={L('云托管写卡步骤示例', 'Cloud hosting installation steps')}>
                        <li data-done="true"><span className="np-mono">01</span><span>{L('USIMBox 订单页一键锁定 LPA 并跳转', 'Lock LPA in USIMBox & redirect')}</span></li>
                        <li data-done="true"><span className="np-mono">02</span><span>{L('分配美区云端专用槽位（QUEUED）', 'Allocate US cloud slot (QUEUED)')}</span></li>
                        <li data-done="true"><span className="np-mono">03</span><span>{L('写入 eSIM 档案并驻网激活（ACTIVATING）', 'Write eSIM & attach carrier (ACTIVATING)')}</span></li>
                        <li data-active="true"><span className="np-mono">04</span><span>{L('交付至 NoonPing 网页收件箱，按需加购彩信/SIP语音', 'Deliver to NoonPing inbox; optional MMS / SIP voice')}</span></li>
                      </ol>

                      <a href="/claim/usimbox" className="np-btn np-btn-primary np-btn-sm" onClick={e => onSpaNav(e, '/claim/usimbox')}>
                        <span>{L('前往 USIMBox 云托管认领页', 'Go to USIMBox Hosting Claim')}</span>
                        <ArrowRight size={14} aria-hidden="true" />
                      </a>
                    </div>
                  )}

                  <div className="np-stage-caption">
                    <span>{L('示例数据仅供界面演示 · 真实号码开通后在 /app 工作台收发', 'Interactive UI preview · Real lines operate in /app workspace')}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Purposeful Bento Core Capabilities */}
        <section className="np-section np-section--linen" id="features">
          <div className="np-container">
            <div className="np-section-head">
              <span className="np-section-kicker">{L('核心能力', 'CORE CAPABILITIES')}</span>
              <h2 className="np-section-title">
                {L('围绕真实跨国通信场景设计的四大基础能力', 'Four capabilities built for real US business messaging')}
              </h2>
              <p className="np-section-desc">
                {L(
                  '拒绝共享号池与模糊回执。每一条短信的号码归属、送达状态与数据保留边界都清晰可查。',
                  'No shared public pool noise or ambiguous receipts. Clear line ownership, honest carrier status, and strict retention boundaries.'
                )}
              </p>
            </div>

            <div className="np-bento">
              <article className="np-glass np-bento-card">
                <div className="np-bento-top">
                  <span className="np-icon-badge" aria-hidden="true"><Smartphone size={19} /></span>
                  <span className="np-bento-index np-mono">01</span>
                </div>
                <h3>{L('长期托管美区云端工作号码', 'Dedicated US Cloud Business Numbers')}</h3>
                <p>
                  {L(
                    '每个号码在订阅周期内独立托管，不与他人共享。支持 55+ 美国主要商业城市区号挑选，付款确认后即时开通。',
                    'Each number is hosted exclusively for your workspace throughout your term, with 55+ major US city area codes activated upon payment.'
                  )}
                </p>
                <div className="np-area-strip np-mono" aria-label={L('部分可选商业区号示例', 'Sample US area codes')}>
                  <span>212 NYC</span>
                  <span>267 PHL</span>
                  <span>310 LAX</span>
                  <span>415 SFO</span>
                  <span>312 CHI</span>
                  <span className="np-area-more">+50</span>
                </div>
              </article>

              <article className="np-glass np-bento-card">
                <div className="np-bento-top">
                  <span className="np-icon-badge" aria-hidden="true"><MessageSquare size={19} /></span>
                  <span className="np-bento-index np-mono">02</span>
                </div>
                <h3>{L('双向真实商务短信与团队协作', 'Two-Way Business SMS & Team Pools')}</h3>
                <p>
                  {L(
                    '集中接收物流、订单与账单通知；升级双向商务短信档后可直接回复美国客户、房东与供应商，并支持团队号池派号与交接。',
                    'Centralize order and logistics alerts, reply directly to US clients and vendors with Two-Way SMS, and assign lines across your team.'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('个人网页收件箱', 'Web Cloud Inbox')}</span>
                  <span className="np-mini-tag">{L('官方团队号池与交接', 'Team Pool & Handover')}</span>
                </div>
              </article>

              <article className="np-glass np-bento-card">
                <div className="np-bento-top">
                  <span className="np-icon-badge" aria-hidden="true"><Sparkles size={19} /></span>
                  <span className="np-bento-index np-mono">03</span>
                </div>
                <h3>{L('跨语种商务消息副驾（可选）', 'Optional Bilingual Business Copilot')}</h3>
                <p>
                  {L(
                    '按需开启 AI 中英商务消息摘要与地道美语回复草稿：长串英文沟通一键提炼日期与报价，输入中文生成专业美语草稿。',
                    'Opt in to Chinese-English summaries and idiomatic US English drafts—extract dates and quotes from long threads without losing context.'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('敏感信息自动过滤', 'Sensitive Data Filtered')}</span>
                  <span className="np-mini-tag">{L('仅生成草稿 · 本人确认发送', 'Draft-Only · Manual Send')}</span>
                </div>
              </article>

              <article className="np-glass np-bento-card">
                <div className="np-bento-top">
                  <span className="np-icon-badge" aria-hidden="true"><Lock size={19} /></span>
                  <span className="np-bento-index np-mono">04</span>
                </div>
                <h3>{L('诚实回执与工作台隔离', 'Honest Receipts & Workspace Isolation')}</h3>
                <p>
                  {L(
                    '明确区分网关「已发出」与终端「已送达」，绝不伪造送达结果。全程 TLS 加密传输，独立租期隔离，满期正文自动清理。',
                    'Clearly distinguishes carrier "Sent" from handset "Delivered" status, backed by TLS in transit and strict per-lease isolation.'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-receipt-pill">
                    <Check size={12} aria-hidden="true" />
                    <span>{L('已发出 Sent', 'Sent')}</span>
                  </span>
                  <span className="np-receipt-pill" data-state="delivered">
                    <CheckCheck size={12} aria-hidden="true" />
                    <span>{L('已送达 Delivered', 'Delivered')}</span>
                  </span>
                  <span className="np-mini-tag">{L('TLS 加密传输', 'TLS in Transit')}</span>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* Transparent Pricing Section */}
        <section className="np-section" id="pricing">
          <div className="np-container">
            <div className="np-section-head">
              <span className="np-section-kicker">{L('公开透明定价', 'TRANSPARENT USD PRICING')}</span>
              <h2 className="np-section-title">
                {L('按选定周期美元直付，无任何隐藏自动扣款', 'Direct USD term subscriptions. Zero hidden auto-charges.')}
              </h2>
              <p className="np-section-desc">
                {L(
                  '未登录即可完整对比全部 5 档订阅价格与能力，支持 30 / 90 / 180 / 365 天周期结算。到期享 7 天免费宽限期供手动续订。',
                  'Compare all 5 subscription tiers and capabilities without signing in. Choose 30, 90, 180, or 365 days with a 7-day free renewal grace period.'
                )}
              </p>
            </div>

            <div className="np-term-bar">
              <div className="np-term-tabs" role="tablist" aria-label={L('选择订阅周期', 'Select subscription duration')}>
                {TERM_OPTIONS.map((item, idx) => (
                  <button
                    key={item.days}
                    ref={el => { termTabRefs.current[idx] = el; }}
                    type="button"
                    role="tab"
                    aria-selected={termDays === item.days}
                    tabIndex={termDays === item.days ? 0 : -1}
                    data-active={termDays === item.days ? 'true' : 'false'}
                    className="np-term-tab np-nums"
                    onClick={() => setTermDays(item.days)}
                    onKeyDown={e => onTermKeyDown(e, idx)}
                  >
                    {L(`${item.days} 天`, `${item.days} Days`)}
                  </button>
                ))}
              </div>

              <div className="np-term-note">
                <ShieldCheck size={16} aria-hidden="true" />
                <span>{L('按期直付 · 无自动续费 · 美元（USD）明码标价', 'Direct term billing · No auto-renewal · Clear USD pricing')}</span>
              </div>
            </div>

            <div className="np-plans-grid">
              {/* Tier 1: Cloud Inbox */}
              <article className="np-glass np-plan-card">
                <div className="np-plan-top">
                  <div>
                    <h3 className="np-plan-name">{L('基础收件箱档', 'Cloud Inbox')}</h3>
                    <p className="np-plan-sub">{L('美区云端工作号码托管与入站业务通知收件箱', 'Dedicated US cloud number & inbound business message inbox')}</p>
                  </div>
                </div>

                <div className="np-price-row">
                  <span className="np-price-val np-mono">{formatUsd(activeTerm.inboxUsd)}</span>
                  <span className="np-price-unit np-nums">
                    USD / {L(`${activeTerm.days} 天`, `${activeTerm.days}d`)}
                  </span>
                  <span className="np-price-equiv np-mono">
                    {L(`约 ${formatUsd((activeTerm.inboxUsd * 30) / activeTerm.days)}/30天`, `~${formatUsd((activeTerm.inboxUsd * 30) / activeTerm.days)}/30d`)}
                  </span>
                </div>

                <ul className="np-plan-list">
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('独立美区云端工作号码，订阅期内专属托管', 'Dedicated US cloud work number hosted exclusively for your term')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('稳定接收订单、物流、供应商与平台业务通知', 'Reliable inbound business alerts, logistics, and customer notices')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('包含订阅期内清晰透明的标准入站消息配额', 'Includes transparent carrier inbound message allowance')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('到期后免费保留 7 天宽限期，支持手动续订原号', '7-day free grace period after expiry to manually renew the same number')}</span>
                  </li>
                  <li data-muted="true">
                    <X size={16} aria-hidden="true" />
                    <span>{L('不含主动外发回复短信（可随时升级至双向短信、彩信或语音档）', 'Outbound replies not included (upgrade anytime to Two-Way SMS, MMS, or Voice)')}</span>
                  </li>
                </ul>

                <div className="np-plan-cta">
                  <a
                    href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`NoonPing Cloud Inbox (${activeTerm.days}d)`)}`}
                    className="np-btn np-btn-ghost np-btn-lg"
                  >
                    <span>{L('申请开通基础收件箱档', 'Request Cloud Inbox Plan')}</span>
                  </a>
                </div>
              </article>

              {/* Tier 2: Two-Way Business SMS (Recommended) */}
              <article className="np-glass np-plan-card" data-featured="true">
                <div className="np-plan-top">
                  <div>
                    <h3 className="np-plan-name">{L('双向商务短信档', 'Two-Way Business SMS')}</h3>
                    <p className="np-plan-sub">{L('完整云端收件箱 + 美国本土号码双向商务对话', 'Full cloud inbox + real US two-way business SMS replies')}</p>
                  </div>
                  <span className="np-badge-rec">{L('推荐', 'Recommended')}</span>
                </div>

                <div className="np-price-row">
                  <span className="np-price-val np-mono">{formatUsd(activeTerm.twoWayUsd)}</span>
                  <span className="np-price-unit np-nums">
                    USD / {L(`${activeTerm.days} 天`, `${activeTerm.days}d`)}
                  </span>
                  <span className="np-price-equiv np-mono">
                    {L(`约 ${formatUsd((activeTerm.twoWayUsd * 30) / activeTerm.days)}/30天`, `~${formatUsd((activeTerm.twoWayUsd * 30) / activeTerm.days)}/30d`)}
                  </span>
                </div>

                <ul className="np-plan-list">
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('包含「基础收件箱档」全部能力与 55+ 美国商业区号挑选', 'Everything in Cloud Inbox plus 55+ US business city area codes')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('支持向美国本土号码发送与回复商务短信（客户、房东、物流、供应商）', 'Send & reply to US mobile/landline SMS (clients, landlords, couriers, vendors)')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('透明展示收发配额与诚实回执（已发出 / 已送达）', 'Clear carrier SMS quota display with honest Sent / Delivered receipts')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('可选开启 AI 中英商务摘要与地道美语回复草稿（本人确认后发送）', 'Optional AI bilingual summary & US English reply drafts (user-confirmed sending)')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('严格遵守 CTIA 规范与 STOP 退订合规，保障正规通道信誉', 'Built-in CTIA compliance & STOP opt-out protection for healthy deliverability')}</span>
                  </li>
                </ul>

                <div className="np-plan-cta">
                  <a
                    href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`NoonPing Two-Way Business SMS (${activeTerm.days}d)`)}`}
                    className="np-btn np-btn-primary np-btn-lg"
                  >
                    <span>{L('申请开通双向商务短信档', 'Request Two-Way SMS Plan')}</span>
                    <ArrowRight size={16} aria-hidden="true" />
                  </a>
                </div>
              </article>
            </div>

            {/* Full 5-Tier Transparent Matrix */}
            <div className="np-glass np-tier-matrix-wrap">
              <div className="np-tier-matrix-head">
                <div>
                  <h3>{L(`全部 5 档订阅方案总览（${activeTerm.days} 天 · USD）`, `All 5 Subscription Tiers (${activeTerm.days} Days · USD)`)}</h3>
                  <p>{L('含彩信图文、彩信语音与全功能云端 SIP 通话档，切换上方周期同步更新价格。', 'Includes MMS Photo, MMS Voice, and Full Cloud SIP Voice—synced live with the duration selector above.')}</p>
                </div>
                <a href="/claim/usimbox" className="np-btn np-btn-sky np-btn-sm" onClick={e => onSpaNav(e, '/claim/usimbox')}>
                  <span>{L('已有 USIMBox eSIM？$2/30天 云托管 →', 'Own a USIMBox eSIM? $2/30d Cloud Hosting →')}</span>
                </a>
              </div>

              <div className="np-matrix-scroll">
                <table className="np-tier-matrix">
                  <thead>
                    <tr>
                      <th scope="col">{L('套餐档位', 'Tier')}</th>
                      <th scope="col">{L('入站收信', 'Inbound')}</th>
                      <th scope="col">{L('双向发信', 'Two-Way')}</th>
                      <th scope="col">{L('彩信 MMS', 'MMS')}</th>
                      <th scope="col">{L('语音能力', 'Voice')}</th>
                      <th scope="col" className="np-col-num">{L(`${activeTerm.days} 天总价`, `${activeTerm.days}d Price`)}</th>
                      <th scope="col" className="np-col-num">{L('折合 /30天', 'Est. /30d')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allTiers.map(tier => (
                      <tr key={tier.name} data-featured={tier.featured ? 'true' : undefined}>
                        <td>
                          <strong>{tier.name}</strong>
                          {tier.featured && <span className="np-tier-tag">{L('主推', 'Popular')}</span>}
                        </td>
                        <td><span className="np-cap-yes" aria-label={L('支持', 'Included')}><Check size={14} aria-hidden="true" /></span></td>
                        <td>{tier.outbound ? <span className="np-cap-yes" aria-label={L('支持', 'Included')}><Check size={14} aria-hidden="true" /></span> : <span className="np-cap-no" aria-label={L('不含', 'Not included')}>—</span>}</td>
                        <td>{tier.mms ? <span className="np-cap-yes" aria-label={L('支持', 'Included')}><Check size={14} aria-hidden="true" /></span> : <span className="np-cap-no" aria-label={L('不含', 'Not included')}>—</span>}</td>
                        <td>
                          {tier.voice
                            ? <span className="np-cap-pill np-mono">{tier.voiceNote}</span>
                            : <span className="np-cap-no" aria-label={L('不含', 'Not included')}>—</span>}
                        </td>
                        <td className="np-col-num np-mono"><strong>{formatUsd(tier.price)} USD</strong></td>
                        <td className="np-col-num np-mono np-muted-cell">{formatUsd((tier.price * 30) / activeTerm.days)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="np-pricing-foot">
              <span className="np-coming-soon">
                {L(
                  `支持在线安全支付（美元 USD）以及企业/老客户人工或银行转账续费（联系 ${SUPPORT_EMAIL}）；符合条件的退款审核通过后 3–7 个工作日原路退回。`,
                  `Settled in USD via secure online payment or manual bank transfer renewal (${SUPPORT_EMAIL}); approved refunds return to the original payment method within 3–7 business days.`
                )}
              </span>
              {tg.supportUrl && (
                <a className="np-footer-mail" href={tg.supportUrl} target="_blank" rel="noreferrer" onClick={() => track('cta_click', { button: 'telegram', position: 'pricing' })}>
                  {L('5 人以上团队定制 / 申请演示，Telegram 联系商务 →', '5+ seats or team demo? Contact sales on Telegram →')}
                </a>
              )}
            </div>
          </div>
        </section>

        {/* Security, Privacy & Compliance */}
        <section className="np-section np-section--linen" id="security">
          <div className="np-container">
            <div className="np-section-head">
              <span className="np-section-kicker">{L('安全与合规', 'SECURITY & COMPLIANCE')}</span>
              <h2 className="np-section-title">
                {L('诚实透明的通信安全架构与反滥用底线', 'Honest messaging security & strict anti-abuse standards')}
              </h2>
              <p className="np-section-desc">
                {L(
                  '运营商传统 SMS 短信网络以明文通道运行，我们坚持诚实披露技术边界，并在传输链路、账号租期隔离与数据留存周期上执行严格保护。',
                  'We communicate technical boundaries honestly and enforce strict protections across transport security, per-lease isolation, data retention, and US carrier compliance.'
                )}
              </p>
            </div>

            <div className="np-trust-grid">
              <div className="np-glass np-trust-card">
                <span className="np-trust-num np-mono">01</span>
                <h3>{L('全程 TLS 加密传输', 'TLS Encryption in Transit')}</h3>
                <p>{L('客户端、官网与服务器之间所有通信均采用全程 TLS 加密传输，防止网络链路窃听与篡改。', 'All traffic between the NoonPing app, web services, and servers uses TLS Encryption in Transit.')}</p>
              </div>
              <div className="np-glass np-trust-card">
                <span className="np-trust-num np-mono">02</span>
                <h3>{L('独立租期与账号严格隔离', 'Strict Lease Isolation')}</h3>
                <p>{L('号码按租期边界与账号严格绑定隔离，新旧租户互不可见历史短信，号码换租绝不串信。', 'Messages are strictly scoped to your active lease and account. Reassigned numbers never expose prior history.')}</p>
              </div>
              <div className="np-glass np-trust-card">
                <span className="np-trust-num np-mono">03</span>
                <h3>{L('绝不出售数据 · 到期自动清理', 'Never Sold · Auto Cleanup')}</h3>
                <p>{L('绝不向第三方出售通信数据；短信正文满保留期自动清理销毁，最大限度减少数据留存。', 'We never sell communications data to third parties, and SMS message bodies are automatically purged after retention.')}</p>
              </div>
              <div className="np-glass np-trust-card">
                <span className="np-trust-num np-mono">04</span>
                <h3>{L('反垃圾短信与 CTIA 合规', 'CTIA & Anti-Spam Policy')}</h3>
                <p>{L('严禁诈骗、钓鱼与群发垃圾营销，严格遵循美国 CTIA 规范与 STOP 退订机制，违规即刻封停。', 'Zero tolerance for fraud, phishing, or spam. Full compliance with US CTIA rules and automatic STOP opt-out handling.')}</p>
              </div>
            </div>

            <div className="np-policy-links">
              <a href="/terms" className="np-btn np-btn-ghost np-btn-sm" onClick={e => onSpaNav(e, '/terms')}>
                {L('阅读《服务条款》', 'Terms of Service')}
              </a>
              <a href="/privacy" className="np-btn np-btn-ghost np-btn-sm" onClick={e => onSpaNav(e, '/privacy')}>
                {L('阅读《隐私政策》', 'Privacy Policy')}
              </a>
              <a href="/refund" className="np-btn np-btn-ghost np-btn-sm" onClick={e => onSpaNav(e, '/refund')}>
                {L('阅读《退款与争议政策》', 'Refund Policy')}
              </a>
            </div>
          </div>
        </section>

        {/* FAQ Accordion */}
        <section className="np-section" id="faq">
          <div className="np-container-narrow">
            <div className="np-section-head">
              <span className="np-section-kicker">{L('常见问题', 'FAQ')}</span>
              <h2 className="np-section-title">{L('下单前你可能关心的问题', 'Answers before you get started')}</h2>
            </div>

            <div className="np-faq-list">
              {faqs.map((item, idx) => {
                const isOpen = openFaq === idx;
                const panelId = `${baseId}-faq-${idx}`;
                return (
                  <div key={item.q} className="np-faq-item" data-open={isOpen ? 'true' : 'false'}>
                    <button
                      type="button"
                      className="np-faq-trigger"
                      aria-expanded={isOpen}
                      aria-controls={panelId}
                      onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                    >
                      <span>{item.q}</span>
                      <ChevronDown size={18} className="np-faq-chevron" aria-hidden="true" />
                    </button>
                    <div
                      id={panelId}
                      className="np-faq-collapse"
                      data-open={isOpen ? 'true' : 'false'}
                      aria-hidden={!isOpen}
                      inert={!isOpen ? true : undefined}
                    >
                      <div className="np-faq-panel">{item.a}</div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* Compliant Public Footer */}
      <footer className="np-footer">
        <div className="np-container">
          <div className="np-footer-top">
            <div className="np-footer-brand">
              <a href="/" className="np-brand" onClick={e => onSpaNav(e, '/')}>
                <span className="np-brand-mark" aria-hidden="true">
                  <BrandSymbol size={18} small />
                </span>
                <span><BrandWord /></span>
              </a>
              <p>
                {L(
                  '面向出海个人与跨境企业团队的美区云端工作号码与双向商务消息 SaaS 订阅平台（透明美元定价，无隐藏自动续费）。',
                  'Cloud US business number hosting and two-way messaging SaaS for cross-border professionals and teams (transparent USD pricing, no hidden auto-billing).'
                )}
              </p>
            </div>

            <nav className="np-footer-links" aria-label={L('页脚链接', 'Footer links')}>
              <a href="#pricing">{L('套餐定价', 'Pricing')}</a>
              <a href="/claim/usimbox" onClick={e => onSpaNav(e, '/claim/usimbox')}>{L('管理 USIMBox 托管', 'Manage USIMBox hosting')}</a>
              <a href="/team" onClick={e => onSpaNav(e, '/team')}>{L('官方团队工作台', 'Official Teams')}</a>
              <a href="/terms" onClick={e => onSpaNav(e, '/terms')}>{L('服务条款', 'Terms of Service')}</a>
              <a href="/privacy" onClick={e => onSpaNav(e, '/privacy')}>{L('隐私政策', 'Privacy Policy')}</a>
              <a href="/refund" onClick={e => onSpaNav(e, '/refund')}>{L('退款政策', 'Refund Policy')}</a>
              {tg.channelUrl && <a href={tg.channelUrl} target="_blank" rel="noreferrer" onClick={() => track('cta_click', { button: 'telegram', position: 'footer' })}>{L('Telegram 官方频道', 'Telegram channel')}</a>}
              {tg.supportUrl && <a href={tg.supportUrl} target="_blank" rel="noreferrer" onClick={() => track('cta_click', { button: 'telegram', position: 'footer' })}>{L('Telegram 商务客服', 'Telegram sales')}</a>}
              {tg.botUrl && <a href={tg.botUrl} target="_blank" rel="noreferrer" onClick={() => track('cta_click', { button: 'telegram', position: 'footer' })}>{L('官方助手 Bot', 'Official bot')}</a>}
            </nav>
          </div>

          <div className="np-footer-bottom">
            <span>© {new Date().getFullYear()} NoonPing (noonping.com). {L('保留所有权利。', 'All rights reserved.')}</span>
            <span>
              {L('客服与争议处理邮箱：', 'Support & billing: ')}
              <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
              {' · '}
              {L(SUPPORT_HOURS_ZH, SUPPORT_HOURS_EN)}
            </span>
          </div>
        </div>
      </footer>
      <TelegramFab />
    </div>
  );
}
