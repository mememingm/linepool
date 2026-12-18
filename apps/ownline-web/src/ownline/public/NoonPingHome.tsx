import { useEffect, useState, type MouseEvent } from 'react';
import {
  ArrowRight,
  Check,
  CheckCheck,
  ChevronDown,
  Copy,
  Lock,
  Mail,
  Menu,
  MessageSquare,
  ShieldCheck,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import { BrandSymbol, BrandWord } from '../BrandMark';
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
  const [copiedCode, setCopiedCode] = useState(false);
  const [termDays, setTermDays] = useState<TermDays>(30);
  const [openFaq, setOpenFaq] = useState<number>(0);
  const tg = useTelegramLinks();

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 14);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  const activeTerm = TERM_OPTIONS.find(t => t.days === termDays) ?? TERM_OPTIONS[0]!;

  const handleCopySampleRef = async () => {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText('US-84921');
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    }
  };

  const navLinks = [
    { href: '#features', label: L('核心能力', 'Features') },
    { href: '#pricing', label: L('透明定价', 'Pricing') },
    { href: '#security', label: L('安全与隐私', 'Security & Privacy') },
    { href: '#faq', label: L('常见问题', 'FAQ') },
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

  return (
    <div className="np-page">
      <div className="np-sky-clouds" aria-hidden="true" />

      {/* Sticky Navigation */}
      <header className="np-header" data-scrolled={scrolled ? 'true' : 'false'}>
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
                <a key={item.href} href={item.href}>{item.label}</a>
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

              <a
                href="#pricing"
                className="np-btn np-btn-primary np-btn-sm"
              >
                <span className="np-header-cta-text">{L('查看套餐定价', 'View Pricing')}</span>
              </a>

              <button
                type="button"
                className="np-menu-toggle"
                aria-expanded={menuOpen}
                aria-label={menuOpen ? L('关闭菜单', 'Close menu') : L('打开菜单', 'Open menu')}
                onClick={() => setMenuOpen(open => !open)}
              >
                {menuOpen ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
              </button>
            </div>
          </div>

          {menuOpen && (
            <nav className="np-mobile-drawer" aria-label={L('移动端导航', 'Mobile navigation')}>
              {navLinks.map(item => (
                <a key={item.href} href={item.href} onClick={() => setMenuOpen(false)}>
                  {item.label}
                </a>
              ))}
              <a
                href="#pricing"
                onClick={() => setMenuOpen(false)}
              >
                {L('查看套餐定价', 'View Pricing')}
              </a>
            </nav>
          )}
        </div>
      </header>

      <main>
        {/* Hero Section */}
        <section className="np-hero">
          <div className="np-container">
            <div className="np-hero-grid">
              <div>
                <div className="np-eyebrow">
                  <span className="np-eyebrow-dot" aria-hidden="true" />
                  <span>{L('出海个人与企业 · 美区云端工作号码 SaaS 订阅 · 无隐藏自动扣款', 'Cloud US Business Numbers SaaS · Transparent USD Plans · No Auto-Billing')}</span>
                </div>

                <h1 className="np-hero-title">
                  {L(
                    <>美区云端工作号码<br /><span className="np-hero-accent">双向商务消息与团队协作台</span></>,
                    <>Cloud US Business Numbers<br /><span className="np-hero-accent">Two-Way Messaging Workspace</span></>
                  )}
                </h1>

                <p className="np-hero-sub">
                  {L(
                    '为出海个人、跨境电商与分布式团队提供长期托管的美区工作号码（30–365 天透明美元订阅），集中接收重要业务通知，支持与美国房东、客户、航司与供应商双向美语短信对话，并配备可选中英商务回复副驾。',
                    'Dedicated US cloud business numbers hosted on transparent 30–365 day USD plans for global founders and teams — manage incoming business alerts, exchange two-way SMS with US clients, landlords, and vendors, and draft replies with our optional bilingual assistant.'
                  )}
                </p>

                <div className="np-hero-cta">
                  <a href="#pricing" className="np-btn np-btn-primary np-btn-lg">
                    {L('查看全部 USD 套餐定价', 'View Full USD Pricing')}
                    <ArrowRight size={16} aria-hidden="true" />
                  </a>

                  <a
                    href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent('NoonPing Workspace Inquiry')}`}
                    className="np-btn np-btn-ghost np-btn-lg"
                  >
                    <Mail size={16} aria-hidden="true" />
                    {L('联系开通与团队咨询', 'Contact Sales & Support')}
                  </a>
                </div>

                <div className="np-apk-meta">
                  <span className="np-apk-pill np-mono">
                    {L('USD 透明标价 · 3–7 个工作日原路退款保障', 'USD Pricing · 3–7 Business Day Refund Policy')}
                  </span>
                  <span>{L('移动客户端官方应用商店上架审核筹备中 · 团队工作台支持网页登录', 'Official app store listings in preparation · Team workspace available on web')}</span>
                </div>
              </div>

              {/* Right: Pure-CSS Simulated Workspace Preview Card */}
              <div className="np-phone-stage" aria-label={L('NoonPing 消息工作台界面示例', 'NoonPing workspace preview')}>
                <div className="np-phone">
                  <div className="np-phone-notch">
                    <span className="np-mono">9:41</span>
                    <span className="np-phone-pill" aria-hidden="true" />
                    <span className="np-mono">5G · TLS</span>
                  </div>

                  <div className="np-phone-header">
                    <div>
                      <div className="np-phone-num np-mono">+1 (267) 306-1344</div>
                      <div className="np-phone-loc">{L('宾夕法尼亚 · 费城 · 双向商务短信档', 'Philadelphia, PA · Two-Way Business SMS')}</div>
                    </div>
                    <span className="np-status-chip">
                      <span className="np-status-dot" aria-hidden="true" />
                      {L('云端托管中', 'Hosted Active')}
                    </span>
                  </div>

                  {/* Business Notification Capsule */}
                  <div className="np-otp-card">
                    <div>
                      <div className="np-otp-label">
                        <ShieldCheck size={13} aria-hidden="true" />
                        <span>{L('业务物流通知 · UPS Dispatch · 刚刚', 'Shipment Alert · UPS Dispatch · Just now')}</span>
                      </div>
                      <div className="np-otp-code np-mono">US-84921</div>
                    </div>
                    <button type="button" className="np-otp-copy" onClick={handleCopySampleRef}>
                      {copiedCode ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
                      {copiedCode ? L('已复制', 'Copied') : L('复制', 'Copy')}
                    </button>
                  </div>

                  {/* Two-Way Thread + Optional AI Copilot Preview */}
                  <div className="np-thread">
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
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                          <Sparkles size={13} aria-hidden="true" />
                          {L('可选中英短信副驾 · 要点提炼', 'Optional Bilingual Copilot · Summary')}
                        </span>
                        <span>{L('草稿模式', 'Draft Only')}</span>
                      </div>
                      <div className="np-copilot-summary">
                        {L(
                          '要点：Apt 4B 租约附件已就绪；需确认 10 月 14 日入住，并在周五 17:00 前支付 $1,450 押金。',
                          'Key details: Apt 4B addendum ready; confirm Oct 14 move-in and $1,450 deposit due Friday 5 PM.'
                        )}
                      </div>
                      <div className="np-copilot-draft">
                        {L('建议美语回复草稿：', 'Suggested US English draft: ')}
                        &ldquo;Thanks! Oct 14 works for move-in, and I&apos;ll send the $1,450 deposit before Friday at 5 PM.&rdquo;
                      </div>
                      <div className="np-copilot-foot">
                        <span>{L('自动过滤敏感信息 · 仅生成草稿由本人确认发送', 'Filters sensitive data · Review before sending')}</span>
                      </div>
                    </div>

                    <div className="np-bubble-out">
                      Thanks! Oct 14 works for move-in, and I&apos;ll send the $1,450 deposit before Friday at 5 PM.
                    </div>

                    <div className="np-receipts" aria-label={L('回执状态示例', 'Delivery receipt status')}>
                      <span className="np-receipt-pill">
                        <Check size={12} aria-hidden="true" />
                        {L('已发出', 'Sent')}
                      </span>
                      <span className="np-receipt-pill" data-state="delivered">
                        <CheckCheck size={12} aria-hidden="true" />
                        {L('已送达', 'Delivered')}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* Bento 4-Card Core Capabilities */}
        <section className="np-section" id="features">
          <div className="np-container">
            <div className="np-section-head">
              <span className="np-section-kicker">{L('核心能力', 'CORE CAPABILITIES')}</span>
              <h2 className="np-section-title">
                {L('围绕真实跨国通信场景设计的四大基础能力', 'Four foundational capabilities built for real US messaging')}
              </h2>
              <p className="np-section-desc">
                {L(
                  '拒绝模糊宣传与共享号池风险。每一条短信的归属、回执状态与隐私边界都清晰透明。',
                  'No shared public pool noise or vague claims. Clear ownership, honest delivery receipts, and strict lease boundaries.'
                )}
              </p>
            </div>

            <div className="np-bento">
              <article className="np-glass np-bento-card">
                <span className="np-icon-badge" aria-hidden="true"><Smartphone size={20} /></span>
                <h3>{L('长期托管美区云端工作号码', 'Dedicated US Cloud Business Numbers')}</h3>
                <p>
                  {L(
                    '每个号码在您的订阅周期内独立托管，不与他人共享。支持 55+ 美国主要商业城市区号挑选（纽约、洛杉矶、费城、旧金山、芝加哥等），付款后即时开通。',
                    'Each number is hosted exclusively for your workspace throughout your subscription, with 55+ major US business city area codes (New York, Los Angeles, Philadelphia, San Francisco, Chicago, and more).'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('55+ 美国商业区号', '55+ US Area Codes')}</span>
                  <span className="np-mini-tag">{L('订阅期独立托管', 'Dedicated Hosting')}</span>
                </div>
              </article>

              <article className="np-glass np-bento-card">
                <span className="np-icon-badge" aria-hidden="true"><MessageSquare size={20} /></span>
                <h3>{L('双向真实商务短信与团队协作', 'Two-Way Business SMS & Team Workflow')}</h3>
                <p>
                  {L(
                    '集中接收跨境业务通知、物流与账单提醒，升级双向商务短信档后可直接回复美国客户、房东、航司与供应商，支持团队多成员协同管理。',
                    'Centralize order updates, logistics alerts, and vendor notices — and upgrade to Two-Way Business SMS to reply directly to US clients, landlords, airlines, and partners with team workspace support.'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('跨境业务通知', 'Business Alerts')}</span>
                  <span className="np-mini-tag">{L('美国本土双向对话', 'US Two-Way Replies')}</span>
                </div>
              </article>

              <article className="np-glass np-bento-card">
                <span className="np-icon-badge" aria-hidden="true"><Sparkles size={20} /></span>
                <h3>{L('跨语种商务消息副驾（可选）', 'Optional Bilingual Business Copilot')}</h3>
                <p>
                  {L(
                    '可选开启 AI 中英商务消息摘要与地道美语回复草稿：收到长串英文客户沟通一键提炼日期与报价要点，输入中文意图生成专业美语回复草稿（自动过滤敏感信息，仅生成草稿由本人确认发送）。',
                    'Opt in to AI Chinese-English summaries and idiomatic US English business reply drafts: extract dates and quotes from long threads and draft natural replies from Chinese notes (sensitive content filtered; manual confirmation required).'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('敏感信息自动过滤', 'Privacy Filtering')}</span>
                  <span className="np-mini-tag">{L('仅生成草稿不代发', 'Draft-Only Confirmation')}</span>
                </div>
              </article>

              <article className="np-glass np-bento-card">
                <span className="np-icon-badge" aria-hidden="true"><Lock size={20} /></span>
                <h3>{L('诚实回执与工作台隔离', 'Honest Receipts & Workspace Isolation')}</h3>
                <p>
                  {L(
                    '清晰区分网关「已发出」与终端「已送达」状态，绝不伪造送达结果。全程 TLS 加密传输，不同工作台数据严格隔离，消息正文满保留期自动清理。',
                    'Clearly distinguishes carrier "Sent" from handset "Delivered" receipts. Protected with TLS Encryption in Transit and strict per-workspace isolation with automatic retention cleanup.'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('全程 TLS 加密传输', 'TLS in Transit')}</span>
                  <span className="np-mini-tag">{L('工作台严格隔离', 'Strict Isolation')}</span>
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
                {L('按选定周期美元直付订阅，无任何隐藏自动扣款', 'Direct USD term subscriptions. Zero hidden auto-charges.')}
              </h2>
              <p className="np-section-desc">
                {L(
                  '未登录即可完整查看全部 5 档订阅价格与权益，支持 30 / 90 / 180 / 365 天周期在线安全支付（亦支持企业与老客户人工/银行转账续费）。到期享 7 天免费宽限期供手动续订。',
                  'Full USD pricing and features for all 5 tiers visible without sign-in. Choose 30, 90, 180, or 365 days via secure online payment or manual bank transfer renewal, with a 7-day grace period.'
                )}
              </p>
            </div>

            <div className="np-term-bar">
              <div className="np-term-tabs" role="tablist" aria-label={L('选择订阅周期', 'Select subscription duration')}>
                {TERM_OPTIONS.map(item => (
                  <button
                    key={item.days}
                    type="button"
                    role="tab"
                    aria-selected={termDays === item.days}
                    data-active={termDays === item.days ? 'true' : 'false'}
                    className="np-term-tab np-nums"
                    onClick={() => setTermDays(item.days)}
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
                  <span className="np-price-val np-mono">{formatUsd(activeTerm.inboxUsd)} USD</span>
                  <span className="np-price-unit np-nums">
                    / {L(`${activeTerm.days} 天套餐`, `${activeTerm.days}d plan`)}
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
                    <span>{L('包含订阅期内清晰透明的标准入站消息配额', 'Includes transparent monthly carrier inbound message allowance')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('到期后免费保留 7 天宽限期，支持手动续订原号', '7-day free grace period after expiry to manually renew the same number')}</span>
                  </li>
                  <li data-muted="true">
                    <X size={16} aria-hidden="true" />
                    <span>{L('不含主动外发回复短信能力（可随时升级至双向商务短信、彩信或云端通话档）', 'Outbound replies not included (upgrade anytime to Two-Way SMS, MMS, or Voice)')}</span>
                  </li>
                </ul>

                <div className="np-plan-cta">
                  <a
                    href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent(`NoonPing Cloud Inbox (${activeTerm.days}d)`)}`}
                    className="np-btn np-btn-ghost np-btn-lg"
                  >
                    {L('申请开通基础收件箱档', 'Request Cloud Inbox Plan')}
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
                  <span className="np-price-val np-mono">{formatUsd(activeTerm.twoWayUsd)} USD</span>
                  <span className="np-price-unit np-nums">
                    / {L(`${activeTerm.days} 天套餐`, `${activeTerm.days}d plan`)}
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
                    {L('申请开通双向商务短信档', 'Request Two-Way SMS Plan')}
                    <ArrowRight size={16} aria-hidden="true" />
                  </a>
                </div>
              </article>
            </div>

            <div className="np-pricing-foot">
              <span>
                {L(
                  `全部 5 档公开参考价（${activeTerm.days} 天，美元 USD）：基础收件箱 ${formatUsd(activeTerm.inboxUsd)} · 双向商务短信 ${formatUsd(activeTerm.twoWayUsd)} · 彩信图文 MMS ${formatUsd(activeTerm.mmsUsd)} · 彩信语音 MMS Voice ${formatUsd(activeTerm.mmsVoiceUsd)} · 全功能云端通话 Voice ${formatUsd(activeTerm.voiceUsd)}。`,
                  `All 5 transparent tiers (${activeTerm.days} days, USD): Cloud Inbox ${formatUsd(activeTerm.inboxUsd)} · Two-Way SMS ${formatUsd(activeTerm.twoWayUsd)} · MMS Photo ${formatUsd(activeTerm.mmsUsd)} · MMS Voice ${formatUsd(activeTerm.mmsVoiceUsd)} · Full Cloud Voice ${formatUsd(activeTerm.voiceUsd)}.`
                )}
              </span>
              <span className="np-coming-soon">
                {L(
                  `支持在线安全支付（美元 USD）以及企业/老客户人工或银行转账续费（联系 ${SUPPORT_EMAIL}）；符合条件的退款审核通过后 3–7 个工作日原路退回。`,
                  `Settled in USD via secure online payment or manual bank transfer renewal (${SUPPORT_EMAIL}); approved refunds return to the original payment method within 3–7 business days.`
                )}
              </span>
              {tg.supportUrl && <span>
                <a href={tg.supportUrl} target="_blank" rel="noreferrer" onClick={() => track('cta_click', { button: 'telegram', position: 'pricing' })}>
                  {L('5 人以上团队定制 / 申请演示，Telegram 联系商务 →', '5+ seats or team demo? Contact sales on Telegram →')}
                </a>
              </span>}
            </div>
          </div>
        </section>

        {/* Security, Privacy & Compliance */}
        <section className="np-section" id="security">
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
                <h3>{L('全程 TLS 加密传输', 'TLS Encryption in Transit')}</h3>
                <p>{L('客户端、官网与服务器之间所有通信均采用全程 TLS 加密传输，防止网络链路窃听与篡改。', 'All traffic between the NoonPing app, web services, and servers uses TLS Encryption in Transit.')}</p>
              </div>
              <div className="np-glass np-trust-card">
                <h3>{L('独立租期与账号严格隔离', 'Strict Lease Isolation')}</h3>
                <p>{L('号码按租期边界与账号严格绑定隔离，新旧租户互不可见历史短信，号码换租绝不串信。', 'Messages are strictly scoped to your active lease and account. Reassigned numbers never expose prior history.')}</p>
              </div>
              <div className="np-glass np-trust-card">
                <h3>{L('绝不出售数据 · 到期自动清理', 'Never Sold · Auto Cleanup')}</h3>
                <p>{L('绝不向第三方出售通信数据；短信正文满保留期自动清理销毁，最大限度减少数据留存。', 'We never sell communications data to third parties, and SMS message bodies are automatically purged after retention.')}</p>
              </div>
              <div className="np-glass np-trust-card">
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
                return (
                  <div key={item.q} className="np-faq-item" data-open={isOpen ? 'true' : 'false'}>
                    <button
                      type="button"
                      className="np-faq-trigger"
                      aria-expanded={isOpen}
                      onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                    >
                      <span>{item.q}</span>
                      <ChevronDown size={18} className="np-faq-chevron" aria-hidden="true" />
                    </button>
                    {isOpen && <div className="np-faq-panel">{item.a}</div>}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      </main>

      {/* Compliant Public Footer (public links only) */}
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
