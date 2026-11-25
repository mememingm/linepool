import type { PoolClient } from 'pg';
import { Body, Controller, Get, Headers, Injectable, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { z } from 'zod';
import {
  matchOwnlineCode,
  ownlineMarkReadInputSchema, ownlinePackInputSchema, ownlinePageQuerySchema,
} from '@linepool/contracts/ownline';
import type { OwnlineInboxMessage, OwnlineMessage } from '@linepool/contracts/ownline';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { Database } from '../database.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { ownlineCursor, ownlinePage, requireLocalBuyer } from './messaging-access.js';
import { OwnlineSmsPacks } from './quota.js';

type MessageRow = {
  id: string; sender: string; body: string; received_at: Date; read_at: Date | null;
};
type PageQuery = z.infer<typeof ownlinePageQuerySchema>;
const inboxPageSize = ownlinePageQuerySchema.parse({}).limit;

/**
 * A message is visible only when the delivery fact points at this lease AND occurred_at falls inside one of
 * this buyer's own paid periods for the same number. Gap and prior-owner receipts therefore stay invisible.
 */
const visibleMessage = (lease: '$1' | 'l.id', buyer: '$2' | 'l.user_id') => `EXISTS(
  SELECT 1 FROM ownline_message_deliveries d
  JOIN ownline_lease_periods p ON p.lease_id=d.lease_id
  WHERE d.message_id=m.id AND d.outcome='DELIVERED' AND d.lease_id=${lease}
    AND d.number_id=m.number_id AND p.number_id=m.number_id AND p.user_id=${buyer}
    AND d.occurred_at>=p.starts_at AND d.occurred_at<p.ends_at)`;

function messageView(row: MessageRow): OwnlineMessage {
  return {
    id: row.id, sender: row.sender, body: row.body, code: matchOwnlineCode(row.body)?.code ?? null,
    receivedAt: row.received_at.toISOString(), readAt: row.read_at?.toISOString() ?? null,
  };
}

@Injectable()
export class OwnlineMessaging {
  constructor(private readonly db: Database, private readonly environment: Environment) {}

  private requireSite() {
    if (this.environment.siteId !== 'ownline') throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
  }

  private async ownedLease(client: Pick<PoolClient, 'query'>, userId: string, leaseId: string) {
    const { rows: [lease] } = await client.query<{ id: string; number_id: string }>(
      'SELECT id,number_id FROM ownline_leases WHERE id=$1 AND user_id=$2', [leaseId, userId]);
    if (!lease) throw new ApiFailure(404, 'LEASE_NOT_FOUND', 'Lease not found');
    return lease;
  }

  async inbox(userId: string): Promise<OwnlineInboxMessage[]> {
    this.requireSite();
    return this.db.transaction(async client => {
      await requireLocalBuyer(client, userId);
      const { rows } = await client.query<MessageRow & { lease_id: string; phone_number: string }>(`
        SELECT l.id AS lease_id,n.phone_number,recent.*,r.read_at
        FROM ownline_leases l JOIN phone_numbers n ON n.id=l.number_id
        CROSS JOIN LATERAL (
          SELECT m.id,m.sender,m.body,m.received_at
          FROM ownline_messages m
          WHERE m.number_id=l.number_id AND ${visibleMessage('l.id', 'l.user_id')}
          ORDER BY m.received_at DESC,m.id ASC LIMIT $2
        ) recent
        LEFT JOIN ownline_message_reads r ON r.message_id=recent.id AND r.user_id=l.user_id
        WHERE l.user_id=$1
        ORDER BY recent.received_at DESC,recent.id ASC,l.id`, [userId, inboxPageSize]);
      return rows.map(row => ({ ...messageView(row), leaseId: row.lease_id, number: row.phone_number }));
    });
  }

  async messages(userId: string, leaseId: string, input: PageQuery): Promise<{ items: OwnlineMessage[]; nextCursor: string | null }> {
    this.requireSite();
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new ApiFailure(400, 'VALIDATION_ERROR', 'Choose a page size from 1 to 100');
    }
    const scope = `ownline-messages:${userId}:${leaseId}`;
    const position = ownlineCursor(input.cursor, scope);
    return this.db.transaction(async client => {
      await requireLocalBuyer(client, userId);
      const lease = await this.ownedLease(client, userId, leaseId);
      const { rows } = await client.query<MessageRow & { cursor_time: string }>(`SELECT m.id,m.sender,m.body,m.received_at,
          r.read_at,to_char(m.received_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_time
        FROM ownline_messages m
        LEFT JOIN ownline_message_reads r ON r.message_id=m.id AND r.user_id=$2
        WHERE m.number_id=$3 AND ${visibleMessage('$1', '$2')}
          AND ($4::timestamptz IS NULL OR m.received_at<$4 OR (m.received_at=$4 AND m.id>$5::uuid))
        ORDER BY m.received_at DESC,m.id ASC LIMIT $6`,
      [leaseId, userId, lease.number_id, position?.time ?? null, position?.id ?? null, input.limit + 1]);
      const page = ownlinePage(rows, input.limit, scope, row => row.cursor_time);
      return { items: page.items.map(messageView), nextCursor: page.nextCursor };
    });
  }

  async markRead(userId: string, leaseId: string, input: z.infer<typeof ownlineMarkReadInputSchema>) {
    this.requireSite();
    const ids = input.ids ?? null;
    if (ids && ids.length > 200) throw new ApiFailure(400, 'VALIDATION_ERROR', 'Mark at most 200 messages read');
    return this.db.transaction(async client => {
      await requireLocalBuyer(client, userId);
      const lease = await this.ownedLease(client, userId, leaseId);
      const { rows } = await client.query<{ message_id: string }>(`WITH visible AS (
          SELECT m.id FROM ownline_messages m
          WHERE m.number_id=$3 AND ${visibleMessage('$1', '$2')}
            AND ($4::uuid[] IS NULL OR m.id=ANY($4::uuid[]))
        )
        INSERT INTO ownline_message_reads(message_id,user_id)
        SELECT id,$2 FROM visible
        ON CONFLICT(message_id,user_id) DO NOTHING
        RETURNING message_id`, [leaseId, userId, lease.number_id, ids]);
      return { updated: rows.length };
    });
  }
}

const uuid = new SchemaPipe(z.uuid());

@Controller('ownline')
@UseGuards(SessionGuard)
export class OwnlineMessageController {
  constructor(private readonly messaging: OwnlineMessaging) {}

  @Get('inbox')
  async inbox(@Req() request: SessionRequest) {
    return { data: await this.messaging.inbox(request.user.id) };
  }

  @Get('leases/:id/messages')
  async messages(@Req() request: SessionRequest, @Param('id', uuid) id: string,
    @Query(new SchemaPipe(ownlinePageQuerySchema)) query: PageQuery) {
    return { data: await this.messaging.messages(request.user.id, id, query) };
  }

  @Post('leases/:id/messages/read')
  async markRead(@Req() request: SessionRequest, @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlineMarkReadInputSchema)) input: z.infer<typeof ownlineMarkReadInputSchema>) {
    return { data: await this.messaging.markRead(request.user.id, id, input) };
  }
}

@Controller('ownline')
@UseGuards(SessionGuard)
export class OwnlinePackController {
  constructor(private readonly packs: OwnlineSmsPacks) {}

  @Get('sms-packs')
  async packsCatalog() {
    return { data: await this.packs.catalog() };
  }

  @Post('leases/:id/sms-packs')
  async purchasePack(@Req() request: SessionRequest, @Param('id', uuid) id: string,
    @Body(new SchemaPipe(ownlinePackInputSchema)) input: z.infer<typeof ownlinePackInputSchema>,
    @Headers('idempotency-key') key: string | undefined) {
    return { data: await this.packs.purchase(request.user.id, id, input, key) };
  }
}
