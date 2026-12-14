import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { User } from '@westripa/contracts';
import type { OwnlineAgentPlan, OwnlineAgentPlanInput } from '@westripa/contracts/ownline';
import { Database } from '../database.js';
import { ApiFailure } from '../http.js';
import { OwnlineShops } from './shops.js';

type HoldPlanRow = { days: number; enabled: boolean; points_price: number | null; active: boolean | null; version: number | null };

/** Platform-enabled hold durations and each shop's own append-only hold price history. */
@Injectable()
export class OwnlineHoldPlans {
  constructor(private readonly db: Database, private readonly shops: OwnlineShops) {}

  async agentPlans(user: User): Promise<{ items: OwnlineAgentPlan[] }> {
    const shop = await this.shops.requireAgentShop(user);
    const { rows } = await this.db.query<HoldPlanRow>(
      `SELECT d.days,d.enabled,p.points_price,p.active,p.version FROM ownline_hold_durations d
        LEFT JOIN ownline_shop_hold_plans p ON p.days=d.days AND p.shop_id=$1
        WHERE d.enabled OR p.id IS NOT NULL ORDER BY d.sort_order,d.days`, [shop.shopId]);
    return { items: rows.map(row => ({ days: row.days, enabledByPlatform: row.enabled, points: row.points_price,
      active: row.active ?? false, version: row.version })) };
  }

  async savePlan(user: User, days: number, input: OwnlineAgentPlanInput) {
    await this.db.transaction(async client => {
      const shop = await this.shops.requireActiveAgentShop(user, client, true);
      const { rows: [duration] } = await client.query<{ enabled: boolean }>(
        'SELECT enabled FROM ownline_hold_durations WHERE days=$1', [days]);
      if (!duration?.enabled) throw new ApiFailure(409, 'PLAN_DURATION_DISABLED', 'This hold duration is not open for sale');
      const { rows: [current] } = await client.query<{ id: string; points_price: number; active: boolean; version: number }>(
        'SELECT id,points_price,active,version FROM ownline_shop_hold_plans WHERE shop_id=$1 AND days=$2 FOR UPDATE', [shop.shopId, days]);
      if (!current) {
        await client.query(`INSERT INTO ownline_shop_hold_plans(id,shop_id,days,points_price,active)
          VALUES($1,$2,$3,$4,$5)`, [randomUUID(), shop.shopId, days, input.points, input.active]);
      } else if (current.points_price !== input.points || current.active !== input.active) {
        await client.query(`UPDATE ownline_shop_hold_plans SET points_price=$2,active=$3,
            version=version+CASE WHEN points_price<>$2 THEN 1 ELSE 0 END,updated_at=now() WHERE id=$1`,
        [current.id, input.points, input.active]);
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_SHOP_HOLD_PLAN',$2,'Agent set shop hold plan',$3::jsonb,$4::jsonb)`, [user.id, shop.shopId,
        JSON.stringify(current ? { days, points: current.points_price, active: current.active } : null),
        JSON.stringify({ days, points: input.points, active: input.active })]);
    });
    return this.agentPlans(user);
  }

  async durations(): Promise<{ items: Array<{ days: number; enabled: boolean }> }> {
    const { rows } = await this.db.query<{ days: number; enabled: boolean }>(
      'SELECT days,enabled FROM ownline_hold_durations ORDER BY sort_order,days');
    return { items: rows };
  }

  async setDuration(actorId: string, days: number, enabled: boolean) {
    await this.db.transaction(async client => {
      const { rows: [before] } = await client.query<{ enabled: boolean }>(
        'SELECT enabled FROM ownline_hold_durations WHERE days=$1 FOR UPDATE', [days]);
      if (!before) {
        await client.query('INSERT INTO ownline_hold_durations(days,enabled,sort_order) VALUES($1,$2,$1)', [days, enabled]);
      } else {
        await client.query('UPDATE ownline_hold_durations SET enabled=$2,updated_at=now() WHERE days=$1', [days, enabled]);
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_HOLD_DURATION',$4,'Administrator changed hold duration',$2::jsonb,$3::jsonb)`,
      [actorId, JSON.stringify(before ? { days, enabled: before.enabled } : null), JSON.stringify({ days, enabled }), `hold-duration/${days}`]);
    });
    return this.durations();
  }

  private async officialPlans(shopId: string): Promise<{ items: OwnlineAgentPlan[] }> {
    const { rows: [shop] } = await this.db.query<{ kind: string }>(
      "SELECT kind FROM shops WHERE id=$1 AND site_id=current_setting('app.site_id')", [shopId]);
    if (!shop) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
    if (shop.kind !== 'OFFICIAL') throw new ApiFailure(409, 'OFFICIAL_SHOP_REQUIRED', 'Hold prices can only be managed for the official shop');
    const { rows } = await this.db.query<HoldPlanRow>(
      `SELECT d.days,d.enabled,p.points_price,p.active,p.version FROM ownline_hold_durations d
        LEFT JOIN ownline_shop_hold_plans p ON p.days=d.days AND p.shop_id=$1
        WHERE d.enabled OR p.id IS NOT NULL ORDER BY d.sort_order,d.days`, [shopId]);
    return { items: rows.map(row => ({ days: row.days, enabledByPlatform: row.enabled, points: row.points_price,
      active: row.active ?? false, version: row.version })) };
  }

  adminPlans(shopId: string) { return this.officialPlans(shopId); }

  async saveOfficialPlan(actorId: string, shopId: string, days: number, input: OwnlineAgentPlanInput) {
    await this.db.transaction(async client => {
      const { rows: [shop] } = await client.query<{ kind: string; status: string }>(
        "SELECT kind,status FROM shops WHERE id=$1 AND site_id=current_setting('app.site_id') FOR UPDATE", [shopId]);
      if (!shop) throw new ApiFailure(404, 'SHOP_NOT_FOUND', 'Shop not found');
      if (shop.kind !== 'OFFICIAL') throw new ApiFailure(409, 'OFFICIAL_SHOP_REQUIRED', 'Hold prices can only be managed for the official shop');
      if (shop.status !== 'ACTIVE') throw new ApiFailure(409, 'SHOP_SUSPENDED', 'The official shop is suspended');
      const { rows: [duration] } = await client.query<{ days: number }>(
        'SELECT days FROM ownline_hold_durations WHERE days=$1', [days]);
      if (!duration) throw new ApiFailure(409, 'PLAN_DURATION_NOT_FOUND', 'Configure this hold duration first');
      const { rows: [current] } = await client.query<{ id: string; points_price: number; active: boolean; version: number }>(
        'SELECT id,points_price,active,version FROM ownline_shop_hold_plans WHERE shop_id=$1 AND days=$2 FOR UPDATE', [shopId, days]);
      let version = current?.version ?? 1;
      if (!current) {
        await client.query(`INSERT INTO ownline_shop_hold_plans(id,shop_id,days,points_price,active)
          VALUES($1,$2,$3,$4,$5)`, [randomUUID(), shopId, days, input.points, input.active]);
      } else if (current.points_price !== input.points || current.active !== input.active) {
        version++;
        await client.query(`UPDATE ownline_shop_hold_plans SET points_price=$2,active=$3,
            version=$4,updated_at=now() WHERE id=$1`,
        [current.id, input.points, input.active, version]);
      }
      await client.query(`INSERT INTO admin_audit(actor_id,action,target_id,reason,before_data,after_data)
        VALUES($1,'OWNLINE_OFFICIAL_HOLD_PLAN',$2,'Administrator set official shop hold plan',$3::jsonb,$4::jsonb)`,
      [actorId, shopId, JSON.stringify(current ? { days, points: current.points_price, active: current.active, version: current.version } : null),
        JSON.stringify({ days, points: input.points, active: input.active, version })]);
    });
    return this.officialPlans(shopId);
  }
}
