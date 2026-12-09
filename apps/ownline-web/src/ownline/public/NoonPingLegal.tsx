import { type MouseEvent } from 'react';
import { ArrowLeft, Download, Mail } from 'lucide-react';
import { BrandSymbol, BrandWord } from '../BrandMark';
import { L, LANG, setLang } from '../i18n';
import { useTitle } from '../ui';
import { navigate } from '../../app/router';
import './noonping-public.css';

export type NoonPingLegalPage = 'terms' | 'privacy' | 'refund';

const SUPPORT_EMAIL = 'support@noonping.com';
const UPDATED_DATE = '2026-12-07';

function onSpaNav(event: MouseEvent<HTMLAnchorElement>, href: string) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(href, false, true);
}

const PAGE_TITLES: Record<NoonPingLegalPage, { zh: string; en: string }> = {
  terms: { zh: '服务条款', en: 'Terms of Service' },
  privacy: { zh: '隐私政策', en: 'Privacy Policy' },
  refund: { zh: '退款与争议政策', en: 'Refund & Dispute Policy' },
};

export default function NoonPingLegal({ page }: { page: NoonPingLegalPage }) {
  const currentTitle = PAGE_TITLES[page];
  useTitle(L(currentTitle.zh, currentTitle.en));

  const tabs: { key: NoonPingLegalPage; href: string; label: string }[] = [
    { key: 'terms', href: '/terms', label: L('服务条款 Terms of Service', 'Terms of Service') },
    { key: 'privacy', href: '/privacy', label: L('隐私政策 Privacy Policy', 'Privacy Policy') },
    { key: 'refund', href: '/refund', label: L('退款与争议政策 Refund Policy', 'Refund & Dispute Policy') },
  ];

  return (
    <div className="np-page">
      <div className="np-sky-clouds" aria-hidden="true" />

      <header className="np-header" data-scrolled="true">
        <div className="np-container">
          <div className="np-header-inner">
            <a href="/" className="np-brand" onClick={e => onSpaNav(e, '/')}>
              <span className="np-brand-mark" aria-hidden="true">
                <BrandSymbol size={20} small />
              </span>
              <span><BrandWord /></span>
            </a>

            <div className="np-header-actions">
              <a href="/" className="np-btn np-btn-ghost np-btn-sm" onClick={e => onSpaNav(e, '/')}>
                <ArrowLeft size={14} aria-hidden="true" />
                {L('返回首页', 'Back to Home')}
              </a>

              <button
                type="button"
                className="np-lang-btn"
                onClick={() => setLang(LANG === 'zh' ? 'en' : 'zh')}
                aria-label={LANG === 'zh' ? 'Switch to English' : '切换到中文'}
              >
                {LANG === 'zh' ? 'EN' : '中文'}
              </button>

              <a href="/get" className="np-btn np-btn-primary np-btn-sm" onClick={e => onSpaNav(e, '/get')}>
                <Download size={14} aria-hidden="true" />
                <span className="np-header-cta-text">{L('下载客户端', 'Get App')}</span>
              </a>
            </div>
          </div>
        </div>
      </header>

      <main className="np-legal-main">
        <div className="np-container-narrow">
          <h1 className="np-section-title">{L(currentTitle.zh, currentTitle.en)}</h1>

          <nav className="np-legal-tabs" aria-label={L('法律协议切换', 'Legal documents')}>
            {tabs.map(tab => (
              <a
                key={tab.key}
                href={tab.href}
                className="np-legal-tab"
                data-active={tab.key === page ? 'true' : 'false'}
                aria-current={tab.key === page ? 'page' : undefined}
                onClick={e => onSpaNav(e, tab.href)}
              >
                {tab.label}
              </a>
            ))}
          </nav>

          <article className="np-glass np-legal-doc">
            <div className="np-legal-meta">
              <span>{L('适用产品：NoonPing 官网及 Android 客户端', 'Applies to: NoonPing Website & Android App')}</span>
              <span className="np-mono">{L(`最后更新：${UPDATED_DATE}`, `Last updated: ${UPDATED_DATE}`)}</span>
            </div>

            {page === 'terms' && <TermsContent />}
            {page === 'privacy' && <PrivacyContent />}
            {page === 'refund' && <RefundContent />}
          </article>
        </div>
      </main>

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
              <a href="/" onClick={e => onSpaNav(e, '/')}>{L('官网首页', 'Home')}</a>
              <a href="/get" onClick={e => onSpaNav(e, '/get')}>{L('下载客户端', 'Download App')}</a>
              <a href="/terms" onClick={e => onSpaNav(e, '/terms')}>{L('服务条款', 'Terms of Service')}</a>
              <a href="/privacy" onClick={e => onSpaNav(e, '/privacy')}>{L('隐私政策', 'Privacy Policy')}</a>
              <a href="/refund" onClick={e => onSpaNav(e, '/refund')}>{L('退款政策', 'Refund Policy')}</a>
            </nav>
          </div>

          <div className="np-footer-bottom">
            <span>© {new Date().getFullYear()} NoonPing. {L('保留所有权利。', 'All rights reserved.')}</span>
            <span>
              {L('客服与合规联系邮箱：', 'Support & compliance: ')}
              <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}

function TermsContent() {
  return (
    <>
      <div className="np-legal-callout">
        {L(
          'NoonPing 提供一次性预付时长的美国专属实体号码租用服务（按档位支持收码、双向短信、彩信图文/语音与原生 SIP 语音通话），不含任何未经授权的自动扣款续费。请在使用前仔细阅读本服务条款，尤其注意反垃圾信息与美国 CTIA 合规要求。',
          'NoonPing provides one-time prepaid dedicated US physical number rentals (supporting inbound SMS, two-way SMS, MMS photo/voice, and native SIP voice calling by tier) with no unauthorized auto-renewing charges. Please read these Terms carefully before using our service, especially our anti-spam and US CTIA compliance rules.'
        )}
      </div>

      <section className="np-legal-section">
        <h2>{L('1. 服务范围与即时交付', '1. Scope of Service & Instant Delivery')}</h2>
        <p>
          {L(
            'NoonPing 为合法个人及跨境商旅用户提供美国专属实体手机号码租用服务，按功能分为五档累积能力：「只收码档」（入站验证码与通知短信）、「双向收发档」（美国本土双向短信）、「彩信图文档」（图片与图文 MMS）、「彩信语音档」（含语音消息 MMS）以及「全能通话档」（含 App 原生 PJSIP 拨打/接听电话与 SIP 终端配网）。每笔订单均按你主动选择的租期一次性预付计费；支付确认后系统即刻为你分配专属号码，并在 NoonPing Android 客户端内实时启用对应档位能力。',
            'NoonPing offers dedicated US physical mobile number rentals for lawful personal and cross-border business communication across five cumulative capability tiers: Receive Only (inbound verification SMS), Two-Way SMS, MMS Photo, MMS Voice (audio MMS), and Full Voice Call (in-app native SIP calling and SIP provisioning). Orders are billed as one-time prepaid terms; upon payment confirmation, your chosen number is provisioned immediately in the NoonPing Android app.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('2. 账号安全与使用资格', '2. Account Security & Eligibility')}</h2>
        <ul>
          <li>
            {L(
              '你须年满 18 周岁（或达到所在司法辖区法定成年年龄），并确保注册邮箱真实有效，以便接收订单回执、到期提醒与客服沟通。',
              'You must be at least 18 years old (or the age of majority in your jurisdiction) and provide a valid email address for receipts, expiry notices, and support.'
            )}
          </li>
          <li>
            {L(
              '你应妥善保管账号登录凭证。因账号借用、共享或凭证保管不当引发的通信与资金操作均由账号持有人承担责任。',
              'You are responsible for safeguarding your account credentials and for all activity conducted under your account.'
            )}
          </li>
          <li>
            {L(
              'NoonPing 仅提供合法通信通道；第三方网站、银行或应用是否接受特定号段或区号以其自身风控规则为准，NoonPing 不对第三方平台的审核策略作担保。',
              'NoonPing supplies genuine US carrier SMS connectivity; whether any third-party app, bank, or platform accepts a particular number is governed solely by that third party.'
            )}
          </li>
        </ul>
      </section>

      <section className="np-legal-section">
        <h2>{L('3. 预付租期、额度与宽限期规则', '3. Prepaid Terms, SMS Quotas & Grace Period')}</h2>
        <ul>
          <li>
            {L(
              '无自动扣费：所有套餐均为一次性预付时长，租期届满不会自动从你的银行卡或钱包扣款。',
              'No auto-billing: All plans are one-time prepaid durations. We never automatically charge your card or wallet when a term ends.'
            )}
          </li>
          <li>
            {L(
              '宽限期规则：号码到期后将进入 7 天保留宽限期并暂停收发短信。在宽限期内手动续租可继续保留原号码（恢复通常需数小时，暂停期间他人发来的短信无法补收）。为避免中断，请在到期前完成续租。',
              'Grace period: Upon expiry, numbers enter a 7-day grace period with SMS paused. Manual renewal during the grace period preserves the same number (resumption may take several hours, and messages sent while paused cannot be recovered). Renew before expiry to avoid interruption.'
            )}
          </li>
          <li>
            {L(
              '超期回收：宽限期届满仍未续租的号码将被系统回收。回收后号码与原账号严格隔离，新租户无法查看历史短信。',
              'Reclamation: Numbers not renewed before the grace period ends are reclaimed and strictly isolated from prior account history.'
            )}
          </li>
          <li>
            {L(
              '运营商额度：各档位均含清晰透明的运营商入站/外发短信额度与单日合理使用上限，具体额度在客户端内实时展示。',
              'Carrier quotas: Each tier includes clearly disclosed carrier SMS allowances and fair-use rate limits displayed in the app.'
            )}
          </li>
        </ul>
      </section>

      <section className="np-legal-section">
        <h2>{L('4. 严禁滥用与反垃圾短信条款（CTIA 合规）', '4. Strict Anti-Abuse & Anti-Spam Policy (CTIA Compliance)')}</h2>
        <p>
          {L(
            '为维护美国运营商网络信誉与全体正常用户的送达率，NoonPing 对以下行为实行零容忍政策：',
            'To protect US carrier deliverability and lawful users, NoonPing enforces a zero-tolerance policy against the following prohibited activities:'
          )}
        </p>
        <ul>
          <li>
            {L(
              '严禁发送任何形式的诈骗、钓鱼链接、冒充银行/政府/机构欺诈、勒索、骚扰或违法违规内容；',
              'Fraud, phishing links, impersonation of banks/government agencies, harassment, threats, or any unlawful content;'
            )}
          </li>
          <li>
            {L(
              '严禁群发未经收件人明确同意的商业推广、垃圾营销短信、自动化脚本轰炸或非法灰黑产引流；',
              'Unsolicited bulk marketing, commercial spam, automated blasting scripts, or deceptive traffic;'
            )}
          </li>
          <li>
            {L(
              '严格遵循美国 CTIA 短信规范及 STOP 自动退订机制：当收件人回复 STOP、UNSUBSCRIBE 等退订指令时，系统将自动阻断后续向该收件人发送短信，严禁尝试绕过退订限制；',
              'Strict compliance with US CTIA messaging guidelines and automatic STOP opt-out handling: when a recipient replies STOP or UNSUBSCRIBE, further outbound messages to that recipient are automatically blocked and must never be bypassed;'
            )}
          </li>
          <li>
            {L(
              '违规处理：一经系统风控核实或收到上游运营商投诉，NoonPing 有权立即暂停外发权限或永久封停违规账号，且不予退还已支付费用，并在法律要求范围内配合监管与执法调查。',
              'Enforcement: Verified violations or upstream carrier complaints result in immediate outbound suspension or permanent account termination without refund, and cooperation with lawful authorities where required.'
            )}
          </li>
        </ul>
      </section>

      <section className="np-legal-section">
        <h2>{L('5. 可选 AI 中英短信副驾使用规范', '5. Optional AI Bilingual SMS Copilot')}</h2>
        <p>
          {L(
            '若你主动开启或调用客户端内的可选 AI 中英短信摘要与地道美语回复草稿功能，系统将前置过滤疑似验证码内容，且仅生成草稿供你审阅修改，绝不自动代发。你对经本人确认发送的全部短信内容承担完整责任。',
            'If you opt in to the optional AI Chinese-English summary and US English reply draft assistant, suspected verification codes are pre-filtered and drafts are generated solely for your manual review. Messages are never auto-sent, and you remain solely responsible for every message you send.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('6. 联系方式', '6. Contact Us')}</h2>
        <p>
          {L('如对本服务条款有任何疑问，请联系客服邮箱：', 'For any questions regarding these Terms, contact our support team at ')}
          <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          {L('。', '.')}
        </p>
      </section>
    </>
  );
}

function PrivacyContent() {
  return (
    <>
      <div className="np-legal-callout">
        {L(
          '我们坚持数据最小化与诚实披露原则：全程 TLS 加密传输（TLS Encryption in Transit）· 独立租期与账号严格隔离（号码换租绝不串信）· 绝不向第三方出售通信数据 · 短信正文满保留期自动清理销毁。',
          'We follow data minimization and honest disclosure: TLS Encryption in Transit, strict per-lease account isolation (no cross-renter exposure), never selling communications data to third parties, and automatic cleanup of SMS bodies after retention.'
        )}
      </div>

      <section className="np-legal-section">
        <h2>{L('1. 我们收集的最少必要数据', '1. Minimal Data We Collect')}</h2>
        <ul>
          <li>
            {L(
              '账号信息：你注册时提供的电子邮箱地址及必要的安全认证凭证；',
              'Account details: Your registration email address and authentication credentials;'
            )}
          </li>
          <li>
            {L(
              '账单与订单流水：订单编号、预付时长、币种金额、支付渠道状态及开票/对账元数据（银行卡号与 CVV 等敏感卡面信息由 Stripe 直接处理，NoonPing 服务器绝不存储原始银行卡号）；',
              'Billing & order records: Order IDs, selected prepaid terms, USD amounts, and payment status metadata (sensitive payment card details are handled directly by Stripe; NoonPing never stores raw card numbers);'
            )}
          </li>
          <li>
            {L(
              '租期通信记录：你在有效租期内的短信与彩信（图文/语音附件）收发记录、租期内的语音通话记录、时间戳与运营商回执状态（已发出 / 已送达 / 失败原因），以及保障服务稳定运行所需的最小化设备与网络故障日志；扫码导入的第三方外部 SIP 凭据仅加密保存在你本机设备中，不上传至 NoonPing 服务器。',
              'Active lease communications: Inbound/outbound SMS and MMS (image/audio attachment) logs, lease-scoped call logs, timestamps, carrier delivery receipts (Sent / Delivered / failure code), and minimal diagnostic logs. Third-party external SIP credentials imported via QR scan are encrypted locally on your device and are not uploaded to NoonPing servers.'
            )}
          </li>
        </ul>
      </section>

      <section className="np-legal-section">
        <h2>{L('2. 传输加密、租期隔离与自动清理策略', '2. Transport Encryption, Lease Isolation & Automatic Retention Cleanup')}</h2>
        <ul>
          <li>
            {L(
              '全程 TLS 加密传输（TLS Encryption in Transit）：NoonPing 官网、Android 客户端与后端接口之间的全部数据均通过标准 TLS 协议加密传输。同时我们如实说明，传统运营商 SMS 短信协议本身在公共电信网中按明文标准流转，并非特殊封闭加密协议。',
              'TLS Encryption in Transit: All communications between the NoonPing website, Android client, and backend APIs are encrypted with TLS in transit. We also disclose transparently that traditional carrier SMS networks transmit messages under standard telecom SMS protocols.'
            )}
          </li>
          <li>
            {L(
              '独立租期与账号严格隔离：每条短信严格绑定到对应的用户账号与有效租期窗口。号码到期回收或换租后，新租户绝无法读取历史租户的任何短信，确保号码换租绝不串信。',
              'Strict per-lease account isolation: Every message is strictly scoped to its owning account and active lease window. When a number is reclaimed or reassigned, previous message history is inaccessible to future renters.'
            )}
          </li>
          <li>
            {L(
              '满保留期自动清理与到期吊销：短信正文与临时彩信媒体在达到保留周期后由后台任务自动清理销毁；号码到期、释放或从全能通话档降档后，系统会自动吊销对应 SIP 终端凭据，仅按法定财务与反欺诈合规要求保留脱敏账单与必要审计元数据。',
              'Automatic retention cleanup & SIP revocation: SMS bodies and temporary MMS media are purged automatically upon retention expiry; SIP client credentials are revoked automatically upon lease expiry, release, or tier downgrade, leaving only required billing records and minimal compliance audit metadata.'
            )}
          </li>
        </ul>
      </section>

      <section className="np-legal-section">
        <h2>{L('3. 通信内容与元数据的受限使用边界', '3. Strict Boundaries on Communications Data & Metadata')}</h2>
        <p>
          {L(
            '我们绝不向第三方出售用户通信内容；仅在保障短信通道投递、系统故障排查定位、反欺诈防滥用及适用法律法规要求范围内受限处理必要通信元数据与日志。',
            'We never sell user communications content or data to third parties. Necessary messaging metadata and operational logs are processed strictly on a restricted basis solely to deliver SMS over carrier channels, diagnose and resolve technical faults, prevent fraud and spam abuse, and comply with applicable laws and regulations.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('4. 可选 AI 中英短信副驾隐私说明', '4. Optional AI Bilingual SMS Copilot Privacy')}</h2>
        <p>
          {L(
            'AI 中英短信摘要与地道美语回复草稿为完全可选功能。仅在你主动点击或开启时，系统才会对选中的单条对话文本生成摘要或回复草稿；系统内置前置规则自动过滤疑似验证码消息，且草稿不会自动发送。',
            'The AI bilingual summary and US English reply draft assistant is completely optional. It only runs when explicitly triggered by you on a selected message, automatically pre-filters suspected verification codes, and only produces drafts for your manual review.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('5. 第三方支付与运营商处理方', '5. Third-Party Payment & Telecom Processors')}</h2>
        <p>
          {L(
            '为完成收款与美国短信投递，必要数据会通过安全接口传输至受监管的合作伙伴，包括 Stripe（国际银行卡结算）、USDT 支付网关以及持牌美国电信通道提供商，并仅限于履约所需范围。',
            'To process payments and route US SMS messages, only the minimum necessary fields are shared securely with regulated infrastructure partners, including Stripe (card payments), our USDT payment processor, and licensed US telecom carriers.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('6. 您的权利与隐私联系渠道', '6. Your Privacy Rights & Contact')}</h2>
        <p>
          {L(
            '你可以随时通过邮件申请查询、导出或删除你的账号及相关通信数据，请联系：',
            'You may request access to, export of, or deletion of your account and associated data at any time by emailing '
          )}
          <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          {L('。', '.')}
        </p>
      </section>
    </>
  );
}

function RefundContent() {
  return (
    <>
      <div className="np-legal-callout">
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
          <Mail size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
          <span>
            {L(
              `遇到任何账单疑问、重复扣款或短信通道异常，请优先联系 ${SUPPORT_EMAIL}。我们承诺工作日 24 小时内响应核实并给出明确处理方案。`,
              `For any billing question, duplicate charge, or carrier delivery issue, please contact ${SUPPORT_EMAIL} first. We commit to responding within 24 hours on business days with a clear resolution.`
            )}
          </span>
        </span>
      </div>

      <section className="np-legal-section">
        <h2>{L('1. 一次性预付计费与即时交付性质', '1. One-Time Prepaid Billing & Immediate Digital Delivery')}</h2>
        <p>
          {L(
            'NoonPing 为一次性预付时长的美国专属实体号码与短信收发服务（支持 30 / 90 / 180 / 365 天，无任何自动续订扣款）。由于专属美国实体号码属于上游运营商实时占用的稀缺电信资源，一旦支付确认并完成号码分配，上游通道租赁费用即刻产生。',
            'NoonPing is a one-time prepaid US dedicated physical number and SMS service (30, 90, 180, or 365 days, with no recurring auto-charges). Because each dedicated US number reserves live upstream carrier inventory, telecom provisioning costs are incurred immediately upon allocation.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('2. 支持核实退款的情形', '2. Eligible Refund Scenarios')}</h2>
        <ul>
          <li>
            {L(
              '未消费预付订单：已完成支付但尚未分配专属号码，或未消费的账户预付充值余额（扣除第三方支付渠道不可退手续费（如有）前会向你明示）；',
              'Unconsumed prepaid orders: Paid orders where no dedicated number has been provisioned yet, or unused prepaid account balance;'
            )}
          </li>
          <li>
            {L(
              '系统重复扣款：因网络波动或支付回调延迟导致的同一笔订单重复付款，经核实后全额原路退回；',
              'Duplicate charges: Confirmed duplicate payments for the same order caused by network retries or gateway delays are refunded in full;'
            )}
          </li>
          <li>
            {L(
              '持续性通道异常：号码开通后经客服核实确属 NoonPing 通道故障导致无法正常收发短信且短期内无法恢复，我们将为你提供免费更换同档号码或按未使用的剩余租期比例折算退款。',
              'Verified persistent channel defects: If our team confirms a NoonPing carrier fault prevents normal SMS operation and cannot be promptly restored, we offer a free equivalent replacement number or a prorated refund for the unused term.'
            )}
          </li>
        </ul>
      </section>

      <section className="np-legal-section">
        <h2>{L('3. 号码已开通分配或已使用后的计费说明', '3. Policy After Number Allocation or Usage')}</h2>
        <ul>
          <li>
            {L(
              '号码一经成功分配开通或已产生短信收发记录，已发生的租期与运营商通信消耗通常不予全额退款；',
              'Once a dedicated US number has been allocated and activated or SMS traffic has been sent/received, completed usage and carrier provisioning costs are generally non-refundable;'
            )}
          </li>
          <li>
            {L(
              '因用户自身未在到期前续租导致宽限期暂停收码、或因特定第三方平台自身的风控策略拒绝特定号段（号码本身可正常接收其他短信）的情况，不属于通道故障范围；',
              'SMS pauses caused by letting a lease expire, or individual third-party platforms applying their own acceptance rules while the number receives normal SMS, do not constitute a carrier defect;'
            )}
          </li>
          <li>
            {L(
              '因违反《服务条款》反垃圾短信、诈骗、钓鱼或 CTIA 退订规范而被封停的账号，不具备退款资格。',
              'Accounts terminated for spam, fraud, phishing, or CTIA compliance violations are ineligible for refunds.'
            )}
          </li>
        </ul>
      </section>

      <section className="np-legal-section">
        <h2>{L('4. 银行卡争议（Stripe Chargeback）前置沟通流程', '4. Card Dispute (Stripe) Resolution & 24-Hour Support Commitment')}</h2>
        <p>
          {L(
            '如果你使用国际银行卡（Visa / Mastercard）付款并对账单存在任何疑问，在向发卡行发起拒付争议（Chargeback）之前，请先邮件联系 ',
            'If you paid by international card (Visa / Mastercard) and have any concern about a charge, please contact us before opening a bank chargeback by emailing '
          )}
          <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          {L(
            '，并提供注册邮箱、订单时间/金额及问题描述。我们承诺工作日 24 小时内由人工客服核实并回复。核准的银行卡退款将通过 Stripe 原路退回原支付卡，到账时间通常为 5–10 个工作日（视发卡行清算周期而定）。',
            ' with your registered email, order date/amount, and details. Our support team commits to responding within 24 hours on business days. Approved card refunds are returned to the original payment card via Stripe and typically post within 5–10 business days depending on your card issuer.'
          )}
        </p>
      </section>
    </>
  );
}
