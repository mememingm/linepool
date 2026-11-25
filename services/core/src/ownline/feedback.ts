import { Body, Controller, Get, HttpCode, Injectable, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { SessionGuard, type SessionRequest } from '../authentication.js';
import { AdminGuard } from '../administration.js';
import { Database } from '../database.js';
import { ApiFailure, SchemaPipe } from '../http.js';

/**
 * Buyer feedback (migration 075, 2026-11-25): the app's 我的 → 意见反馈 sends a short text and an optional contact;
 * admins read it in the console and mark it read / done. A user may send at most 10 a day.
 */
export const feedbackInputSchema = z.strictObject({
  body: z.string().trim().min(1).max(2000),
  contact: z.string().trim().max(120).optional(),
  source: z.enum(['APP', 'WEB']).default('APP'),
  appVersion: z.string().trim().max(32).optional(),
  device: z.string().trim().max(80).optional(),
  lang: z.string().trim().max(8).optional(),
});
export type FeedbackInput = z.infer<typeof feedbackInputSchema>;

const statusSchema = z.strictObject({ status: z.enum(['NEW', 'READ', 'DONE']) });
const listQuerySchema = z.strictObject({ status: z.enum(['NEW', 'READ', 'DONE', 'ALL']).default('ALL') });

const DAILY_LIMIT = 10;

@Injectable()
export class OwnlineFeedback {
  constructor(private readonly db: Database) {}

  async send(userId: string, input: FeedbackInput) {
    const { rows: [count] } = await this.db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM ownline_feedback WHERE user_id=$1 AND created_at>now()-interval '1 day'`, [userId]);
    if ((count?.n ?? 0) >= DAILY_LIMIT) throw new ApiFailure(429, 'FEEDBACK_TOO_MANY', 'Too much feedback today; please try again tomorrow');
    const { rows: [row] } = await this.db.query<{ id: string; created_at: Date }>(
      `INSERT INTO ownline_feedback(user_id,body,contact,source,app_version,device,lang) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,created_at`,
      [userId, input.body, input.contact || null, input.source, input.appVersion || null, input.device || null, input.lang || null]);
    return { id: row!.id, createdAt: row!.created_at.toISOString() };
  }

  async adminList(status: 'NEW' | 'READ' | 'DONE' | 'ALL') {
    const { rows } = await this.db.query<{
      id: string; body: string; contact: string | null; source: string; app_version: string | null; device: string | null;
      lang: string | null; status: string; created_at: Date; email: string; display_name: string | null;
    }>(`SELECT f.id,f.body,f.contact,f.source,f.app_version,f.device,f.lang,f.status,f.created_at,u.email,u.display_name
        FROM ownline_feedback f JOIN users u ON u.id=f.user_id
        WHERE $1='ALL' OR f.status=$1 ORDER BY f.created_at DESC LIMIT 300`, [status]);
    const { rows: [counts] } = await this.db.query<{ fresh: number; total: number }>(
      `SELECT count(*) FILTER (WHERE status='NEW')::int AS fresh, count(*)::int AS total FROM ownline_feedback`);
    return {
      counts: { new: counts?.fresh ?? 0, total: counts?.total ?? 0 },
      items: rows.map(row => ({
        id: row.id, body: row.body, contact: row.contact, source: row.source, appVersion: row.app_version, device: row.device,
        lang: row.lang, status: row.status, createdAt: row.created_at.toISOString(), email: row.email, displayName: row.display_name,
      })),
    };
  }

  async adminSetStatus(id: string, status: 'NEW' | 'READ' | 'DONE') {
    const { rowCount } = await this.db.query('UPDATE ownline_feedback SET status=$2 WHERE id=$1', [id, status]);
    if (!rowCount) throw new ApiFailure(404, 'NOT_FOUND', 'Feedback not found');
    return { id, status };
  }
}

@Controller('ownline/feedback')
@UseGuards(SessionGuard)
export class OwnlineFeedbackController {
  constructor(private readonly feedback: OwnlineFeedback) {}

  @Post()
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async send(@Req() request: SessionRequest, @Body(new SchemaPipe(feedbackInputSchema)) input: FeedbackInput) {
    return { data: await this.feedback.send(request.user.id, input) };
  }
}

@Controller('ownline/admin/feedback')
@UseGuards(SessionGuard, AdminGuard)
export class OwnlineAdminFeedbackController {
  constructor(private readonly feedback: OwnlineFeedback) {}

  @Get()
  async list(@Query(new SchemaPipe(listQuerySchema)) query: z.infer<typeof listQuerySchema>) {
    return { data: await this.feedback.adminList(query.status) };
  }

  @Patch(':id')
  async setStatus(@Param('id', new SchemaPipe(z.uuid())) id: string, @Body(new SchemaPipe(statusSchema)) input: z.infer<typeof statusSchema>) {
    return { data: await this.feedback.adminSetStatus(id, input.status) };
  }
}
