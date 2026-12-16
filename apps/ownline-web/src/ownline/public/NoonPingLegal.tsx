import { type MouseEvent } from 'react';
import { ArrowLeft, Mail } from 'lucide-react';
import { BrandSymbol, BrandWord } from '../BrandMark';
import { L, LANG, setLang } from '../i18n';
import { useTitle } from '../ui';
import { navigate } from '../../app/router';
import './noonping-public.css';

export type NoonPingLegalPage = 'terms' | 'privacy' | 'refund';

const SUPPORT_EMAIL = 'support@noonping.com';
const SUPPORT_HOURS_ZH = '周一至周日 09:00–21:00 (UTC+8)，工作日 24 小时内响应';
const SUPPORT_HOURS_EN = 'Mon–Sun 09:00–21:00 (UTC+8), response within 24 hours on business days';
const UPDATED_DATE = '2026-12-14';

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

              <a href="/#pricing" className="np-btn np-btn-primary np-btn-sm">
                <span className="np-header-cta-text">{L('查看套餐定价', 'View Pricing')}</span>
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
              <span>{L('适用产品：NoonPing（noonping.com）云端工作号码与消息工作台 SaaS', 'Applies to: NoonPing (noonping.com) Cloud Business Number & Messaging SaaS')}</span>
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
                  '面向出海个人与跨境企业团队的美区云端工作号码与双向商务消息 SaaS 订阅平台（透明美元定价，无隐藏自动续费）。',
                  'Cloud US business number hosting and two-way messaging SaaS for cross-border professionals and teams (transparent USD pricing, no hidden auto-billing).'
                )}
              </p>
            </div>

            <nav className="np-footer-links" aria-label={L('页脚链接', 'Footer links')}>
              <a href="/" onClick={e => onSpaNav(e, '/')}>{L('官网首页', 'Home')}</a>
              <a href="/#pricing">{L('套餐定价', 'Pricing')}</a>
              <a href="/terms" onClick={e => onSpaNav(e, '/terms')}>{L('服务条款', 'Terms of Service')}</a>
              <a href="/privacy" onClick={e => onSpaNav(e, '/privacy')}>{L('隐私政策', 'Privacy Policy')}</a>
              <a href="/refund" onClick={e => onSpaNav(e, '/refund')}>{L('退款政策', 'Refund Policy')}</a>
            </nav>
          </div>

          <div className="np-footer-bottom">
            <span>© {new Date().getFullYear()} NoonPing (noonping.com). {L('保留所有权利。', 'All rights reserved.')}</span>
            <span>
              {L('客服与合规邮箱：', 'Support & compliance: ')}
              <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
              {' · '}
              {L(SUPPORT_HOURS_ZH, SUPPORT_HOURS_EN)}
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
          'NoonPing（noonping.com）提供面向出海个人与企业团队的美区云端工作号码与消息工作台 SaaS 订阅服务（按套餐支持云端收件箱、双向商务短信、彩信图文/语音与云端语音通话），无任何未经授权的自动扣款续费。请在使用前仔细阅读本服务条款与美国 CTIA 合规要求。',
          'NoonPing (noonping.com) provides cloud US business number hosting and messaging workspace SaaS subscriptions (supporting cloud inbox, two-way business SMS, MMS photo/voice, and cloud voice calling by plan) with no unauthorized auto-renewing charges. Please read these Terms and our US CTIA compliance policy before use.'
        )}
      </div>

      <section className="np-legal-section">
        <h2>{L('1. 服务范围与即时开通', '1. Scope of Service & Instant Provisioning')}</h2>
        <p>
          {L(
            'NoonPing 为合法个人及跨境商旅与企业团队提供美区云端工作号码托管与消息工作台服务，按功能分为五档订阅方案：「基础收件箱档」（入站业务通知与消息托管）、「双向商务短信档」（美国本土双向短信对话）、「彩信图文档」（图片与图文 MMS）、「彩信语音档」（含语音消息 MMS）以及「全功能云端通话档」（含原生 SIP 语音通话与终端配网）。每笔订单均按您主动选择的周期以美元（USD）直付结算，支持在线安全支付及面向企业/老客户的人工/银行转账续费协助。',
            'NoonPing provides cloud US business number hosting and messaging workspaces for lawful personal and cross-border business communication across five transparent USD subscription tiers: Cloud Inbox, Two-Way Business SMS, MMS Photo, MMS Voice, and Full Cloud Voice (native SIP calling and provisioning). Orders are billed directly for your chosen term via secure online payment, with manual invoice/bank transfer renewal assistance available for returning and business customers.'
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
              '到期与号码保留规则：宽限期届满仍未续订时服务自动终止，工作台数据与历史消息严格隔离，确保不同客户间数据完全独立。',
              'Subscription end & isolation: When a plan is not renewed by the end of the 7-day grace period, the subscription ends and workspace records remain strictly isolated.'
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
            '若您主动开启工作台内的可选 AI 中英商务消息摘要与地道美语回复草稿功能，系统将自动过滤敏感安全内容，且仅生成草稿供您审阅修改，绝不自动代发。您对经本人确认发送的全部消息内容承担完整责任。',
            'If you opt in to the optional AI Chinese-English business summary and US English reply draft assistant, sensitive security content is automatically filtered and drafts are generated solely for your manual review. Messages are never auto-sent, and you remain solely responsible for every message you send.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('6. 客服联系方式与工作时间', '6. Contact & Support Hours')}</h2>
        <p>
          {L('如对本服务条款有任何疑问，请联系客服邮箱：', 'For any questions regarding these Terms, contact our support team at ')}
          <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          {L(`（服务时间：${SUPPORT_HOURS_ZH}）。`, ` (${SUPPORT_HOURS_EN}).`)}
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
              '账单与订单流水：订单编号、订阅周期、美元金额、支付状态及对账元数据（银行卡号与 CVV 等敏感支付凭证由持牌第三方在线安全支付机构直接处理，NoonPing 服务器绝不存储原始支付卡信息）；',
              'Billing & order records: Order IDs, selected subscription terms, USD amounts, and payment status metadata (sensitive card or payment credentials are handled directly by licensed third-party payment processors; NoonPing never stores raw card numbers);'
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
              '独立工作台与账号严格隔离：每条消息严格绑定到对应的用户账号与有效订阅窗口。订阅终止后，历史消息与后续数据严格隔离，绝不串信。',
              'Strict per-workspace isolation: Every message is strictly scoped to its owning account and active subscription window so records never leak across workspaces.'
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
        <h2>{L('4. 可选 AI 中英商务副驾隐私说明', '4. Optional AI Bilingual Copilot Privacy')}</h2>
        <p>
          {L(
            'AI 中英商务消息摘要与地道美语回复草稿为完全可选功能。仅在您主动点击或开启时，系统才会对选中的单条对话文本生成摘要或回复草稿；系统内置自动敏感信息过滤规则，且草稿不会自动发送。',
            'The AI bilingual summary and US English reply draft assistant is completely optional. It only runs when explicitly triggered by you on a selected conversation, automatically filters sensitive content, and only produces drafts for your manual review.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('5. 第三方支付与通信基础设施合作方', '5. Third-Party Payment & Telecom Processors')}</h2>
        <p>
          {L(
            '为完成在线安全收款与美国商务消息投递，仅在履约最小必要范围内与受监管的合规基础设施合作伙伴（包括在线安全支付处理机构、事务邮件服务商与持牌美国电信网络提供商）交互数据。',
            'To process secure online payments and deliver US business messages, only the minimum necessary fields are shared with regulated infrastructure partners, including licensed payment processors, transactional email services, and licensed US telecom carriers.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('6. 您的权利与隐私联系渠道', '6. Your Privacy Rights & Contact')}</h2>
        <p>
          {L(
            '您可随时通过邮件申请查询、导出或删除您的账号及相关通信数据，请联系：',
            'You may request access to, export of, or deletion of your account and associated data at any time by emailing '
          )}
          <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          {L(`（服务时间：${SUPPORT_HOURS_ZH}）。`, ` (${SUPPORT_HOURS_EN}).`)}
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
        <h2>{L('1. 透明按期订阅与即时开通说明', '1. Transparent Term Billing & Immediate Activation')}</h2>
        <p>
          {L(
            'NoonPing 为公开美元（USD）定价的按期云端工作号码与消息工作台订阅服务（支持 30 / 90 / 180 / 365 天，无任何隐藏自动扣款）。一旦支付确认并完成号码资源分配，上游通信线路成本即刻产生。',
            'NoonPing provides transparent USD term-based cloud business number and messaging subscriptions (30, 90, 180, or 365 days, with no hidden auto-charges). Once payment is confirmed and a dedicated number is provisioned, upstream carrier resource costs are incurred immediately.'
          )}
        </p>
      </section>

      <section className="np-legal-section">
        <h2>{L('2. 支持核实退款的具体条件', '2. Eligible Refund Conditions')}</h2>
        <ul>
          <li>
            {L(
              '未激活 / 未交付订单：已完成支付但尚未分配专属号码或因系统原因未能成功开通的订阅订单，支持 100% 全额原路退款；',
              'Unactivated or undelivered orders: Paid orders where no dedicated number has been provisioned or activation failed due to a system issue qualify for a 100% full refund;'
            )}
          </li>
          <li>
            {L(
              '系统重复扣款：因网络波动或支付回调延迟导致的同一笔订单重复付款，经核实后 100% 全额原路退回；',
              'Duplicate charges: Confirmed duplicate payments for the same order caused by network retries or gateway delays are refunded 100% to the original payment method;'
            )}
          </li>
          <li>
            {L(
              '平台侧持续性故障：号码开通后经客服核实确属 NoonPing 侧故障导致持续超过 24 小时无法正常收发业务消息，我们将为您提供免费更换等效号码，或按未使用的剩余订阅天数比例折算原路退款。',
              'Verified persistent platform defect: If our team confirms a NoonPing-side fault lasting over 24 hours prevents normal messaging, we provide a free equivalent replacement number or a prorated original-method refund for unused days.'
            )}
          </li>
        </ul>
      </section>

      <section className="np-legal-section">
        <h2>{L('3. 号码已开通分配或已使用后的计费说明', '3. Policy After Number Allocation or Usage')}</h2>
        <ul>
          <li>
            {L(
              '号码一经成功分配开通并正常提供云端消息服务，已发生的订阅周期通常不支持无理由全额退费；',
              'Once a dedicated US cloud number has been provisioned and is operating normally, completed subscription periods are generally non-refundable;'
            )}
          </li>
          <li>
            {L(
              '因客户未在到期前续订导致进入宽限期暂停收发、或因特定第三方平台自身策略限制通知下发（号码本身通信功能正常）的情况，不属于平台故障范围；',
              'Service pauses caused by letting a subscription expire, or third-party platforms applying their own notification rules while the line operates normally, do not constitute a platform defect;'
            )}
          </li>
          <li>
            {L(
              '因违反《服务条款》反垃圾短信、诈骗、钓鱼或 CTIA 退订规范而被终止服务的账号，不具备退款资格。',
              'Accounts terminated for spam, fraud, phishing, or CTIA compliance violations are ineligible for refunds.'
            )}
          </li>
        </ul>
      </section>

      <section className="np-legal-section">
        <h2>{L('4. 退款申请流程与原路到账时限（3–7 个工作日）', '4. Refund Process & Original-Method Timeframe (3–7 Business Days)')}</h2>
        <p>
          {L(
            '如果您对账单或订单交付存在任何疑问，在发起支付争议之前，请先发送邮件至 ',
            'If you have any question about a charge or order delivery, please email us first at '
          )}
          <a className="np-footer-mail" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
          {L(
            `（服务时间：${SUPPORT_HOURS_ZH}），并提供注册邮箱、订单号、付款金额与问题描述。我们承诺工作日 24 小时内由人工客服核实并邮件回复结果。审核通过的退款将原路退回至您的原支付方式，通常在 3–7 个工作日内到账（具体入账时间视发卡行或支付机构清算周期而定）。`,
            ` (${SUPPORT_HOURS_EN}) with your registered email, order number, amount, and details. We review and respond within 24 hours on business days. Approved refunds are returned to your original payment method within 3–7 business days depending on your card issuer or payment provider.`
          )}
        </p>
      </section>
    </>
  );
}
