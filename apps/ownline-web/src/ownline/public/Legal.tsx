import { PublicLayout } from './PublicLayout';
import { SUPPORT, SupportLink } from '../SupportLink';
import { useTitle } from '../ui';
import { L } from '../i18n';

const UPDATED = '2026-12-14';

type Section = { id?: string; title: string; items: string[] };

const TERMS: Section[] = [
  {
    id: 'scope',
    title: L('1. 平台主体与 SaaS 服务范围', '1. Platform & SaaS service scope'),
    items: [
      L('OwnLine（getownline.com）是一个面向出海个人与跨境企业团队的云端工作号码与消息收件箱 SaaS 订阅平台。', 'OwnLine (getownline.com) is a cloud US business number and message inbox SaaS platform for cross-border professionals and teams.'),
      L('OwnLine 提供美区云端工作号码长期托管、网页实时消息收件箱、邮件/Webhook 团队转发与只读 API 集成服务（支持首期时长及按 30 天周期手动续订）。', 'OwnLine provides dedicated US cloud business number hosting, a real-time web message inbox, email/webhook team forwarding, and read-only API access with initial term options and manual 30-day renewals.'),
      L('本平台专注于入站业务消息托管与协作收件箱管理，不包含外发短信、语音通话或任何紧急呼叫服务（如 911）。', 'OwnLine focuses on inbound business message hosting and cloud inbox collaboration and does not provide outbound SMS, voice calling, or emergency services (such as 911).'),
      L('具体第三方平台向您的工作号码发送通知的频率与规则由该平台自身策略决定，OwnLine 不对第三方外部系统的发送策略作担保。', 'Notification sending policies and delivery rules of third-party services are controlled solely by those third parties.'),
    ],
  },
  {
    id: 'billing',
    title: L('2. 订阅定价、在线支付与账单', '2. Subscription pricing, payment & billing'),
    items: [
      L('所有套餐均在未登录可访问的页面（/buy 与 /#plans）以美元（USD）清晰标明价格、周期与权益。订单通过页面展示的在线安全支付通道结算；我们不直接存储完整银行卡号、卡片校验码（CVV）或敏感支付凭证。', 'All plans display transparent pricing in USD, billing terms, and included features on public pages (/buy and /#plans). Orders are settled through secure online payment channels; OwnLine does not store full payment card numbers, CVVs, or sensitive payment credentials.'),
      L('所有订阅均按所选周期直接计费，不开启未经用户明确确认的自动续费扣款。对于企业客户或老客户，我们也提供人工/银行转账续费协助（请联系 support@getownline.com）。', 'Subscriptions are billed per selected term with no automatic recurring charges without your explicit action. Manual invoice and bank transfer renewal assistance is available for returning and business customers via support@getownline.com.'),
      L('您应妥善保管注册邮箱与登录凭证，并对您工作台账户下进行的订阅与配置操作负责。', 'You are responsible for safeguarding your account email and credentials and for all workspace activity under your account.'),
    ],
  },
  {
    id: 'refunds',
    title: L('3. 退款政策、续订与争议处理', '3. Refunds, renewals & dispute resolution'),
    items: [
      L('可退款情形：① 付款后因系统或资源原因未能成功交付/激活号码；② 确认发生的重复扣款；③ 号码尚未激活分配的未生效订单；④ 经客服核实属于 OwnLine 平台侧持续性服务故障导致无法正常接收业务消息（可选择免费更换等效号码，或按未使用的剩余天数折算退款）。', 'Eligible refunds: (1) failed provisioning or non-delivery after payment; (2) verified duplicate charges; (3) unactivated orders prior to number allocation; (4) verified persistent OwnLine service outage (free equivalent replacement or prorated refund for unused remaining days).'),
      L('不可退款情形：已成功交付激活并已产生正常服务使用的订阅周期，以及因违反合规使用声明导致账户被中止的情形，通常不支持无理由全额退费。', 'Non-refundable cases: successfully provisioned and active subscription periods with normal usage, or accounts terminated for acceptable-use violations, are generally non-refundable.'),
      L('退款申请方式与到账时限：请发送邮件至 support@getownline.com（附订单号、注册邮箱与情况说明）。我们将在工作日 24 小时内审核回复；审核通过后，退款将在 3–7 个工作日内原路退回您的原支付方式。完整规则见独立退款政策页（/refund）。', 'How to request & timeframe: email support@getownline.com with your order number, account email, and details. We review and reply within 24 hours on business days; approved refunds return to the original payment method within 3–7 business days. See /refund for full policy details.'),
    ],
  },
  {
    id: 'compliance',
    title: L('4. 合规使用声明（Acceptable Use Policy）', '4. Acceptable use & compliance'),
    items: [
      L('本服务仅限用于合法的个人或企业跨境业务通知接收、客户运营协作、软件研发测试及合规工作流托管。', 'OwnLine may only be used for lawful personal or business notifications, cross-border operations, software testing, and compliant team workflows.'),
      L('严禁将本服务用于电信网络诈骗、冒充他人、洗钱、骚扰或垃圾信息、规避金融/实名/制裁合规监管，或任何违反适用法律法规及运营商规范的用途。', 'You must not use this service for fraud, impersonation, money laundering, spam, evading regulatory or sanctions controls, or any activity that violates applicable laws or telecom standards.'),
      L('若发现严重违规行为或收到合法合规通知，OwnLine 有权在不提前通知的情况下限制、暂停或终止相关工作台与号码服务。', 'If severe abuse is detected or a valid legal compliance notice is received, OwnLine may restrict, suspend, or terminate the affected workspace and numbers.'),
    ],
  },
  {
    id: 'availability',
    title: L('5. 服务可用性、客服时间与条款更新', '5. Availability, support hours & updates'),
    items: [
      L('底层通信网络可能因运营商例行维护出现短暂波动，我们将持续维护云端收件箱稳定性并在必要时协助排查。', 'Underlying carrier networks may occasionally undergo routine maintenance; we maintain cloud inbox reliability and provide responsive troubleshooting.'),
      L(`官方客服邮箱：${SUPPORT.email}；客服工作时间：${SUPPORT.hoursZh}。`, `Official support email: ${SUPPORT.email}; Support hours: ${SUPPORT.hoursEn}.`),
      L('我们可能随业务或法规变化更新本条款，更新日期将公布于本页顶部；继续使用服务即表示同意更新后的条款。', 'We may update these terms as our service or legal obligations evolve. Continued use after the updated date constitutes acceptance.'),
    ],
  },
];

const PRIVACY: Section[] = [
  {
    id: 'collect',
    title: L('1. 我们收集的信息', '1. Information we collect'),
    items: [
      L('本隐私政策适用于 OwnLine（getownline.com）云端工作号码与消息收件箱 SaaS 平台。', 'This Privacy Policy applies to the OwnLine (getownline.com) cloud business number and message inbox SaaS platform.'),
      L('账户信息：注册或登录所使用的工作邮箱地址、显示名称与账号创建时间。', 'Account data: the email address used to register or sign in, your display name, and account timestamps.'),
      L('订单与账单记录：订阅套餐信息、订单编号与支付状态。完整支付卡号、卡片校验码（CVV）等敏感支付数据由持牌第三方在线支付机构直接处理，OwnLine 仅保存脱敏后的订单状态与账单记录。', 'Billing and order records: subscription plan metadata, order IDs, and payment status. Sensitive card or payment credentials are processed directly by licensed third-party payment processors; OwnLine stores only non-sensitive billing status.'),
      L('安全与诊断信息：为防止未授权访问、保障接口稳定与排查故障，我们会记录必要的访问日志（含 IP、地区、浏览器版本）及不含消息正文的系统诊断指标。', 'Security and diagnostics: to prevent unauthorized access and diagnose service issues, we record essential access logs (IP, region, browser metadata) and system telemetry that excludes message body content.'),
    ],
  },
  {
    id: 'sms',
    title: L('2. 收件箱数据隔离与留存周期', '2. Inbox isolation & retention'),
    items: [
      L('每位客户仅能访问自身有效订阅周期内送达至其专属工作台的业务消息，不同工作台之间数据严格隔离。', 'Each customer can only access messages delivered to their own workspace during an active subscription; workspaces are strictly isolated.'),
      L('入站消息仅用于向您的云端收件箱展示以及执行您主动配置的邮件/Webhook 转发规则；订阅终止并超出留存周期后将按计划自动清理。', 'Inbound messages are used solely to render your cloud inbox and execute email/webhook forwarding rules you configure, and are purged per our retention schedule after subscription end.'),
    ],
  },
  {
    id: 'use',
    title: L('3. 信息使用与必要基础设施合作方', '3. How we use data & infrastructure providers'),
    items: [
      L('我们仅将信息用于提供美区云端工作号码托管、消息投递与转发、发送系统通知邮件、处理订阅账单与退款核对以及安全风控。', 'We use information solely to operate cloud number hosting, message delivery and forwarding, transactional emails, billing/refund verification, and security protection.'),
      L('我们绝不出售您的个人或企业数据。仅在维持服务运行的最小必要范围内，使用合规的云安全防护、在线安全支付处理商、事务邮件服务商与持牌通信网络供应商。', 'We never sell your personal or business data. We rely only on necessary vetted infrastructure partners for cloud security, online payment processing, transactional email, and licensed carrier networks.'),
    ],
  },
  {
    id: 'rights',
    title: L('4. 您的数据权利与联系方式', '4. Your rights & contact details'),
    items: [
      L(`您可随时在「账号设置」查看或更新个人资料，或发送邮件至 ${SUPPORT.email}（服务时间：${SUPPORT.hoursZh}）申请导出账单、核对交易或注销账户。`, `You may review or update your profile in Account Settings, or email ${SUPPORT.email} (${SUPPORT.hoursEn}) to request billing exports, data inquiries, or account deletion.`),
    ],
  },
];

const REFUND: Section[] = [
  {
    id: 'overview',
    title: L('1. 退款原则与适用范围', '1. Refund policy overview'),
    items: [
      L('OwnLine（getownline.com）提供公开透明的美元（USD）按期套餐订阅服务，所有套餐权益与价格均在购买前完整展示。', 'OwnLine (getownline.com) provides transparent USD term-based cloud messaging subscriptions with all pricing and features disclosed prior to purchase.'),
      L('如您在支付或订阅交付过程中遇到任何异常，我们承诺提供明确、可预期的原路退款保障。', 'If you experience any issue with payment or service provisioning, we provide clear and predictable original-method refunds.'),
    ],
  },
  {
    id: 'eligible',
    title: L('2. 支持退款的具体条件', '2. Eligible refund conditions'),
    items: [
      L('未交付 / 分配失败：支付成功后因系统或资源原因未能成功分配号码或激活服务，100% 全额原路退回。', 'Failed provisioning or non-delivery: if a paid order fails to provision or activate due to a system or resource issue, a 100% full refund is issued.'),
      L('重复扣款：同一笔订阅订单因网络波动或支付回调延迟造成重复扣款，核实后对多扣款项 100% 原路退回。', 'Duplicate charges: verified duplicate payments for the same subscription order are refunded 100% to the original payment method.'),
      L('未生效 / 未激活订单：尚未完成号码分配或未开始使用的预付订单，可申请全额退款。', 'Unactivated orders: orders paid before number allocation or service activation are eligible for a full refund.'),
      L('平台侧持续性故障：如经客服核实属于 OwnLine 平台侧原因导致号码持续超过 24 小时无法接收正常业务消息，您可选择免费更换等效号码，或按未使用的剩余订阅天数折算原路退款。', 'Verified persistent platform outage: if our support team verifies an OwnLine-side outage lasting over 24 consecutive hours, you may choose either a free equivalent replacement number or a prorated refund for the unused remaining days.'),
    ],
  },
  {
    id: 'ineligible',
    title: L('3. 不适用无理由退款的情形', '3. Non-refundable situations'),
    items: [
      L('已正常交付激活且持续提供云端收件箱服务的订阅周期，不支持无理由全额退费。', 'Successfully provisioned subscriptions operating normally are not eligible for no-reason full refunds.'),
      L('因订阅到期未续订进入宽限期导致暂停收信，或因特定第三方平台自身规则限制发送通知（号码本身云端收件箱功能正常）的情况，不属于平台故障。', 'Reception pauses caused by letting a subscription expire into the grace period, or third-party platforms choosing not to send messages while your cloud inbox operates normally, are not platform defects.'),
      L('因违反服务条款与合规使用声明（如欺诈、垃圾信息或违法用途）被终止服务的账户不予退款。', 'Accounts terminated for violating our Terms of Service or Acceptable Use Policy (such as fraud or unlawful use) are ineligible for refunds.'),
    ],
  },
  {
    id: 'process',
    title: L('4. 退款申请流程与到账时限（3–7 个工作日）', '4. How to request & processing timeframe (3–7 business days)'),
    items: [
      L(`申请方式：请使用注册邮箱发送邮件至 ${SUPPORT.email}，注明【退款申请】，并提供您的订单号（Order No.）、付款日期与问题描述。`, `How to apply: email ${SUPPORT.email} from your registered account email with subject "Refund Request", including your order number, payment date, and a brief explanation.`),
      L(`审核时效：客服工作时间为 ${SUPPORT.hoursZh}，我们将在收到申请后的工作日 24 小时内完成核实并邮件回复结果。`, `Review SLA: our support hours are ${SUPPORT.hoursEn}. We verify requests and respond within 24 hours on business days.`),
      L('到账时限：审核通过后，退款将按原支付路径退回您的原支付方式，通常在 3–7 个工作日内到账（具体入账时间视发卡行或支付机构清算周期而定）。', 'Processing time: once approved, refunds are returned to your original payment method within 3–7 business days (exact posting depends on your card issuer or payment provider).'),
    ],
  },
];

export default function LegalPage({ kind }: { kind: 'terms' | 'privacy' | 'refund' }) {
  const isTerms = kind === 'terms';
  const isPrivacy = kind === 'privacy';
  const isRefund = kind === 'refund';
  useTitle(isTerms ? L('服务条款与合规声明', 'Terms of Service') : isPrivacy ? L('隐私政策', 'Privacy Policy') : L('退款政策', 'Refund Policy'));
  const sections = isTerms ? TERMS : isPrivacy ? PRIVACY : REFUND;

  return <PublicLayout>
    <main className="ol-main ol-narrow ol-legal">
      <header className="ol-page-head">
        <div>
          <p className="ol-legal-kicker">{isTerms ? L('[ 条款与合规 / TERMS OF SERVICE ]', '[ LEGAL / TERMS OF SERVICE ]') : isPrivacy ? L('[ 隐私说明 / PRIVACY POLICY ]', '[ LEGAL / PRIVACY POLICY ]') : L('[ 退款保障 / REFUND POLICY ]', '[ LEGAL / REFUND POLICY ]')}</p>
          <h1>{isTerms ? L('服务条款与合规使用声明', 'Terms of Service & Acceptable Use') : isPrivacy ? L('隐私政策', 'Privacy Policy') : L('退款政策', 'Refund Policy')}</h1>
          <p>{L(`最后更新：${UPDATED} · OwnLine（getownline.com）· 客服邮箱：${SUPPORT.email} · 服务时间：${SUPPORT.hoursZh}`, `Last updated: ${UPDATED} · OwnLine (getownline.com) · Support: ${SUPPORT.email} · ${SUPPORT.hoursEn}`)}</p>
        </div>
        <div className="ol-row">
          <a className={`ol-btn ol-btn-sm ${isTerms ? 'ol-btn-primary' : 'ol-btn-ghost'}`} href="/terms">{L('服务条款', 'Terms')}</a>
          <a className={`ol-btn ol-btn-sm ${isPrivacy ? 'ol-btn-primary' : 'ol-btn-ghost'}`} href="/privacy">{L('隐私政策', 'Privacy')}</a>
          <a className={`ol-btn ol-btn-sm ${isRefund ? 'ol-btn-primary' : 'ol-btn-ghost'}`} href="/refund">{L('退款政策', 'Refunds')}</a>
        </div>
      </header>

      <div className="ol-legal-body">
        {sections.map(section => <section key={section.title} id={section.id} className="ol-legal-sec">
          <h2>{section.title}</h2>
          <ul>{section.items.map(text => <li key={text}>{text}</li>)}</ul>
        </section>)}
      </div>

      <footer className="ol-legal-foot">
        <p>{L(`对条款、账单、退款或隐私有任何疑问？请发邮件至 ${SUPPORT.email}（${SUPPORT.hoursZh}）。`, `Questions about terms, billing, refunds, or privacy? Email ${SUPPORT.email} (${SUPPORT.hoursEn}).`)}</p>
        <div className="ol-row">
          <SupportLink className="ol-btn ol-btn-primary ol-btn-sm" />
          <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/">{L('返回首页', 'Back to home')}</a>
        </div>
      </footer>
    </main>
  </PublicLayout>;
}
