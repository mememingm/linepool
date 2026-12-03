// Static SEO content pages for getownline.com: per-platform landing pages (/sms/<slug>/),
// the platform hub (/sms/) and tutorials (/guide/<slug>/).
// These are plain HTML (no SPA bundle), so what Google indexes is what people read.
// Called from seo-prerender.mjs; returns the paths it wrote so the sitemap can list them.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Shared FAQ for platform pages. Facts only from the site's own rules.
const platformFaq = name => [
  [`${name} 验证码 15 分钟没收到怎么办？`, '一次性接码 15 分钟内没收到验证码，钱全额退回余额，可以直接换一个号码再买。'],
  ['一次性接码的号码以后还能用吗？', `不能。一次性接码只收这一次验证码。以后 ${name} 再让你验证手机号或者找回账号，这个号码就收不到了。账号要长期用，选长期美国专属号，租期内所有短信都能收。`],
  ['能收语音验证码吗？', `不能，号码只收短信。${name} 如果让你选验证方式，选短信。`],
  ['一定能注册成功吗？', '号码是真实美国手机号，但平台收不收、发不发，由平台自己的规则决定，我们没法保证。没收到验证码就退款。'],
];

// Per-platform copy. Keep claims general and true; never promise a platform accepts the number.
const platforms = [
  {
    slug: 'chatgpt', id: 'openai', name: 'ChatGPT',
    title: 'ChatGPT 接码 · 美国手机号收 OpenAI 验证码｜OwnLine',
    description: '注册 ChatGPT、OpenAI API 要验证手机号？用美国手机号收 OpenAI 短信验证码，邮箱登录即可下单，15 分钟没收到全额退回。',
    h1: 'ChatGPT 接码：用美国手机号收 OpenAI 验证码',
    intro: [
      '注册 ChatGPT、开通 OpenAI API，或者账号触发安全检查时，OpenAI 有时会要求验证手机号。OpenAI 不支持中国大陆，+86 号码用不了，很多人卡在这一步。',
      '用一个美国手机号收这条短信就行。OwnLine 的一次性接码可以直接选 OpenAI / ChatGPT。',
    ],
    tips: [
      '先在 OpenAI 页面走到填手机号那一步，再来取号。验证码窗口是 15 分钟，提前取号容易超时。',
      '国家选 United States (+1)，号码填 10 位，不要再加 1 或 0。',
      '如果 OpenAI 提示这个号码不能用，回来换一个号码。没收到验证码的那单会退款。',
    ],
    long: '以后 API 账号、团队账号还可能再验证一次手机号。打算长期用的账号，可以直接租一个长期专属号。',
  },
  {
    slug: 'telegram', id: 'telegram', name: 'Telegram',
    title: 'Telegram 接码 · 美国手机号注册 Telegram 收验证码｜OwnLine',
    description: 'Telegram 注册必须用手机号。用美国手机号收 Telegram 短信验证码，一次性接码 15 分钟没收到全额退回，长期专属号适合常用账号。',
    h1: 'Telegram 接码：用美国手机号注册 Telegram',
    intro: [
      'Telegram 注册只能用手机号，没有邮箱注册。登录新设备时，验证码会先发到你已经登录的 Telegram 里，没有已登录的设备才会发短信。',
      '所以 Telegram 这个号码基本跟着账号一辈子。只是注册一个临时号，用一次性接码；当主力号用，建议租长期专属号，换手机重新登录时还能收到码。',
    ],
    tips: [
      '注册时国家选 United States (+1)，号码填 10 位。',
      '收不到短信时，先看 Telegram 是不是把码发到了别的已登录设备上。',
      '不要短时间里反复点重新发送，Telegram 会限流，要等一段时间才能再发。',
    ],
    long: 'Telegram 换设备登录、账号被登出时都要再收一次验证码。主力账号用长期专属号更稳。',
  },
  {
    slug: 'whatsapp', id: 'whatsapp', name: 'WhatsApp',
    title: 'WhatsApp 接码 · 美国手机号注册 WhatsApp 收验证码｜OwnLine',
    description: '用美国手机号注册 WhatsApp，接收 WhatsApp 短信验证码。一次性接码 15 分钟没收到全额退回；常用账号建议长期美国专属号。',
    h1: 'WhatsApp 接码：用美国手机号注册 WhatsApp',
    intro: [
      'WhatsApp 账号就是手机号，注册和换手机登录都要验证号码。验证方式一般有短信和语音电话两种。',
      'OwnLine 的号码只收短信，验证时选短信。',
    ],
    tips: [
      '国家选 United States (+1)，号码填 10 位。',
      '验证方式选短信，不要选来电。',
      '等倒计时结束再点重新发送，频繁重发会被暂时限制。',
    ],
    long: 'WhatsApp 换手机、重装 App 都要重新验证号码。号码没了，账号基本也就找不回来了，常用账号请用长期专属号。',
  },
  {
    slug: 'google', id: 'google', name: 'Google',
    title: 'Google 账号接码 · 美国手机号收谷歌验证码｜OwnLine',
    description: '注册 Gmail、Google 账号要手机号验证？用美国手机号收 Google 短信验证码，一次性接码 15 分钟没收到全额退回。',
    h1: 'Google 接码：用美国手机号验证谷歌账号',
    intro: [
      '注册 Gmail 或 Google 账号时，Google 经常要求验证手机号，有时还会提示“此电话号码无法用于验证”。',
      '遇到这种提示就换一个号码再试。一次性接码没收到验证码会退款。',
    ],
    tips: [
      '国家选美国，号码填 10 位。',
      '提示号码无法用于验证，直接换号，不要在同一个号码上反复试。',
      '同一个网络环境短时间注册多个账号，更容易被要求验证或者拒绝。',
    ],
    long: 'Google 账号以后的两步验证、找回密码都可能发短信到这个号码。重要账号建议绑长期专属号。',
  },
  {
    slug: 'tiktok', id: 'tiktok', name: 'TikTok',
    title: 'TikTok 接码 · 美国手机号注册 TikTok 收验证码｜OwnLine',
    description: '用美国手机号注册 TikTok，接收 TikTok 短信验证码。邮箱登录即可下单，15 分钟没收到全额退回。',
    h1: 'TikTok 接码：用美国手机号注册 TikTok',
    intro: [
      'TikTok 可以用手机号或邮箱注册。做美区账号的人通常会用美国手机号，看起来跟账号地区一致。',
      'OwnLine 一次性接码可以直接选 TikTok，收一次验证码。',
    ],
    tips: [
      '注册页选手机号注册，国家选 United States (+1)。',
      '号码收到验证码后尽快填，验证码本身也会过期。',
    ],
    long: '账号要长期运营、以后要改密码或换设备登录，建议用长期专属号。',
  },
  {
    slug: 'discord', id: 'discord', name: 'Discord',
    title: 'Discord 接码 · 美国手机号验证 Discord 账号｜OwnLine',
    description: '有些 Discord 服务器要求验证过手机号才能发言。用美国手机号收 Discord 短信验证码，15 分钟没收到全额退回。',
    h1: 'Discord 接码：用美国手机号验证 Discord',
    intro: [
      'Discord 注册用邮箱就够了，但不少服务器设置了“需要验证手机号”才能发言，Discord 有时也会因为安全检查要求补手机号。',
      '这时用美国手机号收一条短信验证码就行。',
    ],
    tips: [
      '在 Discord 的设置里找到添加手机号，国家选 United States (+1)。',
      '一个号码在 Discord 只能绑一个账号，提示已被使用就换号。',
    ],
    long: '以后账号再触发验证，验证码会发到绑定的号码。主力号建议用长期专属号。',
  },
  {
    slug: 'twitter', id: 'twitter', name: 'X（推特）',
    title: 'X 推特接码 · 美国手机号收 Twitter 验证码｜OwnLine',
    description: '注册 X（Twitter）或账号被要求验证手机号时，用美国手机号收短信验证码。一次性接码 15 分钟没收到全额退回。',
    h1: 'X（推特）接码：用美国手机号收 Twitter 验证码',
    intro: [
      'X 可以用邮箱或手机号注册。新号被风控、被锁定时，X 常常要求验证手机号才能解锁。',
      'OwnLine 一次性接码里选 X / Twitter，收一条验证码。',
    ],
    tips: [
      '国家选 United States (+1)，号码填 10 位。',
      '解锁账号时如果提示号码不可用，换号再试。',
    ],
    long: '账号被锁过一次，以后还可能再要验证。打算认真经营的号，建议绑长期专属号。',
  },
  {
    slug: 'instagram', id: 'instagram', name: 'Instagram',
    title: 'Instagram 接码 · 美国手机号收 ins 验证码｜OwnLine',
    description: '注册 Instagram 或账号被要求验证时，用美国手机号收 ins 短信验证码。邮箱登录即可下单，15 分钟没收到全额退回。',
    h1: 'Instagram 接码：用美国手机号收 ins 验证码',
    intro: [
      'Instagram 可以用手机号或邮箱注册。账号异常、换设备登录时，Instagram 也可能要求输入短信验证码。',
      'OwnLine 一次性接码里选 Instagram，收一次验证码。',
    ],
    tips: [
      '国家选 United States (+1)，号码填 10 位。',
      '提示号码不可用就换号，没收到验证码的单会退款。',
    ],
    long: '以后的登录验证、找回账号都会用到这个号码。常用账号建议用长期专属号。',
  },
];

const guides = [
  {
    slug: 'not-receiving-sms-code',
    title: '海外平台收不到验证码怎么办？短信验证码收不到的原因和解决方法｜OwnLine',
    description: '注册 ChatGPT、Telegram、Google 等海外平台收不到短信验证码？按顺序排查：区号格式、重发限流、号码被平台拒绝、公共接码号被用过，以及换号的办法。',
    h1: '海外平台收不到验证码怎么办',
    sections: [
      ['先排除填写和操作问题', [
        '国家和区号选对。美国号码选 United States (+1)，号码填 10 位，前面不要再加 1 或 0。',
        '等够时间再重发。短信一般一两分钟内到，连续点“重新发送”很容易被平台限流，之后一段时间都不会再发。',
        '看看码是不是发到了别处。Telegram 会先把登录码发到你已登录的设备里；有的平台会改成发邮件或者 App 内通知。',
        '验证方式选短信。很多接码号码只能收短信，选了语音来电就收不到。',
      ]],
      ['号码本身被平台拒绝', [
        '平台不支持这个国家。比如 OpenAI 不支持中国大陆，+86 号码直接用不了。',
        '平台识别出虚拟号码。不少平台会拒绝网络电话号码，表现为提示“号码无效”“无法用于验证”，或者干脆不发。',
        '号码已经被别人用过。免费的公共接码网站，号码和短信谁都能看，这些号早就被注册过很多次了，平台会直接拒绝。',
      ]],
      ['平台风控', [
        '同一个网络环境、同一台设备短时间内注册很多账号，平台会要求更严的验证，甚至不发码。',
        '这种情况换号码帮助不大，先停一段时间，或者换一个干净的网络环境再试。',
      ]],
      ['怎么解决', [
        '先按上面排查一遍，大多数收不到都是区号填错或者重发太多。',
        '确认是号码的问题，就换一个没人用过的号码。别用公共接码网站，那上面的号你能看到，别人也能看到，你的账号等于跟别人共用一个手机号。',
        '只需要验证一次的账号，用一次性接码；以后还要登录、找回的账号，用一个长期属于你的号码。',
      ]],
    ],
    product: 'OwnLine 提供真实美国手机号：一次性接码按平台收一次验证码，15 分钟内没收到全额退回；长期美国专属号整号独享，租期内所有短信都能收。号码只收短信，平台收不收由平台自己决定，我们没法保证一定成功。',
    faq: [
      ['验证码一般多久能收到？', '正常情况一两分钟内。超过几分钟还没到，多半是号码被平台拒绝或者被限流，与其一直等，不如换号。'],
      ['免费接码网站能用吗？', '能看到短信，但号码是公开的，大多早被注册过，平台常常直接拒绝；而且别人也能看到你的验证码，账号不安全。'],
      ['为什么同一个号码有时能收有时不能？', '每个平台的规则不一样，同一个号码可能在 A 平台能用、在 B 平台被拒。也可能是你在这个平台重发太多被限流了。'],
    ],
  },
];

const CSS = `:root{color-scheme:light dark;--fg:#1a1a1a;--mute:#666;--bg:#fff;--card:#f6f6f4;--line:#e5e5e2;--acc:#0f766e}
@media (prefers-color-scheme:dark){:root{--fg:#ececec;--mute:#a0a0a0;--bg:#141414;--card:#1e1e1e;--line:#2c2c2c;--acc:#5eead4}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.75 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
.w{max-width:760px;margin:0 auto;padding:0 20px}header{border-bottom:1px solid var(--line)}header .w{display:flex;gap:16px;align-items:center;flex-wrap:wrap;padding:14px 20px}
header b a{color:var(--fg);text-decoration:none;font-size:18px}header nav{display:flex;gap:14px;flex-wrap:wrap;font-size:14px}
a{color:var(--acc)}.crumb{font-size:13px;color:var(--mute);margin:20px 0 0}.crumb a{color:var(--mute)}
h1{font-size:28px;line-height:1.35;margin:12px 0 16px}h2{font-size:21px;margin:36px 0 10px}h3{font-size:17px;margin:20px 0 4px}
.cta{display:flex;gap:10px;flex-wrap:wrap;margin:22px 0}.btn{display:inline-block;padding:10px 18px;border-radius:10px;background:var(--acc);color:var(--bg);text-decoration:none;font-weight:600}
.btn.alt{background:transparent;color:var(--acc);border:1px solid var(--acc)}.price{color:var(--mute);font-size:14px}
.card{background:var(--card);border-radius:12px;padding:14px 18px;margin:16px 0}table{width:100%;border-collapse:collapse;font-size:15px}
td,th{padding:8px 6px;border-bottom:1px solid var(--line);text-align:left}footer{border-top:1px solid var(--line);margin-top:48px;padding:20px 0 40px;font-size:14px;color:var(--mute)}
footer a{color:var(--mute);margin-right:12px;display:inline-block}ol,ul{padding-left:22px}`;

function page({ ORIGIN, path, title, description, crumbs, body, faq }) {
  const url = ORIGIN + path;
  const ld = [{
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: crumbs.map(([name, p], i) => ({ '@type': 'ListItem', position: i + 1, name, item: ORIGIN + p })),
  }];
  if (faq?.length) ld.push({
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
  });
  const footerLinks = [['/sms/', '支持的平台'], ...platforms.map(p => [`/sms/${p.slug}/`, `${p.name} 接码`]), ...guides.map(g => [`/guide/${g.slug}/`, g.h1])];
  return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${url}"><link rel="icon" href="/favicon.svg" type="image/svg+xml">
<meta property="og:type" content="article"><meta property="og:site_name" content="OwnLine 专属号">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}"><meta property="og:url" content="${url}"><meta name="twitter:card" content="summary">
<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>
<style>${CSS}</style></head><body>
<header><div class="w"><b><a href="/">OwnLine 专属号</a></b><nav><a href="/otp/">一次性接码</a><a href="/buy/">长期美国专属号</a><a href="/sms/">支持的平台</a><a href="/guide/not-receiving-sms-code/">收不到验证码</a><a href="/get/">Android App</a></nav></div></header>
<main class="w"><p class="crumb">${crumbs.map(([n, p], i) => i === crumbs.length - 1 ? esc(n) : `<a href="${p}">${esc(n)}</a>`).join(' › ')}</p>
${body}
${faq?.length ? `<h2>常见问题</h2>${faq.map(([q, a]) => `<h3>${esc(q)}</h3><p>${esc(a)}</p>`).join('')}` : ''}
</main><footer><div class="w">${footerLinks.map(([p, n]) => `<a href="${p}">${esc(n)}</a>`).join('')}<p>© OwnLine 专属号 · getownline.com</p></div></footer></body></html>`;
}

const usd = cents => `$${(cents / 100).toFixed(2)}`;

async function livePrices(ORIGIN) {
  try {
    const r = await fetch(`${ORIGIN}/api/ownline/otp/platforms`, { signal: AbortSignal.timeout(10000) });
    const items = (await r.json())?.data?.items;
    return Array.isArray(items) ? items : null;
  } catch { return null; }
}

export async function writeContentPages(dist, ORIGIN) {
  const items = await livePrices(ORIGIN);
  const byId = new Map((items ?? []).map(i => [i.id, i]));
  const written = [];
  const out = (path, html) => {
    const file = join(dist, path.replace(/^\//, ''), 'index.html');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, html);
    written.push(path);
  };

  for (const p of platforms) {
    const live = byId.get(p.id);
    const faq = platformFaq(p.name);
    const body = `<h1>${esc(p.h1)}</h1>
${p.intro.map(t => `<p>${esc(t)}</p>`).join('')}
<div class="cta"><a class="btn" href="/otp/?platform=${p.id}">一次性接码 · 选 ${esc(live?.name ?? p.name)}</a><a class="btn alt" href="/buy/">租长期美国专属号</a></div>
${live ? `<p class="price">一次性接码当前价格 ${usd(live.points)}，以下单页显示为准。</p>` : ''}
<h2>怎么收 ${esc(p.name)} 验证码</h2>
<ol><li>打开 <a href="/otp/?platform=${p.id}">一次性接码</a>，平台选 ${esc(live?.name ?? p.name)}。</li>
<li>用邮箱收验证码登录，新邮箱会自动开通账户。余额用 USDT 充值，按 1:1 算美元。</li>
<li>付款后拿到一个美国手机号，填到 ${esc(p.name)} 的手机验证页面。</li>
<li>回到 OwnLine 页面等验证码。15 分钟内没收到，钱全额退回余额。</li></ol>
<h2>注意事项</h2><ul>${p.tips.map(t => `<li>${esc(t)}</li>`).join('')}</ul>
<h2>一次性接码还是长期专属号</h2>
<div class="card"><p><b>一次性接码</b>：只收这一次验证码，用完号码就不归你了，适合只验证一次的账号。</p>
<p><b>长期美国专属号</b>：整个号码归你，租期内所有短信都能收，可续费，到期有 7 天保留期。${esc(p.long)}</p></div>
<p>收不到验证码？看 <a href="/guide/not-receiving-sms-code/">海外平台收不到验证码怎么办</a>。</p>`;
    out(`/sms/${p.slug}/`, page({ ORIGIN, path: `/sms/${p.slug}/`, title: p.title, description: p.description,
      crumbs: [['首页', '/'], ['支持的平台', '/sms/'], [`${p.name} 接码`, `/sms/${p.slug}/`]], body, faq }));
  }

  // Hub: every platform the one-time service sells, with live prices when available.
  const pageFor = new Map(platforms.map(p => [p.id, p.slug]));
  const rows = (items ?? platforms.map(p => ({ id: p.id, name: p.name }))).map(i => {
    const guide = pageFor.get(i.id);
    return `<tr><td>${guide ? `<a href="/sms/${guide}/">${esc(i.name)}</a>` : esc(i.name)}</td><td>${i.points != null ? usd(i.points) : '-'}</td><td><a href="/otp/?platform=${encodeURIComponent(i.id)}">接码</a></td></tr>`;
  }).join('');
  const hubBody = `<h1>一次性接码支持的平台</h1>
<p>用美国手机号收这些平台的短信验证码。邮箱登录即可下单，15 分钟内没收到验证码全额退回。号码只收短信，平台收不收由平台自己决定。</p>
<table><thead><tr><th>平台</th><th>价格</th><th></th></tr></thead><tbody>${rows}</tbody></table>
<p class="price">价格以下单页显示为准。列表里没有的平台，可以租一个<a href="/buy/">长期美国专属号</a>，租期内所有短信都能收。</p>`;
  out('/sms/', page({ ORIGIN, path: '/sms/', title: '一次性接码支持的平台和价格 · 美国手机号收验证码｜OwnLine',
    description: `OwnLine 一次性接码支持 ChatGPT、Telegram、WhatsApp、Google、TikTok、Discord 等${items ? ` ${items.length} 个` : ''}平台，美国手机号收短信验证码，15 分钟没收到全额退回。`,
    crumbs: [['首页', '/'], ['支持的平台', '/sms/']], body: hubBody }));

  for (const g of guides) {
    const body = `<h1>${esc(g.h1)}</h1>
${g.sections.map(([h, list]) => `<h2>${esc(h)}</h2><ul>${list.map(t => `<li>${esc(t)}</li>`).join('')}</ul>`).join('')}
<h2>需要一个能用的美国号码</h2><p>${esc(g.product)}</p>
<div class="cta"><a class="btn" href="/otp/">一次性接码</a><a class="btn alt" href="/buy/">长期美国专属号</a></div>
<p>按平台看：${platforms.map(p => `<a href="/sms/${p.slug}/">${esc(p.name)}</a>`).join('、')}。</p>`;
    out(`/guide/${g.slug}/`, page({ ORIGIN, path: `/guide/${g.slug}/`, title: g.title, description: g.description,
      crumbs: [['首页', '/'], [g.h1, `/guide/${g.slug}/`]], body, faq: g.faq }));
  }
  return written;
}
