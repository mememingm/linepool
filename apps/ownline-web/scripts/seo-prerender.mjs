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

if (process.env.VITE_SITE === 'duplex') {
  await import('./noonping-seo.mjs');
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const dist = process.argv[2] ?? join(here, '..', 'web-dist');
const ORIGIN = process.env.OWNLINE_SEO_ORIGIN ?? 'https://getownline.com';
const today = new Date().toISOString().slice(0, 10);

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const faq = [
  ['OwnLine 提供什么服务？', 'OwnLine（由 Westripa, LLC 运营）提供基于美国真实运营商实体 SIM 卡的长期专属号码租赁服务（只收不发），适用于合法个人与企业的跨国短信接收、工作沟通及账号 2FA 安全验证。'],
  ['租期和续费怎么算？', '每个号码按所选首期天数计费，支持按 30 天周期手动续费，不会擅自自动扣款。到期后提供 7 天免费保留期，可在保留期内继续续费同一号码。'],
  ['能发短信或打电话吗？', '不能。OwnLine 专属号仅支持接收短信，不支持发送短信、语音通话或紧急呼叫。'],
  ['所有服务商都会下发短信吗？', '号码为真实美国运营商手机号，但特定第三方服务是否下发短信由对方规则决定，我们无法对第三方策略作出保证。'],
  ['能看到以前的短信吗？', '只能看到你租用期间收到的短信，之前和之后的都看不到。'],
  ['到期了怎么办？', '到期后有 7 天保留期，期间可以续费同一个号码；过了保留期号码会被回收。'],
  ['怎么付款？退款规则是什么？', '支持银行卡（Stripe 安全处理）以美元支付号码租期与 30 天续费服务额度。服务额度仅限用于支付 OwnLine 站内号码租赁与续费；如订单未成功分配，金额将自动退回。'],
];

const nav = `<nav><a href="/">首页</a> · <a href="/buy/">长期美国专属号</a> · <a href="/status/">线路状态</a> · <a href="/get/">下载 Android App</a> · <a href="/terms/">服务条款</a> · <a href="/privacy/">隐私政策</a> · <a href="https://wsetripa.com/">Westripa, LLC</a></nav>`;

const pages = {
  '/': {
    title: 'OwnLine · Dedicated US SIM Number Rentals | Operated by Westripa, LLC',
    description: 'OwnLine (operated by Westripa, LLC) provides dedicated real US mobile SIM number rentals (receive-only SMS) with 30-day manual renewals, strict message isolation, and secure card payments via Stripe.',
    body: `<h1>OwnLine · 美国实体手机卡长期专属号码租赁</h1>
<p>OwnLine（由 <a href="https://wsetripa.com/">Westripa, LLC</a> 全资拥有并运营）提供真实美国运营商实体 SIM 卡长期专属号码租赁服务（只收不发），支持按 30 天周期手动续费。</p>
<h2>3 步开通专属美国号码</h2><ol><li>按城市区号或时长档位挑选你的美国专属号码。</li><li>使用邮箱登录并通过银行卡（Stripe 安全处理）完成支付。</li><li>租期内整号独享，电脑网页与 Android App 实时查看短信。</li></ol>
<h2>长期美国专属号</h2><p>一卡一号一手机，租期内仅归你独享，严格隔离前后用户短信，支持 30 天手动续费与 7 天免费保留期。<a href="/buy/">挑选专属号码 →</a></p>
<p>电脑和 iPhone 网页直接可用；另有 Android 推送 App，实时接收短信通知。<a href="/get/">下载 App →</a></p>
<h2>常见问题</h2>${faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}
<p>仅限合法个人与企业通信使用，严禁欺诈与滥用。查看 <a href="/terms/">服务条款与合规声明</a> · <a href="/privacy/">隐私政策</a>。</p>`,
    faq: true,
  },
  '/buy': {
    title: '长期美国专属号码 · Dedicated US SIM Numbers｜OwnLine',
    description: '租用真实美国运营商实体手机卡长期专属号码：整号独享、按 30 天周期手动续费、7 天免费保留期，由 Westripa, LLC 旗下 OwnLine 提供。',
    body: `<h1>长期美国专属号码</h1>
<p>整号独享，租期内所有短信仅你可见，支持 30 天按月手动续费。可按美国城市区号挑选或按时长档位分配。</p>
<p>首期按号码剩余天数计价，付款后立即展示完整号码。到期后有 7 天保留期，期间可以续费同一个号码。</p>
<p>目前仅支持美国号码，专属号只接收短信，不支持发送短信或拨打电话。</p>`,
  },
  '/get': {
    title: '下载 OwnLine Android App · Dedicated US SIM Numbers',
    description: 'OwnLine Android App：配套美国专属实体手机号使用，新短信实时弹出系统通知，与网页端账号及号码同步。',
    body: `<h1>下载 OwnLine Android App</h1>
<p>专属美国实体手机号，新短信实时弹出系统通知，与网页端账号实时同步。</p>
<p>iPhone 和电脑端请直接在网页上使用。</p>`,
  },
  '/status': {
    title: '线路运行状态 · Live Line Status｜OwnLine',
    description: '查看 OwnLine 美国实体手机卡线路实时运行状态、近 24 小时与 14 天短信送达趋势及脱敏统计。',
    body: `<h1>OwnLine 线路运行动态</h1>
<p>来自 OwnLine 美国实体手机卡通道的实时短信送达统计（只收不发）：展示近 24 小时、近 7 天、近 14 天送达量及脱敏后的到达记录（隐去后 7 位号码、安全码与正文）。</p>
<p><a href="/buy/">挑选长期美国专属号 →</a></p>`,
  },
  '/terms': {
    title: '服务条款与合规使用声明 · Terms of Service｜OwnLine',
    description: 'OwnLine（Westripa, LLC 旗下）服务条款、退款规则与合规使用声明：真实美国实体手机卡长期专属号码租赁服务，支持 30 天手动续费，严禁欺诈与滥用。',
    body: `<h1>服务条款与合规使用声明（Terms of Service）</h1>
<p>OwnLine（getownline.com）由 Westripa, LLC（wsetripa.com）全资拥有并运营，提供美国实体手机卡的长期专属号码只读短信接收租赁服务，不支持发送短信或拨打电话。</p>
<h2>计费与退款规则</h2><p>银行卡付款由 Stripe 安全处理（账单商户名 WESTRIPA, LLC），账户服务额度仅用于支付 OwnLine 号码租期与 30 天手动续费。未成功分配的订单自动全额退回；对账单或未消费额度有疑问可随时联系客服核实处理。</p>
<h2>合规使用声明</h2><p>本服务仅限合法的个人或企业跨国通信、研发测试及合规账号管理，严禁用于电信诈骗、洗钱、垃圾信息、恶意批量注册或任何违法违规用途。一经发现将立即中止服务并封禁账号。</p>`,
  },
  '/privacy': {
    title: '隐私政策 · Privacy Policy｜OwnLine',
    description: 'OwnLine（Westripa, LLC 旗下）隐私政策：说明账户邮箱、订单记录、短信隔离保留期及 Stripe 支付与安全基础设施的数据处理方式。',
    body: `<h1>隐私政策（Privacy Policy）</h1>
<p>本隐私政策适用于 Westripa, LLC 旗下 OwnLine（getownline.com）。我们仅收集提供号码租赁、账户管理、账单核对与安全防护所需的最小信息。银行卡号由 Stripe 直接处理，OwnLine 不保存银行卡号或安全码。</p>
<p>短信内容严格按租期隔离，前后用户互不可见，并按保留策略定期清理。我们不出售用户个人数据。</p>`,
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
    '@context': 'https://schema.org', '@type': 'WebSite', name: 'OwnLine', alternateName: ['OwnLine by Westripa, LLC', 'getownline'], url: ORIGIN + '/',
    publisher: { '@type': 'Organization', name: 'Westripa, LLC', url: 'https://wsetripa.com/' },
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
