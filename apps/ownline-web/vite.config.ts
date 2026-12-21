import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath, URL } from 'node:url';
import { readdirSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
const path = (value: string) => fileURLToPath(new URL(value, import.meta.url));
const isDuplexBuild = process.env.VITE_SITE === 'duplex';
const apiTarget = process.env.OWNLINE_API_TARGET ?? (isDuplexBuild ? 'http://127.0.0.1:3060' : 'http://127.0.0.1:3030');
async function protectWorkspacePages(request: IncomingMessage, response: ServerResponse, next: () => void) {
  const address = request.url ?? '/';
  const pathname = new URL(address, 'http://localhost').pathname;
  if (isDuplexBuild || !/^\/(app|admin)(\/|$)/.test(pathname)) return next();
  response.setHeader('Cache-Control', 'no-store');
  try {
    const admin = /^\/admin(\/|$)/.test(pathname);
    const access = await fetch(`${apiTarget}/api/${admin ? 'admin/session' : 'auth/me'}`, {
      headers: { Cookie: request.headers.cookie ?? '' }, signal: AbortSignal.timeout(5000), redirect: 'error',
    });
    await access.body?.cancel();
    if (access.ok) {
      // Also migrate API-only cookies when an old session reaches a protected page.
      const cookies = access.headers.getSetCookie();
      if (cookies.length) response.setHeader('Set-Cookie', cookies);
      return next();
    }
    if (access.status === 401) {
      response.writeHead(302, { Location: `/login?redirect=${encodeURIComponent(pathname + new URL(address, 'http://localhost').search)}` });
      return response.end();
    }
    response.statusCode = access.status === 403 ? 403 : 503;
  } catch { response.statusCode = 503; }
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  const denied = response.statusCode === 403;
  const siteBrand = isDuplexBuild ? 'NoonPing' : 'OwnLine';
  response.end(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${denied ? '无访问权限' : '服务暂不可用'} · ${siteBrand}</title><body><main><h1>${denied ? '403 · 无管理后台访问权限' : '503 · 暂时无法验证身份'}</h1><p>${denied ? '当前账号无法访问管理后台。' : '请稍后重试。'}</p>${denied ? '<a href="/">返回首页 / Back to home</a> <a href="/login?switchAccount=local&amp;redirect=%2Fapp">切换本站账号进入工作台 / Use a local account for the workspace</a>' : '<a href="/app">返回工作台</a>'}</main></body></html>`);
}
const NOONPING_ORIGIN = 'https://noonping.com';
const NOONPING_TITLE = 'NoonPing · 美区云端工作号码与双向商务消息工作台';
const NOONPING_DESC = '面向出海个人与跨境企业团队的美区云端工作号码与双向商务消息 SaaS 订阅平台（30–365 天透明美元标价，无隐藏自动续费）。支持 55+ 美国城市区号、双向美语短信、团队协作与可选 AI 中英商务回复副驾。';
const NOONPING_HEAD_TAGS = [
  `<title>${NOONPING_TITLE}</title>`,
  `<meta name="description" content="${NOONPING_DESC}">`,
  '<meta name="theme-color" content="#F4EFE6">',
  '<style>html{scrollbar-gutter:stable}html,body{background:#F4EFE6;color:#262326;color-scheme:light!important;margin:0}</style>',
  `<link rel="canonical" href="${NOONPING_ORIGIN}/">`,
  '<link rel="icon" type="image/svg+xml" href="/noonping-favicon.svg">',
  '<meta property="og:type" content="website">',
  '<meta property="og:site_name" content="NoonPing">',
  `<meta property="og:url" content="${NOONPING_ORIGIN}/">`,
  `<meta property="og:title" content="${NOONPING_TITLE}">`,
  `<meta property="og:description" content="${NOONPING_DESC}">`,
  `<meta property="og:image" content="${NOONPING_ORIGIN}/noonping-og.png">`,
  '<meta property="og:image:width" content="1200">',
  '<meta property="og:image:height" content="630">',
  '<meta property="og:image:alt" content="NoonPing · 美区云端工作号码与双向商务消息工作台">',
  '<meta property="og:locale" content="zh_CN">',
  '<meta property="og:locale:alternate" content="en_US">',
  '<meta name="twitter:card" content="summary_large_image">',
  `<meta name="twitter:title" content="${NOONPING_TITLE}">`,
  `<meta name="twitter:description" content="${NOONPING_DESC}">`,
  `<meta name="twitter:image" content="${NOONPING_ORIGIN}/noonping-og.png">`,
].join('');
const NOONPING_ROBOTS_TXT = [
  'User-agent: *',
  'Allow: /',
  'Disallow: /admin',
  'Disallow: /agent',
  'Disallow: /get',
  'Disallow: /api/',
  `Sitemap: ${NOONPING_ORIGIN}/sitemap.xml`,
  '',
].join('\n');
const NOONPING_SITEMAP_XML = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>${NOONPING_ORIGIN}/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>
  <url><loc>${NOONPING_ORIGIN}/terms</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>
  <url><loc>${NOONPING_ORIGIN}/privacy</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>
  <url><loc>${NOONPING_ORIGIN}/refund</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>
</urlset>
`;

const pageAuthentication: Plugin = {
  name: 'workspace-page-authentication',
  configureServer(server) { server.middlewares.use((req, res, next) => { void protectWorkspacePages(req, res, next); }); },
  configurePreviewServer(server) { server.middlewares.use((req, res, next) => { void protectWorkspacePages(req, res, next); }); },
};
const noonpingSiteSeo: Plugin = {
  name: 'noonping-site-seo',
  transformIndexHtml(html) {
    if (!isDuplexBuild) return html;
    return html.replace(
      '<link rel="icon" href="data:,"><title>正在加载 · Loading</title>',
      NOONPING_HEAD_TAGS,
    );
  },
};
export default defineConfig(({ mode }) => ({
  resolve: { alias: [
    { find: /^@ownline\/ui-react$/, replacement: path('./dist/ownline-ui.js') },
    { find: '@ownline/ui-react/styles.css', replacement: path('./dist/ownline-ui.css') },
  ] },
  // The site consumes an already compiled library; do not Fast Refresh that bundle.
  plugins: [pageAuthentication, noonpingSiteSeo, react({ exclude: /\/dist\// }), tailwindcss(), {
    name: 'unchanged-upstream-aliases',
    resolveId(source, importer) {
      if (!source.startsWith('@/') || !importer) return;
      if (importer.replaceAll('\\', '/').includes('/catalog/vendor/')) {
        return this.resolve(path(`./catalog/${source.slice(2)}`), importer, { skipSelf: true });
      }
      const library = importer.replaceAll('\\', '/').includes('/vendor/magic/') ? 'magic' : 'beautiful';
      return this.resolve(path(`./src/vendor/${library}/src/${source.slice(2)}`), importer, { skipSelf: true });
    },
  }, {
    name: 'website-public-assets',
    apply: 'build',
    generateBundle() {
      if (mode !== 'web') return;
      // Keep upstream originals intact; publish only the website's runtime assets.
      for (const directory of ['authkit-reference', 'illustrations', 'login-scene']) {
        for (const entry of readdirSync(path(`./public/${directory}`), { recursive: true })) {
          const file = entry.toString().replaceAll('\\', '/');
          if (!/\.(css|html|js|png|svg|ttf|woff2)$/.test(file)) continue;
          this.emitFile({ type: 'asset', fileName: `${directory}/${file}`, source: readFileSync(path(`./public/${directory}/${file}`)) });
        }
      }
      if (isDuplexBuild) {
        this.emitFile({ type: 'asset', fileName: 'noonping-favicon.svg', source: readFileSync(path('./src/ownline/brand/noonping-favicon.svg')) });
        this.emitFile({ type: 'asset', fileName: 'noonping-og.png', source: readFileSync(path('./src/ownline/brand/noonping-og.png')) });
        this.emitFile({ type: 'asset', fileName: 'robots.txt', source: NOONPING_ROBOTS_TXT });
        this.emitFile({ type: 'asset', fileName: 'sitemap.xml', source: NOONPING_SITEMAP_XML });
      }
    },
  }],
  appType: 'spa',
  server: {
    host: '127.0.0.1', port: 5198, strictPort: true,
    // xfwd: pass the real client IP/protocol; the API trusts it only from loopback (TRUSTED_PROXY_IPS).
    proxy: { '/api': { target: apiTarget, xfwd: true } },
  },
  preview: {
    host: '127.0.0.1', port: 5198, strictPort: true,
    proxy: { '/api': { target: apiTarget, changeOrigin: false, xfwd: true } },
  },
  build: mode === 'web' ? { outDir: 'web-dist', copyPublicDir: false } : {
    // Keep the compiled component package watched during site development.
    outDir: mode === 'development' ? 'web-dist' : 'dist',
    lib: { entry: path('./src/index.ts'), formats: ['es'], fileName: 'ownline-ui', cssFileName: 'ownline-ui' },
    rollupOptions: { external: (id: string) => /^(react|react-dom|motion|next-themes|class-variance-authority|clsx|tailwind-merge|glimm|liveline|iconoir-react)(\/|$)/.test(id) },
  },
}));
