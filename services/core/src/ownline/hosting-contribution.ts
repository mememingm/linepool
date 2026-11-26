import { Controller, Get, Injectable, UseGuards } from '@nestjs/common';
import { SessionGuard } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { Database } from '../database.js';
import { isLeaseFamily } from '../lease-family.js';

/**
 * PinClode charges 1 U per hosted card per month (2026-11-17 business meeting). OwnLine does not collect it; this
 * figure only estimates how much PC hosting the numbers sold through OwnLine keep alive. Read-only.
 */
const PC_HOSTING_USD_PER_CARD_MONTH = 1;

type Row = {
  account_id: string; external_account_id: string; shop_kind: string | null; shop_name: string | null;
  synced: number; listed: number; leased: number; held: number;
};

export type OwnlineHostingContributionAccount = {
  accountId: string; externalAccountId: string; shopKind: string | null; shopName: string | null;
  synced: number; listed: number; leased: number; held: number; sold: number; estimatedHostingUsdPerMonth: number;
};

@Injectable()
export class OwnlineHostingContribution {
  constructor(private readonly db: Database) {}

  async summary() {
    const { rows } = await this.db.query<Row>(`SELECT account.id AS account_id,account.external_account_id,
        shop.kind AS shop_kind,
        CASE WHEN shop.kind='OFFICIAL' THEN '官方店铺' ELSE COALESCE(NULLIF(profile.name,''),agent.name) END AS shop_name,
        count(n.id)::int AS synced,
        count(n.id) FILTER (WHERE EXISTS (SELECT 1 FROM ownline_number_listings l
          WHERE l.number_id=n.id AND l.shop_id=shop.id AND l.listed))::int AS listed,
        count(n.id) FILTER (WHERE lease.expires_at>now())::int AS leased,
        count(n.id) FILTER (WHERE lease.id IS NOT NULL AND lease.expires_at<=now() AND lease.hold_until>now())::int AS held
      FROM upstream_accounts account
      LEFT JOIN shops shop ON shop.connection_id=account.id AND shop.site_id=current_setting('app.site_id') AND shop.status='ACTIVE'
      LEFT JOIN ownline_shop_profiles profile ON profile.shop_id=shop.id
      LEFT JOIN agents agent ON agent.id=shop.agent_id
      LEFT JOIN phone_numbers n ON n.upstream_account_id=account.id
      LEFT JOIN ownline_leases lease ON lease.number_id=n.id AND lease.status IN ('ACTIVE','HELD')
      WHERE account.storefront_id=current_setting('app.site_id') AND account.owner_kind='AGENT'
      GROUP BY account.id,account.external_account_id,shop.kind,profile.name,agent.name
      ORDER BY count(n.id) DESC,account.external_account_id`);
    const accounts: OwnlineHostingContributionAccount[] = rows.map(row => {
      const sold = row.leased + row.held;
      return {
        accountId: row.account_id, externalAccountId: row.external_account_id, shopKind: row.shop_kind, shopName: row.shop_name,
        synced: row.synced, listed: row.listed, leased: row.leased, held: row.held, sold,
        estimatedHostingUsdPerMonth: sold * PC_HOSTING_USD_PER_CARD_MONTH,
      };
    });
    const total = accounts.reduce((sum, a) => ({
      synced: sum.synced + a.synced, listed: sum.listed + a.listed, sold: sum.sold + a.sold,
      estimatedHostingUsdPerMonth: sum.estimatedHostingUsdPerMonth + a.estimatedHostingUsdPerMonth,
    }), { synced: 0, listed: 0, sold: 0, estimatedHostingUsdPerMonth: 0 });
    return { hostingUsdPerCardMonth: PC_HOSTING_USD_PER_CARD_MONTH, total, accounts };
  }
}

@Controller('ownline/admin')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminHostingContributionController {
  constructor(private readonly contribution: OwnlineHostingContribution) {}

  /** Per PinClode account: numbers synced, listed, sold (leased + held) and the PC hosting they keep alive. */
  @Get('hosting-contribution')
  async summary() { return { data: await this.contribution.summary() }; }
}
