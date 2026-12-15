import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildStorefrontOpenApiDocument } from '../src/storefront/openapi.js';

function findRepoRoot(startDir: string): string {
  let current = resolve(startDir);
  for (let depth = 0; depth < 8; depth++) {
    if (existsSync(join(current, 'packages')) && existsSync(join(current, 'package.json'))) return current;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return process.cwd();
}

const repoRoot = findRepoRoot(dirname(fileURLToPath(import.meta.url)));
const outPath = join(repoRoot, 'packages', 'storefront-sdk', 'openapi', 'storefront-v1.openapi.json');
mkdirSync(dirname(outPath), { recursive: true });
const spec = buildStorefrontOpenApiDocument('/api/storefront/v1');
writeFileSync(outPath, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
console.log(`Exported OpenAPI 3.1.0 spec (${Object.keys((spec.paths as Record<string, unknown>) ?? {}).length} paths) to ${outPath}`);
