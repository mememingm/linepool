import { createHash, randomBytes } from 'node:crypto';
import { Controller, Delete, Get, Header, Injectable, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { matchOwnlineCode, ownlinePageQuerySchema } from '@linepool/contracts/ownline';
import type { Request } from 'express';
import { z } from 'zod';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { decodeCursor, encodeCursor } from './commerce-common.js';
import { OwnlineScopes, ownlineScopeOf } from './scope.js';

const keyDigest = (value: string) => createHash('sha256').update(value).digest();
const eligibleBuyerBase = `FROM users u JOIN shops s ON s.id=$1 AND s.site_id=current_setting('app.site_id') AND s.status='ACTIVE'
  WHERE u.role='USER' AND u.auth_kind='LOCAL' AND u.account_status='ACTIVE'
    AND u.shop_id IS NOT DISTINCT FROM CASE WHEN s.kind='OFFICIAL' THEN NULL::uuid ELSE s.id END`;
const duplexTeamExclusion = ` AND NOT EXISTS (SELECT 1 FROM duplex_team_members tm WHERE tm.user_id=u.id)
    AND NOT EXISTS (SELECT 1 FROM duplex_official_team_members otm WHERE otm.user_id=u.id)`;
const paidLease = `l.user_id=$1 AND l.shop_id=$2 AND l.status='ACTIVE' AND l.expires_at>now()
  AND EXISTS (SELECT 1 FROM ownline_lease_periods p WHERE p.lease_id=l.id AND p.user_id=l.user_id
    AND p.number_id=l.number_id AND p.starts_at<=now() AND p.ends_at>now())`;
const invalidKey = () => new ApiFailure(401, 'UNAUTHENTICATED', 'A valid buyer API key is required');
const invalidCursor = () => new ApiFailure(400, 'VALIDATION_ERROR', 'Invalid cursor');
const pagePipe = new SchemaPipe(ownlinePageQuerySchema);
type Page = z.infer<typeof ownlinePageQuerySchema>;
type Owner = { user_id: string; shop_id: string };
type KeyView = { suffix: string; createdAt: Date };

@Injectable()
export class OwnlineBuyerKeys {
  constructor(readonly db: Database, private readonly scopes: OwnlineScopes, private readonly environment: Environment) {}

  private get eligibleBuyer() {
    return this.environment.siteId === 'duplex' ? `${eligibleBuyerBase}${duplexTeamExclusion}` : eligibleBuyerBase;
  }

  async owner(request: SessionRequest) {
    if (this.environment.siteId === 'duplex') {
      const { rowCount: managed } = await this.db.query(
        `SELECT 1 FROM duplex_team_members WHERE user_id=$1
         UNION ALL
         SELECT 1 FROM duplex_official_team_members WHERE user_id=$1
         LIMIT 1`,
        [request.user.id],
      );
      if (managed) {
        throw new ApiFailure(403, 'TEAM_MANAGED_ACCOUNT', 'Team accounts are managed by your workspace owner and cannot use personal API keys');
      }
    }
    const shop = await this.scopes.sellingShopId(ownlineScopeOf(request));
    const result = await this.db.query(`SELECT 1 ${this.eligibleBuyer} AND u.id=$2`, [shop, request.user.id]);
    if (!shop || !result.rowCount) throw new ApiFailure(403, 'FORBIDDEN', 'A buyer account in this shop is required');
    return [request.user.id, shop];
  }

  async authenticate(request: Request) {
    const token = /^Bearer (ol_[A-Za-z0-9_-]{43})$/i.exec(request.headers.authorization ?? '')?.[1];
    if (!token) throw invalidKey();
    const shop = await this.scopes.sellingShopId(ownlineScopeOf(request));
    const { rows: [owner] } = await this.db.query<Owner>(`SELECT u.id AS user_id,s.id AS shop_id ${this.eligibleBuyer}
      AND EXISTS (SELECT 1 FROM ownline_buyer_api_keys k WHERE k.user_id=u.id AND k.shop_id=s.id AND k.key_hash=$2)`,
    [shop, keyDigest(token)]);
    if (!owner) throw invalidKey();
    return owner;
  }
}

@Controller('ownline/developer/key')
@UseGuards(SessionGuard)
export class OwnlineBuyerKeyController {
  constructor(private readonly keys: OwnlineBuyerKeys) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async state(@Req() request: SessionRequest) {
    const { rows: [key] } = await this.keys.db.query<KeyView>(`SELECT suffix,created_at AS "createdAt"
      FROM ownline_buyer_api_keys WHERE user_id=$1 AND shop_id=$2`, await this.keys.owner(request));
    return { data: { key: key ?? null } };
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  async create(@Req() request: SessionRequest) {
    const owner = await this.keys.owner(request);
    const secret = `ol_${randomBytes(32).toString('base64url')}`;
    const { rows: [key] } = await this.keys.db.query<KeyView>(`INSERT INTO ownline_buyer_api_keys(user_id,shop_id,key_hash,suffix)
      VALUES ($1,$2,$3,$4) ON CONFLICT(user_id) DO NOTHING RETURNING suffix,created_at AS "createdAt"`,
    [...owner, keyDigest(secret), secret.slice(-6)]);
    if (!key) throw new ApiFailure(409, 'API_KEY_EXISTS', 'Revoke the current key before creating another');
    return { data: { key, secret } };
  }

  @Delete()
  @Header('Cache-Control', 'no-store')
  async revoke(@Req() request: SessionRequest) {
    const result = await this.keys.db.query('DELETE FROM ownline_buyer_api_keys WHERE user_id=$1 AND shop_id=$2', await this.keys.owner(request));
    return { data: { revoked: Boolean(result.rowCount) } };
  }
}

@Controller('ownline/v1/numbers')
export class OwnlineBuyerNumbersController {
  constructor(private readonly keys: OwnlineBuyerKeys) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async numbers(@Req() request: Request, @Query(pagePipe) page: Page) {
    const owner = await this.keys.authenticate(request);
    const cursor = decodeCursor(page.cursor);
    if (cursor && !z.uuid().safeParse(cursor.id).success) throw invalidCursor();
    const { rows } = await this.keys.db.query<{ leaseId: string; number: string; expiresAt: Date }>(`SELECT l.id AS "leaseId",
      n.phone_number AS number,l.expires_at AS "expiresAt" FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
      WHERE ${paidLease} AND ($3::uuid IS NULL OR l.id>$3) ORDER BY l.id LIMIT $4`,
    [owner.user_id, owner.shop_id, cursor?.id, page.limit + 1]);
    const more = rows.length > page.limit;
    if (more) rows.pop();
    return { data: { items: rows, nextCursor: more ? encodeCursor({ id: rows.at(-1)!.leaseId }) : null } };
  }

  @Get(':id/events')
  @Header('Cache-Control', 'no-store')
  async events(@Req() request: Request, @Param('id', new SchemaPipe(z.uuid())) leaseId: string, @Query(pagePipe) page: Page) {
    const owner = await this.keys.authenticate(request);
    const cursor = decodeCursor(page.cursor);
    if (cursor && (!z.uuid().safeParse(cursor.id).success || !z.iso.datetime().safeParse(cursor.at).success)) throw invalidCursor();
    // LEFT JOIN preserves the distinction between an empty inbox and an inaccessible rental in one snapshot.
    const { rows } = await this.keys.db.query<{ id: string | null; at: string; sender: string; body: string }>(`SELECT e.id,e.at,e.sender,e.body FROM ownline_leases l
      LEFT JOIN LATERAL (SELECT d.message_id AS id,to_char(d.occurred_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS at,
          m.sender,m.body
        FROM ownline_message_deliveries d JOIN ownline_messages m ON m.id=d.message_id
        WHERE d.lease_id=l.id AND d.number_id=l.number_id AND d.outcome='DELIVERED'
          AND ($4::timestamptz IS NULL OR (d.occurred_at,d.message_id)<($4,$5::uuid))
        ORDER BY d.occurred_at DESC,d.message_id DESC LIMIT $6) e ON true
      WHERE ${paidLease} AND l.id=$3 ORDER BY e.at DESC,e.id DESC`,
    [owner.user_id, owner.shop_id, leaseId, cursor?.at, cursor?.id, page.limit + 1]);
    if (!rows.length) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    const more = rows.length > page.limit;
    if (more) rows.pop();
    const last = rows.at(-1)!;
    const items = rows[0]!.id ? rows.map(row => ({ messageId: row.id!, leaseId, receivedAt: new Date(row.at).toISOString(),
      sender: row.sender, body: row.body, code: matchOwnlineCode(row.body)?.code ?? null })) : [];
    return { data: { items, nextCursor: more ? encodeCursor({ at: last.at, id: last.id! }) : null } };
  }
}
