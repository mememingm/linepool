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

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const faq = [
  ['OwnLine 提供什么服务？', 'OwnLine（getownline.com）是面向出海个人与跨境企业团队的美区云端工作号码与消息收件箱 SaaS 订阅平台，提供长期号码托管、网页消息收件箱、邮件/Webhook 转发与团队协作通知管理。'],
  ['订阅周期和续费怎么算？', '所有套餐以美元（USD）按选定首期或 30 天周期计费，不开启隐藏自动扣款。到期后提供 7 天免费宽限期，可在宽限期内手动续订同一号码。'],
  ['支持哪些核心功能？', '支持美区云端工作号码长期托管、网页实时收件箱、邮件转发、Webhook 推送及只读 API 集成；不支持外发短信、语音通话或紧急呼叫（911）。'],
  ['收件箱隐私如何保障？', '每位客户仅可查看自己有效订阅周期内送达至专属工作台的业务消息，不同工作台之间数据严格隔离。'],
  ['支持哪些支付方式？退款政策是什么？', '支持在线安全支付（美元 USD 结算）以及面向企业与老客户的人工/银行转账续费协助。未交付订单、重复扣款及确认的平台持续故障支持 3–7 个工作日原路退款，详情见 /refund。'],
  ['如何联系客服？工作时间是什么？', '官方客服邮箱：support@getownline.com；服务时间：周一至周日 09:00–21:00 (UTC+8)，工作日 24 小时内响应。'],
];

const nav = `<nav><a href="/">首页</a> · <a href="/buy/">套餐与价格</a> · <a href="/terms/">服务条款</a> · <a href="/privacy/">隐私政策</a> · <a href="/refund/">退款政策</a> · <a href="mailto:support@getownline.com">support@getownline.com</a></nav>`;

const pages = {
  '/': {
    title: 'OwnLine · Cloud US Business Numbers & Message Inbox SaaS',
    description: 'OwnLine (getownline.com) provides cloud US business number hosting and a team message inbox SaaS for cross-border professionals and teams, with transparent USD subscription plans, email/webhook forwarding, and secure online payment.',
    body: `<h1>OwnLine · 美区云端工作号码与消息收件箱 SaaS</h1>
<p>OwnLine（getownline.com）面向出海个人与企业团队提供美区云端工作号码长期托管、网页消息收件箱及邮件/Webhook 团队转发订阅服务。</p>
<h2>3 步开通美区云端工作号码</h2><ol><li>在公开价格页选择美区城市区号与订阅周期（美元 USD 清晰标价）。</li><li>使用邮箱登录并通过在线安全支付（或人工/银行转账协助）完成订阅。</li><li>订阅期内独立专属，在任意浏览器查收业务消息或配置邮件/Webhook 自动转发。</li></ol>
<h2>公开订阅价格（USD）</h2><p>按期直付，无隐藏自动续费：首期短周期套餐 $3.90 USD 起，30 天标准订阅 $9.90 USD 起，支持手动 30 天续订与 7 天宽限期。<a href="/buy/">查看完整套餐与实时价格 →</a></p>
<h2>常见问题</h2>${faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}
<p>客服邮箱：<a href="mailto:support@getownline.com">support@getownline.com</a> · 服务时间：周一至周日 09:00–21:00 (UTC+8)。查看 <a href="/terms/">服务条款</a> · <a href="/privacy/">隐私政策</a> · <a href="/refund/">退款政策</a>。</p>`,
    faq: true,
  },
  '/buy': {
    title: '套餐与价格（USD） · Cloud US Business Number Plans｜OwnLine',
    description: '未登录即可查看 OwnLine 美区云端工作号码公开美元（USD）套餐价格、周期与团队转发权益，支持在线安全支付及 3–7 个工作日原路退款保障。',
    body: `<h1>美区云端工作号码订阅套餐（USD）</h1>
<p>公开美元（USD）标价，未登录即可查看完整周期与权益：首期档位 $3.90–$9.90 USD，按月手动续订，含网页云端收件箱、邮件/Webhook 转发与 7 天到期宽限期。</p>
<p>付款方式：支持在线安全支付（USD 结算）及企业/老客户人工银行转账续费协助（联系 support@getownline.com）。</p>
<p>退款保障：未交付、重复扣款或平台故障经核实后 3–7 个工作日原路退回原支付方式，详情见 <a href="/refund/">退款政策</a>。</p>`,
  },
  '/terms': {
    title: '服务条款与合规使用声明 · Terms of Service｜OwnLine',
    description: 'OwnLine（getownline.com）服务条款、在线支付计费规则、3–7 个工作日退款保障与企业 SaaS 合规使用声明。',
    body: `<h1>服务条款与合规使用声明（Terms of Service）</h1>
<p>OwnLine（getownline.com）面向出海个人与跨境企业提供美区云端工作号码托管与消息收件箱 SaaS 订阅服务，不包含语音通话、外发短信或紧急呼叫（911）。</p>
<h2>订阅计费与支付</h2><p>站内套餐以美元（USD）透明标价，通过在线安全支付处理（不存储完整卡号或卡片校验码），无隐藏自动扣款，同时支持人工/银行转账续费协助。</p>
<h2>退款与合规使用</h2><p>未交付、重复扣款或持续服务故障支持审核通过后 3–7 个工作日原路退款。本服务仅限合法个人与企业业务通信，严禁欺诈、垃圾信息及违法违规用途。客服邮箱：support@getownline.com（周一至周日 09:00–21:00 UTC+8）。</p>`,
  },
  '/privacy': {
    title: '隐私政策 · Privacy Policy｜OwnLine',
    description: 'OwnLine（getownline.com）隐私政策：说明账户邮箱、订阅账单、工作台消息隔离与合规基础设施的数据保护方式。',
    body: `<h1>隐私政策（Privacy Policy）</h1>
<p>本隐私政策适用于 OwnLine（getownline.com）。我们仅收集提供云端工作号码托管、账单核对与安全防护所需的最小信息，绝不出售用户数据。敏感支付凭证由持牌第三方支付机构直接处理。</p>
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
    .replace(/(<!--ownline-seo-->[\s\S]*?<\/script>)+/, '<title>正在加载 · Loading</title>')
    .replace(/<div id="root">[\s\S]*?<\/body>/, '<div id="root"></div></body>')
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
  const ld = [{
    '@context': 'https://schema.org', '@type': 'WebSite', name: 'OwnLine', alternateName: ['OwnLine Cloud Messaging', 'getownline'], url: ORIGIN + '/',
    publisher: { '@type': 'Organization', name: 'OwnLine', url: ORIGIN + '/', email: 'support@getownline.com' },
  }];
  if (page.faq) ld.push({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
  });
  const head = `${MARK}<title>${esc(page.title)}</title>
<meta name="description" content="${esc(page.description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website"><meta property="og:site_name" content="OwnLine">
<meta property="og:title" content="${esc(page.title)}"><meta property="og:description" content="${esc(page.description)}">
<meta property="og:url" content="${url}"><meta name="twitter:card" content="summary">
<script type="application/ld+json">${JSON.stringify(ld.length === 1 ? ld[0] : ld).replace(/</g, '\\u003c')}</script>`;
  let html = base
    .replace(/<link rel="icon" href="data:,">/, '<link rel="icon" href="/favicon.svg" type="image/svg+xml">')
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

writeFileSync(join(dist, 'robots.txt'), `User-agent: *
Allow: /
Disallow: /app
Disallow: /admin
Disallow: /agent
Disallow: /api/
Disallow: /c/
Disallow: /otp
Disallow: /status
Disallow: /get
Disallow: /sms/
Disallow: /guide/
Disallow: /buy/checkout
Disallow: /buy/result

Sitemap: ${ORIGIN}/sitemap.xml
`);

const sitemapUrls = Object.keys(pages).map(p => [p === '/' ? '/' : p + '/', p === '/' ? '1.0' : '0.8']);
writeFileSync(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.map(([p, pr]) => `  <url><loc>${ORIGIN}${p}</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>${pr}</priority></url>`).join('\n')}
</urlset>
`);

const favicon = join(here, '..', 'src', 'ownline', 'brand', 'favicon.svg');
if (existsSync(favicon)) writeFileSync(join(dist, 'favicon.svg'), readFileSync(favicon));
console.log('seo-prerender: wrote app-shell.html +', Object.keys(pages).length, 'shell pages + robots.txt + sitemap.xml to', dist);
