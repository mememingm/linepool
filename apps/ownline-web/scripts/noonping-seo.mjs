// Post-build SEO basics for NoonPing (noonping.com): robots.txt + sitemap.xml.
// Usage: node scripts/noonping-seo.mjs [web-dist dir]
import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = process.argv[2] ?? join(here, '..', 'web-dist');
const ORIGIN = process.env.NOONPING_SEO_ORIGIN ?? 'https://noonping.com';
const today = new Date().toISOString().slice(0, 10);

writeFileSync(join(dist, 'robots.txt'), `User-agent: *
Allow: /
Disallow: /app
Disallow: /admin
Disallow: /agent
Disallow: /api/

Sitemap: ${ORIGIN}/sitemap.xml
`);

const urls = [
  ['/', '1.0'],
  ['/get', '0.9'],
  ['/terms', '0.6'],
  ['/privacy', '0.6'],
  ['/refund', '0.6'],
];

writeFileSync(join(dist, 'sitemap.xml'), `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(([p, pr]) => `  <url><loc>${ORIGIN}${p}</loc><lastmod>${today}</lastmod><changefreq>weekly</changefreq><priority>${pr}</priority></url>`).join('\n')}
</urlset>
`);

console.log('noonping-seo: wrote robots.txt + sitemap.xml to', dist);
