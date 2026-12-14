import { PublicLayout } from './PublicLayout';
import { SupportLink } from '../SupportLink';
import { useTitle } from '../ui';
import { L } from '../i18n';

const UPDATED = '2026-12-14';

type Section = { id?: string; title: string; items: string[] };

const TERMS: Section[] = [
  {
    id: 'scope',
    title: L('1. 运营主体与服务范围', '1. Operator & service scope'),
    items: [
      L('OwnLine（getownline.com）及配套应用由 Westripa, LLC（https://wsetripa.com）全资拥有并运营。', 'OwnLine (getownline.com) and its companion apps are owned and operated by Westripa, LLC (https://wsetripa.com).'),
      L('OwnLine 提供基于美国实体手机卡的长期专属号码只读短信接收租赁服务（支持首期时长及按 30 天周期手动续费），适用于合法的个人与企业跨国通信及账号安全验证（2FA）。', 'OwnLine provides dedicated US mobile SIM number rental services (receive-only SMS) with initial term options and manual 30-day renewals for lawful personal and business communication and 2FA security.'),
      L('所有号码均仅支持接收短信，不支持发送短信、语音通话或任何紧急呼叫（如 911）。', 'All numbers are receive-only and cannot send SMS, place voice calls or reach emergency services (such as 911).'),
      L('号码为真实美国运营商手机号，但特定第三方平台是否接受号码或是否下发短信由该平台自身规则决定，我们无法对第三方平台的策略作出保证。', 'Numbers are real US carrier numbers, but whether any third-party platform accepts a number or delivers a message is controlled solely by that platform.'),
    ],
  },
  {
    id: 'billing',
    title: L('2. 账户、服务额度与计费', '2. Accounts, service credits & billing'),
    items: [
      L('站内订单以美元（USD）计价，银行卡付款由 Stripe 安全处理（账单商户名为 WESTRIPA, LLC；平台不保存完整卡号、安全码或支付凭证）。', 'Orders are priced in USD and card payments are processed securely by Stripe (appearing on card statements under WESTRIPA, LLC; OwnLine does not store card numbers, CVCs or payment credentials).'),
      L('账户服务额度仅限用于支付 OwnLine 站内的号码租期、30 天续费与保留服务，不可提现、不可转让，也不作为通用预付储值工具。', 'Account service credits are used exclusively to pay for OwnLine number rentals, 30-day renewals and hold extensions. Service credits and promotional credits cannot be withdrawn, transferred or redeemed for cash.'),
      L('所有号码均不启用未经确认的自动续费扣款；你需妥善保管登录邮箱与凭证，对你账号下发起的所有操作负责。', 'No automatic recurring charges are enabled without your explicit action. You are responsible for keeping your email and sign-in credentials secure and for all activity under your account.'),
    ],
  },
  {
    id: 'refunds',
    title: L('3. 退款、续费与争议处理', '3. Refunds, renewals & disputes'),
    items: [
      L('长期专属号：下单并分配号码后即时生效。如因系统或库存原因未能成功分配号码，对应金额自动全额退回账户。', 'Dedicated numbers: rentals begin immediately once assigned. If an order fails to assign a number due to a system or inventory issue, the amount is refunded automatically.'),
      L('续费与保留：租期结束后提供 7 天免费保留期，期间可手动续费同一号码（30 天/期），逾期号码将释放回收。已交付使用的号码租期及保号延长服务不支持无理由退费。', 'Renewals & grace period: expired leases include a 7-day grace period for manual 30-day renewal before reclamation. Delivered rental periods and hold extensions are non-refundable once fulfilled.'),
      L('原路退款协助：如你对账单、未消费服务额度或服务交付有任何疑问，请通过客服联系我们核实处理；核实确属未交付或计费异常的款项，我们将通过原支付渠道协助退款。', 'Billing assistance & refunds: if you have any question about billing, undelivered services or unused service credits, please contact support first so we can verify and assist with a refund to the original payment method where applicable.'),
    ],
  },
  {
    id: 'compliance',
    title: L('4. 合规使用声明（禁止滥用）', '4. Acceptable use & compliance'),
    items: [
      L('本服务仅限用于合法的个人或企业跨国通信、软件研发测试及合规账号管理场景。', 'OwnLine may only be used for lawful personal or business communication, software testing and compliant account management.'),
      L('严禁将本服务用于电信网络诈骗、冒充他人、洗钱、骚扰或垃圾信息、自动化恶意批量注册、规避金融/实名/制裁监管，或任何违反适用法律法规与第三方安全底线的用途。', 'You must not use this service for fraud, impersonation, money laundering, spam, automated bulk abuse, evading financial/identity/sanctions controls, or any activity that violates applicable laws.'),
      L('若发现异常滥用行为或收到合法合规投诉，Westripa, LLC 有权在不提前通知的情况下立即限制、暂停或永久封禁相关账号与号码，且不退还违规所得或剩余权益。', 'If abuse is detected or a valid compliance report is received, Westripa, LLC may immediately restrict, suspend or terminate the account and numbers without prior notice or refund.'),
    ],
  },
  {
    id: 'availability',
    title: L('5. 服务可用性与条款更新', '5. Availability & changes'),
    items: [
      L('底层移动通信网络可能因运营商按月续期或临时维护出现短暂延迟，我们会尽力维持线路稳定并在异常时协助排查。', 'Underlying mobile carrier networks may occasionally experience brief delays during monthly renewal or maintenance; we work to keep lines healthy and assist when issues occur.'),
      L('我们可能随业务或合规要求更新本条款，更新后将在本页公布最新日期；继续使用服务即表示同意更新后的条款。', 'We may update these terms as our service or compliance requirements evolve. Continued use after the updated date indicates acceptance.'),
    ],
  },
];

const PRIVACY: Section[] = [
  {
    id: 'collect',
    title: L('1. 我们收集的信息', '1. Information we collect'),
    items: [
      L('本隐私政策适用于 Westripa, LLC 旗下 OwnLine（getownline.com）及配套应用。', 'This Privacy Policy applies to OwnLine (getownline.com) and its companion apps, owned and operated by Westripa, LLC.'),
      L('账户信息：注册或验证登录所使用的邮箱地址、用户自定义昵称与账号创建时间。', 'Account data: the email address used to sign in or register, your display name and account timestamps.'),
      L('交易与服务记录：付款记录、租号/续费订单记录及所选套餐信息。银行卡号与安全码均由 Stripe 直接收集与处理，OwnLine 仅保存脱敏后的交易状态与订单号。', 'Transaction records: payment records, rental/renewal order history and plan metadata. Payment card numbers and CVCs are collected directly by Stripe; OwnLine only stores non-sensitive order status.'),
      L('安全与诊断信息：为防止恶意注册、接口刷量、风控核验与产品故障排查，我们会记录与账号或设备关联的访问日志（含 IP、国家/地区、设备与版本信息）及不含短信正文的使用诊断统计。', 'Security and diagnostics: to prevent abuse, enforce rate limits and diagnose issues, we record account- and device-linked access telemetry (including IP address, country, device/version metadata) and usage diagnostics that exclude SMS text.'),
    ],
  },
  {
    id: 'sms',
    title: L('2. 短信隐私与数据隔离', '2. SMS privacy & retention'),
    items: [
      L('每位用户仅能查看自己有效租期内收到的短信，无法查看号码此前或此后其他用户的任何历史短信。', 'You can only view SMS delivered during your own active rental term; prior and subsequent users are strictly isolated.'),
      L('短信内容主要用于向你实时投递与展示（以及你主动开启的邮件/Webhook 转发）；为保障链路监控、非金融服务可用性统计及你发起售后排查，系统会进行受限的自动化分类并在留存审计日志的前提下允许授权运维排查，到期后按留存周期清理。', 'SMS content is used primarily to deliver and display your messages (including optional forwarding you configure). To monitor line health, generate masked non-financial service-availability stats and assist with support requests, limited automated classification and audited operator troubleshooting access may apply; records are purged according to our retention schedule.'),
    ],
  },
  {
    id: 'use',
    title: L('3. 信息的使用与第三方服务', '3. How we use data & third parties'),
    items: [
      L('我们仅将信息用于提供号码租赁与短信投递服务、发送安全通知邮件、处理账单与售后核对、以及防范欺诈与滥用。', 'We use data strictly to operate number rentals and SMS delivery, send account security emails, process payments, provide support and prevent fraud or abuse.'),
      L('我们不出售你的个人数据。为维持服务运行，仅在必要范围内借助合规基础设施服务商（如 Cloudflare 安全防护、Stripe 支付处理、邮件投递服务商及美国运营商线路通道）。', 'We never sell your personal data. We share only the minimum required data with infrastructure providers needed to run the service (such as Cloudflare, Stripe, transactional email and carrier gateways).'),
    ],
  },
  {
    id: 'rights',
    title: L('4. 你的权利与联系方式', '4. Your rights & contact'),
    items: [
      L('你可以在工作台「账号设置」查看资料，或随时通过客服联系 Westripa, LLC 申请核对交易、关闭账号或咨询隐私相关问题。', 'You can review your profile in Account Settings, or reach Westripa, LLC support anytime to ask about your data, billing records or account closure.'),
    ],
  },
];

export default function LegalPage({ kind }: { kind: 'terms' | 'privacy' }) {
  const isTerms = kind === 'terms';
  useTitle(isTerms ? L('服务条款与合规声明', 'Terms of Service') : L('隐私政策', 'Privacy Policy'));
  const sections = isTerms ? TERMS : PRIVACY;

  return <PublicLayout>
    <main className="ol-main ol-narrow ol-legal">
      <header className="ol-page-head">
        <div>
          <p className="ol-legal-kicker">{isTerms ? L('[ 条款与合规 / TERMS OF SERVICE ]', '[ LEGAL / TERMS OF SERVICE ]') : L('[ 隐私说明 / PRIVACY POLICY ]', '[ LEGAL / PRIVACY POLICY ]')}</p>
          <h1>{isTerms ? L('服务条款与合规使用声明', 'Terms of Service & Acceptable Use') : L('隐私政策', 'Privacy Policy')}</h1>
          <p>{L(`最后更新：${UPDATED} · OwnLine（getownline.com）由 Westripa, LLC（wsetripa.com）运营。`, `Last updated: ${UPDATED} · OwnLine (getownline.com) is owned and operated by Westripa, LLC (wsetripa.com).`)}</p>
        </div>
        <div className="ol-row">
          <a className={`ol-btn ol-btn-sm ${isTerms ? 'ol-btn-primary' : 'ol-btn-ghost'}`} href="/terms">{L('服务条款', 'Terms')}</a>
          <a className={`ol-btn ol-btn-sm ${!isTerms ? 'ol-btn-primary' : 'ol-btn-ghost'}`} href="/privacy">{L('隐私政策', 'Privacy')}</a>
        </div>
      </header>

      <div className="ol-legal-body">
        {sections.map(section => <section key={section.title} id={section.id} className="ol-legal-sec">
          <h2>{section.title}</h2>
          <ul>{section.items.map(text => <li key={text}>{text}</li>)}</ul>
        </section>)}
      </div>

      <footer className="ol-legal-foot">
        <p>{L('对条款、退款或隐私有疑问？请联系客服获取人工协助。', 'Questions about these terms, refunds or privacy? Reach our support team.')}</p>
        <div className="ol-row">
          <SupportLink className="ol-btn ol-btn-primary ol-btn-sm" />
          <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/">{L('返回首页', 'Back to home')}</a>
        </div>
      </footer>
    </main>
  </PublicLayout>;
}
