import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import qrcode from 'qrcode-generator';
import {
  ArrowRight,
  Check,
  CheckCheck,
  ChevronDown,
  Copy,
  Download,
  Lock,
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
import './noonping-public.css';

const NOONPING_APK_URL = '/download/android/NoonPing-latest.apk';
const SUPPORT_EMAIL = 'support@noonping.com';

type AppManifest = { version?: string; size?: number; notes?: string };
type TermDays = 30 | 90 | 180 | 365;

const TERM_OPTIONS: readonly {
  days: TermDays;
  receiveUsd: number;
  twoWayUsd: number;
}[] = [
  { days: 30, receiveUsd: 6.0, twoWayUsd: 8.0 },
  { days: 90, receiveUsd: 16.5, twoWayUsd: 22.5 },
  { days: 180, receiveUsd: 31.0, twoWayUsd: 43.0 },
  { days: 365, receiveUsd: 58.0, twoWayUsd: 82.0 },
];

function formatUsd(amount: number) {
  return `$${amount.toFixed(2)}`;
}

function onSpaNav(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(href, false, true);
}

function DownloadQr({ url }: { url: string }) {
  const { size, path } = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const count = qr.getModuleCount();
    let d = '';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (qr.isDark(row, col)) d += `M${col + 2} ${row + 2}h1v1h-1z`;
      }
    }
    return { size: count + 4, path: d };
  }, [url]);

  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={L('下载页二维码', 'Download page QR code')} shapeRendering="crispEdges">
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#060913" />
    </svg>
  );
}

export default function NoonPingHome() {
  useTitle(L('专属美国实体号码 · 实时收码与双向美语短信', 'Dedicated US Numbers · Instant Codes & Two-Way SMS'));

  const isIOS = typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent);
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [manifest, setManifest] = useState<AppManifest | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [termDays, setTermDays] = useState<TermDays>(30);
  const [openFaq, setOpenFaq] = useState<number>(0);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 14);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/download/android/latest.json', { cache: 'no-store', signal: controller.signal })
      .then(res => (res.ok ? res.json() : null))
      .then((data: AppManifest | null) => { if (data) setManifest(data); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const qrUrl = typeof window !== 'undefined' ? `${window.location.origin}/get` : 'https://noonping.com/get';
  const activeTerm = TERM_OPTIONS.find(t => t.days === termDays) ?? TERM_OPTIONS[0]!;
  const apkMeta = [
    manifest?.version ? `v${manifest.version}` : null,
    manifest?.size ? `${(manifest.size / (1024 * 1024)).toFixed(1)} MB` : null,
  ].filter(Boolean).join(' · ');

  const handleDownload = () => {
    setDownloading(true);
    window.location.assign(NOONPING_APK_URL);
    window.setTimeout(() => setDownloading(false), 2000);
  };

  const handleCopySampleOtp = async () => {
    try {
      if (navigator.clipboard) await navigator.clipboard.writeText('482916');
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
      q: L('会自动扣费或默认续订吗？', 'Will I be billed automatically or enrolled in a subscription?'),
      a: L(
        '绝不会。NoonPing 为一次性预付时长服务（支持自选 30 / 90 / 180 / 365 天），无任何未经授权的自动扣款或隐性续费。租期临近结束时，你可以自由决定是否手动续租。',
        'Never. NoonPing is a one-time prepaid service for your chosen duration (30, 90, 180, or 365 days) with no unauthorized auto-renewing charges. When a term approaches expiry, you decide whether to renew manually.'
      ),
    },
    {
      q: L('支持哪些付款方式？开通后多久可用？', 'Which payment methods are supported, and how fast is delivery?'),
      a: L(
        '客户端内支持 USDT 及国际银行卡（Visa / Mastercard，通过 Stripe 结算）一次性预付。订单支付确认后，系统即刻分配你选定的美国专属实体号码，可在 Android 客户端立即实时收发短信。',
        'We support one-time prepaid payments via USDT and international cards (Visa / Mastercard processed via Stripe) inside the app. Your chosen US number is provisioned immediately upon payment confirmation for real-time SMS.'
      ),
    },
    {
      q: L('租期到期忘记续租怎么办？', 'What happens if I forget to renew before expiry?'),
      a: L(
        '号码到期后享有 7 天保留宽限期，期间你可以随时手动续租同一号码（暂停收发期间发来的短信无法补收，建议到期前完成续租以免中断）。超过宽限期未续租的号码将被系统回收，并与原账号租期严格隔离，绝不串信。',
        'Expired numbers enter a 7-day grace period during which you can manually renew the same number (messages sent while paused cannot be recovered, so renewing early avoids gaps). After the grace period, the number is reclaimed and strictly isolated from prior account history.'
      ),
    },
    {
      q: L('通信隐私与数据安全如何保障？', 'How are my messaging privacy and data protected?'),
      a: L(
        '全站与客户端均采用全程 TLS 加密传输（TLS Encryption in Transit），采用独立租期与账号严格隔离机制（号码换租绝不串信），我们绝不向第三方出售通信数据，短信正文满保留期后自动清理销毁。若你按需开启可选 AI 中英短信副驾，系统会前置过滤疑似验证码且仅生成回复草稿，始终由你本人确认后再发送。',
        'All traffic uses TLS Encryption in Transit with strict per-lease account isolation so numbers never cross-deliver messages across renters. We never sell communications data to third parties, and SMS bodies are automatically purged after the retention period. If you opt in to the AI bilingual SMS copilot, suspected verification codes are pre-filtered and drafts are never sent automatically.'
      ),
    },
    {
      q: L('遇到账单疑问、通道异常或需要退款怎么联系？', 'How do I get support for billing questions, delivery issues, or refunds?'),
      a: L(
        `请直接发送邮件至 ${SUPPORT_EMAIL} 并附上注册邮箱与订单号。我们承诺工作日 24 小时内响应核实，详细规则请参阅《退款与争议政策》。`,
        `Email ${SUPPORT_EMAIL} with your account email and order reference. Our support team responds within 24 hours on business days. See our Refund Policy for full details.`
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
                href="/get"
                className="np-btn np-btn-primary np-btn-sm"
                onClick={e => onSpaNav(e, '/get')}
              >
                <Download size={15} aria-hidden="true" />
                <span className="np-header-cta-text">{L('下载 Android 客户端', 'Get Android App')}</span>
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
                href="/get"
                onClick={e => {
                  setMenuOpen(false);
                  onSpaNav(e, '/get');
                }}
              >
                {L('下载 Android 客户端', 'Download Android App')}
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
                  <span>{L('一次性预付美国实体号 · 无自动续费扣款', 'One-Time Prepaid US Physical Numbers · No Auto-Billing')}</span>
                </div>

                <h1 className="np-hero-title">
                  {L(
                    <>专属美国实体号码<br /><span className="np-hero-accent">实时收码与双向美语短信</span></>,
                    <>Dedicated US Numbers<br /><span className="np-hero-accent">Instant Codes &amp; Two-Way SMS</span></>
                  )}
                </h1>

                <p className="np-hero-sub">
                  {L(
                    '告别公用接码池。按 30 至 365 天一次性预付租用独享美国实体手机号，不仅稳定接收海外银行与平台验证码，更可直接双向回复房东、航司与客服，搭配可选中英短信副驾草稿。',
                    'Skip shared public pools. Rent a dedicated US physical mobile number on a transparent one-time prepaid term (30–365 days) for verification codes and real two-way SMS with landlords, banks, airlines, and support teams.'
                  )}
                </p>

                <div className="np-hero-cta">
                  {isIOS ? (
                    <div className="np-ios-banner">
                      <Smartphone size={18} aria-hidden="true" style={{ flexShrink: 0, marginTop: 2 }} />
                      <div>
                        <strong>{L('当前开放 Android 客户端', 'Android Client Available Now')}</strong>
                        <div>
                          {L(
                            'iPhone 版本正在规划中，欢迎先在桌面浏览器了解方案或使用 Android 设备安装体验。',
                            'iOS is not open yet. Explore our transparent plans here or install NoonPing on any Android device.'
                          )}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="np-btn np-btn-primary np-btn-lg"
                      onClick={handleDownload}
                      disabled={downloading}
                    >
                      <Download size={18} aria-hidden="true" />
                      {downloading ? L('正在开始下载…', 'Starting download…') : L('下载 Android App', 'Download Android App')}
                    </button>
                  )}

                  <a
                    href="/get"
                    className="np-btn np-btn-ghost np-btn-lg"
                    onClick={e => onSpaNav(e, '/get')}
                  >
                    {L('查看安装指引', 'Install Guide')}
                    <ArrowRight size={16} aria-hidden="true" />
                  </a>
                </div>

                <div className="np-apk-meta">
                  <span className="np-apk-pill np-mono">
                    {apkMeta || L('Android 8.0+ · 官方签名 APK', 'Android 8.0+ · Official APK')}
                  </span>
                  <span>{L('开通即刻分配号码 · 实时收发短信', 'Instant provisioning · Real-time SMS')}</span>
                </div>

                <div className="np-qr-card">
                  <div className="np-qr-box">
                    <DownloadQr url={qrUrl} />
                  </div>
                  <div className="np-qr-text">
                    <strong>{L('手机扫码下载客户端', 'Scan to Download on Android')}</strong>
                    <span>{L('使用 Android 手机相机扫码，直达官方下载页与邀请码绑定入口', 'Scan with your Android camera to open the official download & install guide')}</span>
                  </div>
                </div>
              </div>

              {/* Right: Pure-CSS Simulated Phone Preview Card */}
              <div className="np-phone-stage" aria-label={L('NoonPing 客户端界面示例', 'NoonPing app preview')}>
                <div className="np-phone">
                  <div className="np-phone-notch">
                    <span className="np-mono">9:41</span>
                    <span className="np-phone-pill" aria-hidden="true" />
                    <span className="np-mono">5G · TLS</span>
                  </div>

                  <div className="np-phone-header">
                    <div>
                      <div className="np-phone-num np-mono">+1 (267) 306-1344</div>
                      <div className="np-phone-loc">{L('宾夕法尼亚 · 费城 · 双向收发档', 'Philadelphia, PA · Two-Way SMS')}</div>
                    </div>
                    <span className="np-status-chip">
                      <span className="np-status-dot" aria-hidden="true" />
                      {L('专属租期中', 'Active Lease')}
                    </span>
                  </div>

                  {/* Verification Code Capsule */}
                  <div className="np-otp-card">
                    <div>
                      <div className="np-otp-label">
                        <ShieldCheck size={13} aria-hidden="true" />
                        <span>{L('最新验证码 · Bank Alert · 刚刚', 'Latest Code · Bank Alert · Just now')}</span>
                      </div>
                      <div className="np-otp-code np-mono">482916</div>
                    </div>
                    <button type="button" className="np-otp-copy" onClick={handleCopySampleOtp}>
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
                        <span>{L('前置过滤疑似验证码 · 仅生成草稿由本人确认发送', 'Pre-filters verification codes · Review before sending')}</span>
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
                <h3>{L('独立租期专属美国号', 'Dedicated US Physical Numbers')}</h3>
                <p>
                  {L(
                    '非万人公用接码池，选定号码在你的租期内完全独享使用。支持 55+ 美国热门城市区号挑选（纽约、洛杉矶、费城、旧金山、芝加哥等），开通即刻交付。',
                    'Never a shared public SMS pool. Your number belongs exclusively to your lease term, with 55+ popular US city area codes (New York, Los Angeles, Philadelphia, San Francisco, Chicago, and more).'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('55+ 美国区号', '55+ US Area Codes')}</span>
                  <span className="np-mini-tag">{L('租期内独享', 'Exclusive Lease')}</span>
                </div>
              </article>

              <article className="np-glass np-bento-card">
                <span className="np-icon-badge" aria-hidden="true"><MessageSquare size={20} /></span>
                <h3>{L('双向真实短信收发', 'Real Two-Way SMS Messaging')}</h3>
                <p>
                  {L(
                    '不仅能稳定接收海外银行、航司及各类平台的验证码与通知，升级双向收发档后即可直接回复美国房东、客服、物流与商业伙伴，一站完成对话。',
                    'Receive bank alerts, airline updates, and platform verification codes reliably — and upgrade to Two-Way SMS to reply directly to US landlords, customer support, couriers, and business contacts.'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('验证码 + 通知', 'Codes & Alerts')}</span>
                  <span className="np-mini-tag">{L('美国本土双向回复', 'US Two-Way Replies')}</span>
                </div>
              </article>

              <article className="np-glass np-bento-card">
                <span className="np-icon-badge" aria-hidden="true"><Sparkles size={20} /></span>
                <h3>{L('跨语种短信副驾（可选）', 'Optional Bilingual SMS Copilot')}</h3>
                <p>
                  {L(
                    '可选开启 AI 中英短信摘要与地道美语回复草稿：收到长串美式英语短信一键提炼关键日期与金额，输入中文意图即可生成地道美式短信草稿（前置过滤疑似验证码，仅生成草稿由本人确认发送，绝不自动代发）。',
                    'Opt in to AI Chinese-English summaries and idiomatic US English reply drafts: extract key dates and amounts from long English texts and draft natural replies from Chinese notes (pre-filters suspected verification codes; drafts require your confirmation and are never auto-sent).'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('前置过滤疑似验证码', 'Pre-Filters Codes')}</span>
                  <span className="np-mini-tag">{L('仅生成草稿不代发', 'Draft-Only Confirmation')}</span>
                </div>
              </article>

              <article className="np-glass np-bento-card">
                <span className="np-icon-badge" aria-hidden="true"><Lock size={20} /></span>
                <h3>{L('诚实回执与隐私隔离', 'Honest Receipts & Privacy Isolation')}</h3>
                <p>
                  {L(
                    '清晰区分网关「已发出」与终端「已送达」状态，绝不伪造送达结果。全程 TLS 加密传输，独立租期与账号严格隔离，号码换租绝不串信，满保留期自动清理销毁。',
                    'Clearly distinguishes carrier "Sent" from handset "Delivered" receipts. Protected with TLS Encryption in Transit and strict per-lease account isolation so numbers never cross-deliver across renters, with automatic retention cleanup.'
                  )}
                </p>
                <div className="np-tag-row">
                  <span className="np-mini-tag">{L('全程 TLS 加密传输', 'TLS in Transit')}</span>
                  <span className="np-mini-tag">{L('租期严格隔离', 'Strict Lease Isolation')}</span>
                </div>
              </article>
            </div>
          </div>
        </section>

        {/* Transparent Pricing Section (Stripe Underwriting Core) */}
        <section className="np-section" id="pricing">
          <div className="np-container">
            <div className="np-section-head">
              <span className="np-section-kicker">{L('透明定价', 'TRANSPARENT PRICING')}</span>
              <h2 className="np-section-title">
                {L('按选定租期一次性预付，绝无暗扣订阅', 'One-time prepaid pricing. Zero recurring auto-charges.')}
              </h2>
              <p className="np-section-desc">
                {L(
                  '自由选择 30 / 90 / 180 / 365 天预付时长，支持 USDT 与国际银行卡付款。开通即刻分配号码，到期享 7 天保留宽限期供手动续租。',
                  'Choose 30, 90, 180, or 365 days prepaid with USDT or international cards. Numbers activate immediately upon payment and include a 7-day grace period for manual renewal.'
                )}
              </p>
            </div>

            <div className="np-term-bar">
              <div className="np-term-tabs" role="tablist" aria-label={L('选择预付时长', 'Select prepaid duration')}>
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
                <span>{L('一次性预付 · 无自动续费 · 美元明码标价', 'One-time prepaid · No auto-renewal · Clear USD pricing')}</span>
              </div>
            </div>

            <div className="np-plans-grid">
              {/* Tier 1: Receive Only */}
              <article className="np-glass np-plan-card">
                <div className="np-plan-top">
                  <div>
                    <h3 className="np-plan-name">{L('只收码档', 'Receive Only')}</h3>
                    <p className="np-plan-sub">{L('专注接收美国验证码与各类入站通知短信', 'Dedicated US number for verification codes & inbound alerts')}</p>
                  </div>
                </div>

                <div className="np-price-row">
                  <span className="np-price-val np-mono">{formatUsd(activeTerm.receiveUsd)}</span>
                  <span className="np-price-unit np-nums">
                    / {L(`${activeTerm.days} 天一次性预付`, `${activeTerm.days}d one-time`)}
                  </span>
                  <span className="np-price-equiv np-mono">
                    {L(`约 ${formatUsd((activeTerm.receiveUsd * 30) / activeTerm.days)}/30天`, `~${formatUsd((activeTerm.receiveUsd * 30) / activeTerm.days)}/30d`)}
                  </span>
                </div>

                <ul className="np-plan-list">
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('专属美国实体手机号，租期内个人独享', 'Dedicated US physical number exclusively yours for the term')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('稳定接收美国银行、航司及平台验证码与入站通知', 'Reliable inbound SMS for verification codes and service notifications')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('包含租期内清晰透明的运营商标准入站短信额度', 'Includes clear carrier inbound SMS allowance for the full term')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('到期后免费保留 7 天宽限期，支持手动续租原号', '7-day grace period after expiry to manually renew the same number')}</span>
                  </li>
                  <li data-muted="true">
                    <X size={16} aria-hidden="true" />
                    <span>{L('不含主动外发回复短信能力（可随时按需升级至双向短信、彩信或全能通话档）', 'Outbound replies not included (upgrade anytime to Two-Way SMS, MMS, MMS Voice, or Voice Call)')}</span>
                  </li>
                </ul>

                <div className="np-plan-cta">
                  <a href="/get" className="np-btn np-btn-ghost np-btn-lg" onClick={e => onSpaNav(e, '/get')}>
                    {L('下载 App 选号开通', 'Download App to Get Started')}
                  </a>
                </div>
              </article>

              {/* Tier 2: Two-Way SMS (Recommended) */}
              <article className="np-glass np-plan-card" data-featured="true">
                <div className="np-plan-top">
                  <div>
                    <h3 className="np-plan-name">{L('双向收发档', 'Two-Way SMS')}</h3>
                    <p className="np-plan-sub">{L('完整入站收码 + 美国本土号码双向收发短信', 'Full inbound verification + real US two-way SMS replies')}</p>
                  </div>
                  <span className="np-badge-rec">{L('推荐', 'Recommended')}</span>
                </div>

                <div className="np-price-row">
                  <span className="np-price-val np-mono">{formatUsd(activeTerm.twoWayUsd)}</span>
                  <span className="np-price-unit np-nums">
                    / {L(`${activeTerm.days} 天一次性预付`, `${activeTerm.days}d one-time`)}
                  </span>
                  <span className="np-price-equiv np-mono">
                    {L(`约 ${formatUsd((activeTerm.twoWayUsd * 30) / activeTerm.days)}/30天`, `~${formatUsd((activeTerm.twoWayUsd * 30) / activeTerm.days)}/30d`)}
                  </span>
                </div>

                <ul className="np-plan-list">
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('包含「只收码档」全部能力与 55+ 美国热门区号挑选', 'Everything in Receive Only plus 55+ US city area codes')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('支持向美国本土号码发送与回复短信（房东、银行、物流、客服）', 'Send & reply to US mobile/landline SMS (landlords, banks, couriers, support)')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('App 内明示运营商收发额度与诚实回执（已发出 / 已送达）', 'Clear carrier SMS quota display with honest Sent / Delivered receipts')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('可选开启 AI 中英短信摘要与地道美语回复草稿（本人确认后发送）', 'Optional AI bilingual summary & US English reply drafts (user-confirmed sending)')}</span>
                  </li>
                  <li>
                    <Check size={16} aria-hidden="true" />
                    <span>{L('严格遵守 CTIA 规范与 STOP 退订合规，保障正规通道信誉', 'Built-in CTIA compliance & STOP opt-out protection for healthy deliverability')}</span>
                  </li>
                </ul>

                <div className="np-plan-cta">
                  <a href="/get" className="np-btn np-btn-primary np-btn-lg" onClick={e => onSpaNav(e, '/get')}>
                    {L('下载 App 开通双向收发档', 'Download App for Two-Way SMS')}
                    <ArrowRight size={16} aria-hidden="true" />
                  </a>
                </div>
              </article>
            </div>

            <div className="np-pricing-foot">
              <span>
                {L(
                  '说明：以上为标准参考价，具体所选城市区号与租期的实时最终金额将在 App 支付确认页完整展示后再由你确认付款。支持 USDT 及 Visa / Mastercard 国际银行卡。',
                  'Note: Standard reference pricing shown above. Exact final amount for your chosen area code and term is displayed upfront in the app prior to one-time payment via USDT or Visa / Mastercard.'
                )}
              </span>
              <span className="np-coming-soon">
                {L(
                  '已开放 5 档能力：只收码 · 双向短信 · 彩信图文（MMS）· 彩信语音 · 全能通话（含 App 原生 SIP 接打电话与二维码配网）',
                  '5 tiers now live: Receive Only · Two-Way SMS · MMS Photo · MMS Voice · Full Voice Call (with native in-app SIP & QR provisioning)'
                )}
              </span>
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
                  '一次性预付时长美国专属实体号码租用与双向短信收发服务（无未经授权的自动扣款续费）。',
                  'One-time prepaid dedicated US physical number rental and two-way SMS service with no unauthorized auto-renewing charges.'
                )}
              </p>
            </div>

            <nav className="np-footer-links" aria-label={L('页脚链接', 'Footer links')}>
              <a href="/get" onClick={e => onSpaNav(e, '/get')}>{L('下载客户端', 'Download App')}</a>
              <a href="/terms" onClick={e => onSpaNav(e, '/terms')}>{L('服务条款', 'Terms of Service')}</a>
              <a href="/privacy" onClick={e => onSpaNav(e, '/privacy')}>{L('隐私政策', 'Privacy Policy')}</a>
              <a href="/refund" onClick={e => onSpaNav(e, '/refund')}>{L('退款政策', 'Refund Policy')}</a>
            </nav>
          </div>

          <div className="np-footer-bottom">
            <span>© {new Date().getFullYear()} NoonPing. {L('保留所有权利。', 'All rights reserved.')}</span>
            <span>
              {L('客服与争议处理邮箱：', 'Support & billing inquiries: ')}
              <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
