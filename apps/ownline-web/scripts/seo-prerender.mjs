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
import { writeContentPages } from './seo-content.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const dist = process.argv[2] ?? join(here, '..', 'web-dist');
const ORIGIN = process.env.OWNLINE_SEO_ORIGIN ?? 'https://getownline.com';
const today = new Date().toISOString().slice(0, 10);

const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const faq = [
  ['一次性接码和长期专属号有什么区别？', '一次性接码：用邮箱验证码登录后，按平台买一次验证码，15 分钟内收到才扣钱，适合只用一次的账号。长期专属号：整个号码归你，租期内所有短信都能收，适合要反复登录、找回的账号。'],
  ['一次性接码没收到怎么办？', '15 分钟内没收到验证码，钱全额退回余额，可以直接换一个号码再买。'],
  ['能发短信吗？', '不能。专属号只接收短信。'],
  ['所有平台都能用吗？', '号码是真实美国手机号，但收不收由各平台自己的规则决定，我们没法保证。'],
  ['能看到以前的短信吗？', '只能看到你租用期间收到的短信，之前和之后的都看不到。'],
  ['到期了怎么办？', '到期后有 7 天保留期，期间可以续费同一个号码；过了保留期号码会被回收。'],
  ['怎么付款？', '先充值美元余额（支持银行卡和 USDT，按 1:1 计入美元余额），下单时直接从余额扣除；余额长期有效，不支持提现。'],
];

const nav = `<nav><a href="/">首页</a> · <a href="/otp/">一次性接码</a> · <a href="/buy/">长期美国专属号</a> · <a href="/status/">实时状态</a> · <a href="/sms/">支持的平台</a> · <a href="/guide/not-receiving-sms-code/">收不到验证码怎么办</a> · <a href="/get/">下载 Android App</a> · <a href="/terms/">服务条款</a> · <a href="/privacy/">隐私政策</a></nav>`;

const pages = {
  '/': {
    title: 'OwnLine 专属号 · 美国手机号接码平台｜一次性接码 · 长期美国专属号码',
    description: 'OwnLine 美国手机号接码平台：真实美国实体手机卡，一卡一号一手机，号码纯净、风控率低。一次性接码 $0.10 起，15 分钟没收到自动全退；长期美国专属号码整号独享可续费。支持银行卡与 USDT 充值。',
    body: `<h1>OwnLine 专属号：美国手机号接码平台</h1>
<p>一次性接码（$0.10 起）和长期美国专属号码，两种方式收短信验证码，电脑和手机网页直接可用。</p>
<h2>3 步开始收码</h2><ol><li>邮箱验证登录并充值美元余额（支持银行卡 / USDT，余额长期有效）。</li><li>按平台选择一次性接码，或按美国区号挑选长期专属号。</li><li>网页或 Android App 实时接收验证码；一次性接码 15 分钟未收到自动全额退回余额。</li></ol>
<h2>为什么我们的号码更干净</h2><p>真实美国运营商实体手机卡，不是虚拟号（VoIP）：一卡一号一手机，独立硬件隔离，注册 ChatGPT、Telegram、X 等主流平台风控率更低。一次性接码 15 分钟未收到自动原路退回余额，余额长期有效。</p>
<h2>一次性接码</h2><p>$0.10 起 / 条，邮箱验证即可下单，15 分钟没收到全退。<a href="/otp/">马上接码 →</a></p>
<h2>长期美国专属号</h2><p>整号独享，租期内所有短信都收，可按月续费，7 天保留期，可按区号挑选号码。<a href="/buy/">挑一个号码 →</a></p>
<p>电脑和 iPhone 网页直接可用；另有 Android 推送 App，验证码到了直接弹通知。<a href="/get/">下载 App →</a></p>
<h2>按平台接码</h2><p><a href="/sms/chatgpt/">ChatGPT</a> · <a href="/sms/telegram/">Telegram</a> · <a href="/sms/whatsapp/">WhatsApp</a> · <a href="/sms/google/">Google</a> · <a href="/sms/tiktok/">TikTok</a> · <a href="/sms/discord/">Discord</a> · <a href="/sms/twitter/">X（推特）</a> · <a href="/sms/instagram/">Instagram</a> · <a href="/sms/">全部平台和价格 →</a></p>
<h2>常见问题</h2>${faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}
<p>仅限合法业务验证，严禁欺诈与滥用。查看 <a href="/terms/">服务条款与合规声明</a> · <a href="/privacy/">隐私政策</a>。</p>`,
    faq: true,
  },
  '/otp': {
    title: '一次性接码 · 美国手机号收验证码｜OwnLine 专属号',
    description: '用美国手机号一次性接收短信验证码：邮箱验证即可下单，选择平台后获取号码，15 分钟内没收到验证码全额退回余额。',
    body: `<h1>一次性接码：美国手机号收短信验证码</h1>
<p>邮箱验证即可下单，15 分钟没收到全额退回。收一个验证码就能下单；新邮箱会自动开通账户，退款和订单都留在这个账户里，换设备也能找回。</p>
<p>支持 USDT 付款，付款到账后自动下单并打开取码链接。</p>`,
  },
  '/buy': {
    title: '长期美国专属号码 · 按区号选号｜OwnLine 专属号',
    description: '租一个长期美国专属手机号码：整号独享，租期内所有短信验证码都能收，可按区号和城市挑号，到期可续费，7 天保留期。',
    body: `<h1>长期美国专属号码</h1>
<p>整号独享，租期内所有短信都收，可续费。按区号选号码，区号大致对应城市；也可以不限区号随机分配。</p>
<p>首期 = 号码剩余天数，越短越便宜，付款后立即展示完整号码。到期后有 7 天保留期，期间可以续费同一个号码。</p>
<p>目前仅支持美国号码，专属号只接收短信，不能发短信或打电话。</p>`,
  },
  '/get': {
    title: '下载 OwnLine Android App · 美国号码收验证码',
    description: 'OwnLine Android App：专属美国号码，实时接收短信验证码，验证码到了直接弹通知。iPhone 暂不支持，可在网页上注册使用。',
    body: `<h1>下载 OwnLine Android App</h1>
<p>专属美国号码，实时接收短信验证码，验证码到了直接弹通知。</p>
<p>iPhone 暂不支持，请在网页上注册。</p>`,
  },
  '/status': {
    title: '实时收码状态与每日收信量 · Live SMS Status｜OwnLine 专属号',
    description: '查看 OwnLine 美国实体手机卡实时收码状态、近 24 小时与每日收信量趋势、热门收码平台及严格脱敏的实时到达动态。',
    body: `<h1>OwnLine 实时收码动态与每日收信量</h1>
<p>来自 OwnLine 美国实体手机卡通道的实时收信统计（只收不发）：展示近 24 小时、近 7 天、近 14 天每日收信量及脱敏后的实时到达记录（隐去后 7 位号码、验证码与正文）。</p>
<p><a href="/otp/">去一次性接码 →</a> · <a href="/buy/">挑选长期美国专属号 →</a></p>`,
  },
  '/terms': {
    title: '服务条款与合规使用声明 · Terms of Service｜OwnLine 专属号',
    description: 'OwnLine 服务条款、退款规则与合规使用声明：真实美国实体手机卡只读收码服务，支持银行卡与 USDT 充值，一次性接码 15 分钟未收到自动全退，严禁用于欺诈与滥用。',
    body: `<h1>服务条款与合规使用声明（Terms of Service）</h1>
<p>OwnLine 提供美国实体手机卡的只读短信接收服务（一次性接码与长期专属号），不支持发送短信或拨打电话。</p>
<h2>充值与退款规则</h2><p>支持银行卡（Stripe）与 USDT 充值美元余额，余额长期有效且不可提现。一次性接码 15 分钟未收到验证码自动全额退回余额；长期专属号到期后提供 7 天保留期，保号费用不退。</p>
<h2>合规使用声明</h2><p>本服务仅限合法的个人或企业业务注册验证与研发测试，严禁用于电信诈骗、洗钱、垃圾信息、恶意刷号或任何违法违规用途。一经发现将立即中止服务并封禁账号。</p>`,
  },
  '/privacy': {
    title: '隐私政策 · Privacy Policy｜OwnLine 专属号',
    description: 'OwnLine 隐私政策：说明账户邮箱、订单与充值记录、短信隔离保留期及第三方支付（Stripe）与安全基础设施的数据处理方式。',
    body: `<h1>隐私政策（Privacy Policy）</h1>
<p>我们仅收集提供接码、账户管理、充值核对与安全防刷所需的最小信息。银行卡号由 Stripe 直接处理，OwnLine 不保存银行卡号或安全码。</p>
<p>短信内容严格按租期和订单隔离，前后用户互不可见，并按保留策略定期清理。我们不出售用户个人数据。</p>`,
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
    '@context': 'https://schema.org', '@type': 'WebSite', name: 'OwnLine 专属号', alternateName: ['OwnLine', 'getownline'], url: ORIGIN + '/',
  }];
  if (page.faq) ld.push({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
  });
  const head = `${MARK}<title>${esc(page.title)}</title>
<meta name="description" content="${esc(page.description)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website"><meta property="og:site_name" content="OwnLine 专属号">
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
Disallow: /buy/checkout
Disallow: /buy/result

Sitemap: ${ORIGIN}/sitemap.xml
`);

const contentPaths = await writeContentPages(dist, ORIGIN);
const sitemapUrls = [
  ...Object.keys(pages).map(p => [p === '/' ? '/' : p + '/', p === '/' ? '1.0' : '0.8']),
  ...contentPaths.map(p => [p, '0.7']),
];
writeFileSync(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls.map(([p, pr]) => `  <url><loc>${ORIGIN}${p}</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>${pr}</priority></url>`).join('\n')}
</urlset>
`);

const favicon = join(here, '..', 'src', 'ownline', 'brand', 'favicon.svg');
if (existsSync(favicon)) writeFileSync(join(dist, 'favicon.svg'), readFileSync(favicon));
console.log('seo-prerender: wrote app-shell.html +', Object.keys(pages).length, 'shell pages +', contentPaths.length, 'content pages + robots.txt + sitemap.xml to', dist);
