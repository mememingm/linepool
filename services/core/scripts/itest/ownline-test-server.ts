import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { json } from 'express';
import { RuntimeModule } from '../../src/application.js';
import { Database } from '../../src/database.js';
import { Environment } from '../../src/environment.js';
import { ApiErrorFilter } from '../../src/http.js';

/** Real HTTP surface on the disposable OwnLine database. A separate pool keeps the suite's own client open. */
export async function openOwnlineTestServer(db: Database, environment: Environment, emails: Record<string, string>) {
  const runtimeDatabase = new Database(environment);
  const app = await NestFactory.create<NestExpressApplication>(RuntimeModule.forRoot(environment, runtimeDatabase), { logger: false, bodyParser: false, abortOnError: false });
  app.setGlobalPrefix('api');
  app.use(json({ limit: '16kb' }));
  app.use(cookieParser());
  app.useGlobalFilters(new ApiErrorFilter());
  await app.listen(0, '127.0.0.1');
  const address = app.getHttpServer().address();
  assert.ok(address && typeof address === 'object');
  const cookies: Record<string, string> = {};
  for (const [key, email] of Object.entries(emails)) {
    const token = randomBytes(32).toString('hex');
    const result = await db.query(`INSERT INTO sessions(token_hash,user_id,expires_at)
      SELECT $1,id,now()+interval '1 hour' FROM users WHERE email=$2`, [createHash('sha256').update(token).digest('hex'), email]);
    assert.equal(result.rowCount, 1, `Seed fixture ${email} must exist`);
    cookies[key] = `${environment.cookieName}=${token}`;
  }
  return { base: `http://127.0.0.1:${address.port}/api`, cookies, close: () => app.close() };
}

/** POST/PATCH helper that also proves the same-origin guard accepts the browser form. */
export async function ownlineFetch(base: string, path: string, cookie: string, origin: string, input: { method?: string; body?: unknown; idempotencyKey?: string } = {}) {
  const headers: Record<string, string> = { Cookie: cookie, Origin: origin, Accept: 'application/json' };
  if (input.body !== undefined) headers['Content-Type'] = 'application/json';
  if (input.idempotencyKey) headers['Idempotency-Key'] = input.idempotencyKey;
  return fetch(`${base}${path}`, { method: input.method ?? 'GET', headers, body: input.body === undefined ? undefined : JSON.stringify(input.body) });
}
