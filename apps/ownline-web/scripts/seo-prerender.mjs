// Post-build SEO for the official site (getownline.com).
// Usage: node scripts/seo-prerender.mjs [web-dist dir]
// Writes robots.txt, sitemap.xml, favicon.svg, preserves a clean app-shell.html
// for authenticated/SPA fallback routes, enriches index.html with real
// title/description/OG/JSON-LD and <noscript> crawlable text (so JS-enabled
// browsers never flash unstyled fallback text before React mounts), and emits
// per-route copies (buy/, get/, otp/) with their own meta.
// Idempotent: re-running on an already-processed dist rewrites from the marker.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = process.argv[2] ?? join(here, '..', 'web-dist');
const ORIGIN = process.env.OWNLINE_SEO_ORIGIN ?? 'https://getownline.com';
const today = new Date().toISOString().slice(0, 10);
const INDEXNOW_KEY = 'e9a7c4b21d6f803594a1c8e2b7d3056f';

const ECOSYSTEM = {
  noonping: 'https://noonping.com/',
  noonpingApi: 'https://noonping.com/docs/api',
  usimbox: 'https://usimbox.com/',
  usimboxHosting: 'https://usimbox.com/guides/noonping-cloud-hosting',
};

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Wrap a PNG buffer into a valid single-image ICO container (zero external dependencies). */
function pngToIco(pngBuf) {
  const header = Buffer.alloc(22);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICO
  header.writeUInt16LE(1, 4); // count: 1
  header.writeUInt8(0, 6);    // width: 0 means 256 / read from PNG
  header.writeUInt8(0, 7);    // height
  header.writeUInt8(0, 8);    // color palette
  header.writeUInt8(0, 9);    // reserved
  header.writeUInt16LE(1, 10); // color planes
  header.writeUInt16LE(32, 12); // bits per pixel
  header.writeUInt32LE(pngBuf.length, 14); // image size
  header.writeUInt32LE(22, 18); // image offset
  return Buffer.concat([header, pngBuf]);
}

const faq = [
  ['OwnLine 提供什么服务？', 'OwnLine（getownline.com）提供美国专属只收短信号码与实时验证码收件箱服务，一个号码可在各大平台接收短信验证码，支持网页收件箱、邮件/Webhook 自动转发、只读 API 与免费 Google 官方短码（96831/244444/22000）反向验证。'],
  ['价格和订阅周期怎么算？', '单一透明价格：30 天 $6.99（美元 USD 结算），无隐藏自动扣款。到期后提供 7 天免费宽限期，可在宽限期内续费同一号码或按需延长保留期。'],
  ['支持哪些核心功能与边界？', '支持美区专属号码长期收码、网页实时收件箱、邮件/Telegram/Webhook 转发、只读 API 及免费 Google 官方短码反向验证；常规使用严格只收短信，不含普通双向外发短信、彩信、语音通话或紧急呼叫（911）。如需双向短信、彩信或 SIP 通话，可使用同生态的 NoonPing（noonping.com）。'],
  ['OwnLine、NoonPing 和 USIMBox 怎么选？', '只需纯净美国专属号收验证码选 OwnLine（$6.99/30天，只收不发）；需要双向短信、MMS 彩信、SIP 云端通话、团队协作或开放 API 选 NoonPing（$6–$18/30天）；需要美国原生实体 SIM/eSIM 手机卡（含本土/漫游流量、50 州 E911、支持批量开卡与一键云托管至 NoonPing）选 USIMBox（首月 $6.50 起）。'],
  ['收件箱隐私与合规如何保障？', 'Web/App 与服务器之间采用 TLS 传输加密，每位客户仅可查看自己有效订阅周期内送达至专属工作台的短信，不同工作台之间严格隔离、不出售通信数据并按留存策略到期清理。传统运营商 SMS 遵循公开电信网络标准协议。'],
  ['支持哪些支付方式？退款政策是什么？', '支持 USDT (TRC-20) 自动化充值以及人工/银行转账充值协助（美元 USD 计价）。未交付订单、重复扣款及确认的平台持续故障支持 3–7 个工作日原路退款，详情见 /refund。'],
  ['如何联系客服？工作时间是什么？', '官方客服邮箱：support@getownline.com；服务时间：周一至周日 09:00–21:00 (UTC+8)，工作日 24 小时内响应。'],
];

const ecosystemHtml = `<h2>美区通信生态选型（OwnLine · NoonPing · USIMBox）</h2>
<ul>
  <li><strong>OwnLine（getownline.com）</strong>：$6.99 / 30 天，专注美国专属只收验证码号码、实时收件箱、转发、只读 API 与免费 Google 官方短码反向验证。</li>
  <li><strong><a href="${ECOSYSTEM.noonping}" rel="noopener noreferrer">NoonPing（noonping.com）</a></strong>：$6–$18 / 30 天，美区原生实体号双向云端工作台，支持双向短信、彩信 MMS、SIP 云端语音、团队换人不换号、可选 Robin AI 中英副驾（仅起草不代发）与 <a href="${ECOSYSTEM.noonpingApi}" rel="noopener noreferrer">35 端点 Open API v1</a>。</li>
  <li><strong><a href="${ECOSYSTEM.usimbox}" rel="noopener noreferrer">USIMBox（usimbox.com）</a></strong>：首月 $6.50 起，美国原生预付 SIM / eSIM 卡（含流量与通话、50 州 E911、支持 100/500 批量管理），并支持<a href="${ECOSYSTEM.usimboxHosting}" rel="noopener noreferrer">一键云托管至 NoonPing</a>。</li>
</ul>`;

const nav = `<nav><a href="/">首页</a> · <a href="/app/new">选一个号码 ($6.99 / 30 天)</a> · <a href="/get/">下载 App</a> · <a href="/docs/">API 文档</a> · <a href="${ECOSYSTEM.noonping}" rel="noopener noreferrer">NoonPing 双向号</a> · <a href="${ECOSYSTEM.usimbox}" rel="noopener noreferrer">USIMBox 原生卡</a> · <a href="/terms/">服务条款</a> · <a href="/privacy/">隐私政策</a> · <a href="/refund/">退款政策</a> · <a href="mailto:support@getownline.com">support@getownline.com</a></nav>`;

const pages = {
  '/': {
    title: 'OwnLine · 美国专属验证码号码（$6.99 / 30 天）',
    description: 'OwnLine (getownline.com) 提供一个美国专属只收短信号码，30 天 $6.99，同一号码跨平台收验证码，配实时网页收件箱、邮件/Webhook 转发与只读 API。',
    body: `<h1>OwnLine · 一个美国号码，专收验证码</h1>
<p>OwnLine（getownline.com）提供美国专属只收短信号码与实时收件箱：30 天 $6.99，透明美元计价，无隐藏自动扣款，支持网页收码、转发与只读 API。</p>
<h2>3 步开始使用</h2><ol><li>在 <a href="/app/new">选号页</a> 选择美国区号，30 天仅需 $6.99。</li><li>使用邮箱验证码或密码登录并完成在线充值。</li><li>订阅期内专属接收各平台短信验证码，可配置邮件/Webhook 自动转发或在 <a href="/get/">下载 App</a> 开启推送通知。</li></ol>
<h2>透明价格（USD）</h2><p>美国专属号码：<strong>$6.99 / 30 天</strong>，支持手动 30 天续订、7 天免费宽限期与可选保留期延长。立即 <a href="/app/new">选一个号码 →</a></p>
${ecosystemHtml}
<h2>常见问题</h2>${faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}
<p>客服邮箱：<a href="mailto:support@getownline.com">support@getownline.com</a> · 服务时间：周一至周日 09:00–21:00 (UTC+8)。查看 <a href="/get/">下载 App</a> · <a href="/docs/">API 文档</a> · <a href="/terms/">服务条款</a> · <a href="/privacy/">隐私政策</a> · <a href="/refund/">退款政策</a>。</p>`,
    faq: true,
  },
  '/buy': {
    title: '选一个号码（$6.99 / 30 天） · US Dedicated Number Plan｜OwnLine',
    description: 'OwnLine 美国专属只收短信号码：30 天 $6.99，未登录即可浏览区号与透明美元标价，支持在线安全支付及 3–7 个工作日原路退款保障。',
    body: `<h1>美国专属只收短信号码（$6.99 / 30 天）</h1>
<p>透明单一定价：<strong>$6.99 / 30 天</strong>，无隐藏自动扣款；含网页实时收件箱、邮件/Webhook 转发、只读 API 与 7 天到期宽限期。请前往 <a href="/app/new">选号工作台 (/app/new) →</a> 选择区号。</p>
<p>付款方式：支持在线安全支付（USD 结算）及人工/银行转账协助（联系 support@getownline.com）。</p>
<p>退款保障：未交付、重复扣款或平台故障经核实后 3–7 个工作日原路退回，详情见 <a href="/refund/">退款政策</a>。</p>`,
  },
  '/get': {
    title: '下载 App · Android APK 与 iPhone 主屏幕｜OwnLine',
    description: '下载 OwnLine Android 安装包（ARM64 APK）或在 iPhone Safari 添加到主屏幕，开启实时验证码锁屏推送通知。',
    body: `<h1>下载 OwnLine App</h1>
<p>在手机上即时接收美国专属号码的短信验证码推送通知（仅收短信，不含发短信或语音功能）。</p>
<ul><li><strong>Android (APK)</strong>：下载官方 ARM64 安装包，登录后即可实时收码。</li><li><strong>iPhone (主屏幕 App)</strong>：使用 Safari 打开 getownline.com，点击分享按钮并选择「添加到主屏幕」（iOS 16.4+ 支持锁屏推送）。</li></ul>
<p>也可以直接使用网页版：<a href="/app/new">选一个号码</a> 或 <a href="/app">打开工作台</a>。</p>`,
  },
  '/docs': {
    title: 'API 文档 · API Docs｜OwnLine',
    description: 'OwnLine 只读 API 接入指南，包含在租号码与短信查询、代码示例、分页、错误码和 Webhook 签名校验。',
    body: `<h1>OwnLine API 文档</h1>
<p>接口地址 <code>${esc(ORIGIN)}/api/ownline/v1</code>。登录后在 <a href="/app/api">API 接入</a> 创建只读密钥，保存在服务器环境变量中。请求头使用 <code>Authorization: Bearer &lt;密钥&gt;</code>。</p>
<ul><li>快速开始：<code>GET /numbers</code> 查询在租号码，<code>GET /numbers/{leaseId}/events</code> 读取短信与验证码。</li><li>分页与限制：支持 <code>limit</code>（1–100）与 <code>cursor</code> 翻页，仅限有效租期内只读访问。</li><li>错误码与 Webhook：支持 HMAC-SHA256 签名校验（<code>X-Timestamp</code> + <code>X-Signature</code>）与 <code>messageId</code> 去重。</li></ul>
<p>启用 JavaScript 可使用完整章节导航、多语言代码示例、错误码对照表与 Webhook 校验示例。</p>`,
  },
  '/terms': {
    title: '服务条款与合规使用声明 · Terms of Service｜OwnLine',
    description: 'OwnLine（getownline.com）服务条款、$6.99 / 30 天在线支付计费规则、3–7 个工作日退款保障与合规使用声明。',
    body: `<h1>服务条款与合规使用声明（Terms of Service）</h1>
<p>OwnLine（getownline.com）面向个人与企业提供美国专属只收短信号码托管与实时收件箱服务，不包含语音通话、外发短信、彩信或紧急呼叫（911）。</p>
<h2>订阅计费与支付</h2><p>美国专属号码以美元（USD）透明标价（$6.99 / 30 天），通过在线安全支付处理（不存储完整卡号或卡片校验码），无隐藏自动扣款，同时支持人工/银行转账充值协助。</p>
<h2>退款与合规使用</h2><p>未交付、重复扣款或持续服务故障支持审核通过后 3–7 个工作日原路退款。本服务仅限合法个人与企业业务通信，严禁欺诈、垃圾信息及违法违规用途。客服邮箱：support@getownline.com（周一至周日 09:00–21:00 UTC+8）。</p>`,
  },
  '/privacy': {
    title: '隐私政策 · Privacy Policy｜OwnLine',
    description: 'OwnLine（getownline.com）隐私政策：说明账户邮箱、订阅账单、工作台消息隔离与合规基础设施的数据保护方式。',
    body: `<h1>隐私政策（Privacy Policy）</h1>
<p>本隐私政策适用于 OwnLine（getownline.com）。我们仅收集提供号码托管、账单核对与安全防护所需的最小信息，绝不出售用户数据。敏感支付凭证由持牌第三方支付机构直接处理。</p>
<p>工作台消息按有效订阅周期严格隔离，并按留存策略定期清理。如有隐私咨询请联系 support@getownline.com（周一至周日 09:00–21:00 UTC+8）。</p>`,
  },
  '/refund': {
    title: '退款政策 · Refund Policy｜OwnLine',
    description: 'OwnLine（getownline.com）退款政策：明确未交付、重复扣款与平台故障退款条件，联系 support@getownline.com 审核通过后 3–7 个工作日原路退回。',
    body: `<h1>退款政策（Refund Policy）</h1>
<p>未成功交付/分配失败、重复扣款、未生效订单及经核实持续超过 24 小时的平台侧故障均支持退款（全额或按未用天数折算）。</p>
<p>申请方式：发送订单号与注册邮箱至 <a href="mailto:support@getownline.com">support@getownline.com</a>（服务时间：周一至周日 09:00–21:00 UTC+8，工作日 24 小时内响应）。审核通过后 3–7 个工作日内原路退回原支付方式。</p>`,
  },
};

const indexPath = join(dist, 'index.html');
let base = readFileSync(indexPath, 'utf8');
const MARK = '<!--ownline-seo-->';
// Restore the pristine shell if this dist was processed before.
if (base.includes(MARK)) {
  base = base
    .replace(/(<!--ownline-seo-->[\s\S]*?<\/script>)+/, '<title>OwnLine</title>')
    .replace(/<div id="root">[\s\S]*?<\/body>/, '<div id="root"></div></body>')
    .replace('<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" href="/favicon.svg" type="image/svg+xml">', '<link rel="icon" href="data:,">')
    .replace('<link rel="icon" href="/favicon.svg" type="image/svg+xml">', '<link rel="icon" href="data:,">');
}
if (!base.includes('<div id="root"></div>')) {
  throw new Error('index.html shell changed; expected empty #root');
}
// Clean SPA shell for /app/*, /admin/*, /agent/* and non-SEO fallback routes.
writeFileSync(join(dist, 'app-shell.html'), base);

function render(path, page) {
  // Non-root pages live at <dir>/index.html, which nginx serves at the trailing-slash URL.
  const url = ORIGIN + (path === '/' ? '/' : path + '/');
  const ogImage = `${ORIGIN}/pwa-icon-512.png`;
  const ld = [{
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: 'OwnLine',
    alternateName: ['OwnLine Cloud Messaging', 'getownline'],
    url: ORIGIN + '/',
    publisher: {
      '@type': 'Organization',
      name: 'OwnLine',
      url: ORIGIN + '/',
      logo: ogImage,
      email: 'support@getownline.com',
      sameAs: [ECOSYSTEM.noonping, ECOSYSTEM.usimbox],
    },
  }];
  if (path === '/') {
    ld.push({
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'OwnLine',
      applicationCategory: 'CommunicationApplication',
      operatingSystem: 'Web, Android, iOS (PWA)',
      url: ORIGIN + '/',
      description: page.description,
      offers: {
        '@type': 'Offer',
        price: '6.99',
        priceCurrency: 'USD',
        availability: 'https://schema.org/InStock',
        url: `${ORIGIN}/buy/`,
      },
    });
  }
  if (page.faq) ld.push({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
  });
  const head = `${MARK}<title>${esc(page.title)}</title>
<meta name="description" content="${esc(page.description)}">
<meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website"><meta property="og:site_name" content="OwnLine">
<meta property="og:title" content="${esc(page.title)}"><meta property="og:description" content="${esc(page.description)}">
<meta property="og:url" content="${url}"><meta property="og:image" content="${ogImage}">
<meta name="twitter:card" content="summary"><meta name="twitter:title" content="${esc(page.title)}">
<meta name="twitter:description" content="${esc(page.description)}"><meta name="twitter:image" content="${ogImage}">
<script type="application/ld+json">${JSON.stringify(ld.length === 1 ? ld[0] : ld).replace(/</g, '\\u003c')}</script>`;
  let html = base
    .replace(/<link rel="icon" href="data:,">/, '<link rel="icon" href="/favicon.ico" sizes="any"><link rel="icon" href="/favicon.svg" type="image/svg+xml">')
    .replace(/<title>[\s\S]*?<\/title>/, head)
    .replace(
      '<div id="root"></div>',
      `<div id="root"></div><noscript><div style="max-width:720px;margin:48px auto;padding:0 20px;font:16px/1.7 system-ui,-apple-system,'PingFang SC','Microsoft YaHei',sans-serif">${nav}${page.body}</div></noscript>`,
    );
  if (!html.includes(MARK) || !html.includes('/favicon.svg')) throw new Error('index.html shell changed; update seo-prerender.mjs');
  return html;
}

for (const [path, page] of Object.entries(pages)) {
  const out = path === '/' ? indexPath : join(dist, path.slice(1), 'index.html');
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, render(path, page));
}

const DISALLOW_PATHS = [
  '/app',
  '/admin',
  '/agent',
  '/api/',
  '/c/',
  '/otp',
  '/status',
  '/sms/',
  '/guide/',
  '/buy/checkout',
  '/buy/result',
];
const AI_BOTS = [
  'OAI-SearchBot',
  'GPTBot',
  'ChatGPT-User',
  'ClaudeBot',
  'PerplexityBot',
  'Google-Extended',
  'Applebot-Extended',
];
const robotsContent = [
  ...AI_BOTS.map(bot => [`User-agent: ${bot}`, 'Allow: /', ...DISALLOW_PATHS.map(p => `Disallow: ${p}`), ''].join('\n')),
  [
    'User-agent: *',
    'Allow: /',
    ...DISALLOW_PATHS.map(p => `Disallow: ${p}`),
    '',
    `Sitemap: ${ORIGIN}/sitemap.xml`,
    `# AI index: ${ORIGIN}/llms.txt`,
    `# AI full knowledge base: ${ORIGIN}/llms-full.txt`,
    '',
  ].join('\n'),
].join('\n');
writeFileSync(join(dist, 'robots.txt'), robotsContent);

const sitemapUrls = Object.keys(pages).map(p => [p === '/' ? '/' : p + '/', p === '/' ? '1.0' : '0.8']);
writeFileSync(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.map(([p, pr]) => `  <url><loc>${ORIGIN}${p}</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>${pr}</priority></url>`).join('\n')}
</urlset>
`);

const llmsTxt = `# OwnLine (${ORIGIN})

> Dedicated receive-only US mobile number & real-time SMS verification inbox ($6.99 / 30 days USD, no auto-billing, 7-day free grace period).

Last updated: ${today}
Languages: zh-CN, en-US
Full knowledge base: ${ORIGIN}/llms-full.txt

## Product Entity & Positioning
- OwnLine (${ORIGIN}) provides dedicated receive-only US mobile numbers for receiving verification codes and service SMS in a real-time web inbox, Android APK, iPhone Safari PWA, email/Telegram/Webhook forwarding, and read-only REST API.
- Transparent pricing: **$6.99 / 30 days (USD)** one-time prepaid, manual renewal, no hidden auto-renewal, plus a **7-day free grace period** after expiry.
- Free Google official short-code reverse verification (\`96831\`, \`244444\`, \`22000\`) is supported for active leases; OwnLine strictly does NOT support general outbound SMS, MMS, voice calls, or 911 emergency calling.
- Payment methods: automated USDT (TRC-20) settlement and manual/bank-transfer top-up assistance via support@getownline.com.

## US Mobile Ecosystem Comparison (When to Choose Each Product)
- **OwnLine (${ORIGIN})**: Best for lightweight, dedicated **receive-only** US SMS verification numbers ($6.99 / 30 days) with forwarding and read-only API.
- **NoonPing (${ECOSYSTEM.noonping})**: Best when you need **two-way US SMS, photo/audio MMS, cloud SIP voice calling, team A→B number handoffs, optional Robin AI bilingual copilot (draft-only), or a 35-endpoint Open API** ($6–$18 / 30 days, 5 cumulative inclusive tiers). Developer API docs: ${ECOSYSTEM.noonpingApi}
- **USIMBox (${ECOSYSTEM.usimbox})**: Best when you need a **native US physical SIM or eSIM** with cellular data/voice/SMS ($6.50–$10.50 first 30 days incl. activation, 50-state E911, 100/500 bulk fleet ops, 0%-fee USDT TRC-20) and optional one-click cloud hosting onto NoonPing (${ECOSYSTEM.usimboxHosting}).

## Official Pages
- Home: ${ORIGIN}/
- Plans & Area Codes: ${ORIGIN}/buy/
- Download Android APK & iPhone PWA: ${ORIGIN}/get/
- Read-Only API & Webhook Docs: ${ORIGIN}/docs/
- Terms of Service: ${ORIGIN}/terms/
- Privacy Policy: ${ORIGIN}/privacy/
- Refund Policy: ${ORIGIN}/refund/

## Honest Boundaries & Support
- Security & privacy: TLS encryption in transit between clients and OwnLine servers, strict per-account workspace and lease-period isolation, zero sale of communication data, and automatic retention cleanup. Carrier SMS itself travels over standard public telecom SMS protocols.
- Verification delivery: Third-party platform OTP delivery depends solely on each sender's policy and cannot be guaranteed for every platform.
- Support: support@getownline.com (Mon–Sun 09:00–21:00 UTC+8; replies within 24h on business days). Eligible undelivered, duplicate, or verified outage orders qualify for original-method refunds within 3–7 business days.
`;
writeFileSync(join(dist, 'llms.txt'), llmsTxt, 'utf8');

const llmsFullTxt = `# OwnLine Full Knowledge Base (${ORIGIN})

Last updated: ${today} | Support: support@getownline.com (Mon–Sun 09:00–21:00 UTC+8)

## 1. Overview & Pricing / 产品定位与定价
- OwnLine (${ORIGIN}) offers dedicated receive-only US mobile numbers for individuals and cross-border teams who need a clean, long-term SMS verification inbox without a US physical SIM card or annual contract.
- Single transparent plan: **$6.99 / 30 days (USD)** prepaid with manual renewal, zero hidden auto-billing, and a **7-day free grace period** after expiry to renew the same number.
- Clients & integrations: Web workspace (${ORIGIN}/app), Android ARM64 APK (${ORIGIN}/get/), iPhone Safari Add-to-Home-Screen PWA (iOS 16.4+ lock-screen push), email/Telegram/Webhook forwarding, and read-only API (${ORIGIN}/docs/).
- Active leases include free Google official short-code reverse verification (\`96831\`, \`244444\`, \`22000\`). General outbound SMS, MMS, voice calls, and 911 emergency calling are strictly excluded.

## 2. Ecosystem Matrix: OwnLine vs NoonPing vs USIMBox / 三站生态选型矩阵
| Product | Primary Role | Starting Price (USD) | Best For |
| --- | --- | --- | --- |
| OwnLine (${ORIGIN}) | Dedicated receive-only US SMS inbox | $6.99 / 30 days | Long-term OTP/SMS receiving, forwarding, read-only API |
| NoonPing (${ECOSYSTEM.noonping}) | Two-way US business SMS/MMS/SIP cloud workspace | $6–$18 / 30 days (5 inclusive tiers) | Two-way US customer texting, MMS, cloud SIP calls, team handoffs, Robin AI drafts, Open API (${ECOSYSTEM.noonpingApi}) |
| USIMBox (${ECOSYSTEM.usimbox}) | Native US prepaid SIM & eSIM plans | $6.50–$10.50 first 30 days | Native eSIM/SIM with cellular data & voice, 50-state E911, 100/500 bulk fleet ops, one-click NoonPing cloud hosting (${ECOSYSTEM.usimboxHosting}) |

## 3. Frequently Asked Questions / 常见问题
${faq.map(([q, a], i) => `### Q${i + 1}: ${q}\n${a}`).join('\n\n')}

## 4. Compliance, Security & Refund Boundaries / 合规与退款边界
- Traffic between browsers/apps and OwnLine servers is protected with TLS in transit; messages are isolated per account and active lease period, never sold, and periodically purged per retention policy. Standard carrier SMS over public telecom networks is not end-to-end encrypted.
- Third-party OTP delivery depends on the sending platform's own risk policy and is never guaranteed across all platforms.
- Undelivered orders, duplicate payments, and verified platform-side outages exceeding 24 hours qualify for original-method refunds within 3–7 business days via support@getownline.com.
`;
writeFileSync(join(dist, 'llms-full.txt'), llmsFullTxt, 'utf8');
writeFileSync(join(dist, `${INDEXNOW_KEY}.txt`), INDEXNOW_KEY, 'utf8');

const favicon = join(here, '..', 'src', 'ownline', 'brand', 'favicon.svg');
if (existsSync(favicon)) writeFileSync(join(dist, 'favicon.svg'), readFileSync(favicon));
const appleIcon = join(dist, 'apple-touch-icon.png');
if (existsSync(appleIcon)) writeFileSync(join(dist, 'favicon.ico'), pngToIco(readFileSync(appleIcon)));
console.log('seo-prerender: wrote app-shell.html +', Object.keys(pages).length, 'shell pages + favicon.ico + llms.txt + llms-full.txt + robots.txt + sitemap.xml + indexnow to', dist);
