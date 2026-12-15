import { createHash, randomBytes } from 'node:crypto';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { compare, hash, hashSync } from 'bcryptjs';
import type { Request, Response, CookieOptions } from 'express';
import type { PoolClient } from 'pg';
import type { Account, AccountProfileInput, LoginInput, RegisterInput, User } from '@westripa/contracts';
import { Database } from './database.js';
import { Environment } from './environment.js';
import { ApiFailure } from './http.js';
import { userScopeOf, type UserShopScope } from './shop-scope.js';

export type UserRow = {
  id: string; email: string; password_hash: string; display_name: string;
  is_demo: boolean; points_balance: number; expiry_notice: boolean; created_at: Date;
  role: 'USER' | 'ADMIN'; account_status: 'ACTIVE' | 'DISABLED';
  auth_kind: 'LOCAL' | 'PINCLODE'; agent_id?: string | null; public_no?: string | number | null;
  /** OwnLine only: the shop a buyer account belongs to (null = official scope). Absent on other sites. */
  shop_id?: string | null;
  /** Duplex only: B2B team membership & boss workspace fields. */
  team_agent_id?: string | null;
  team_name?: string | null;
  team_member_status?: 'ACTIVE' | 'DISABLED' | null;
  team_enabled?: boolean | null;
};
export type SessionRequest = Request & { user: User; sessionToken: string; sessionExpiresAt: Date };
const dummyHash = hashSync('invalid-account-placeholder', 12);
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const legacyOtpGuest = `u.email LIKE '%@guest.ownline.invalid' AND u.shop_id IS NULL AND u.auth_kind='LOCAL'
  AND u.role='USER' AND u.account_status='ACTIVE' AND EXISTS (SELECT 1 FROM ownline_otp_guests g WHERE g.user_id=u.id)`;
function sessionTokenOf(request: Request, cookieName: string): string | null {
  const token: unknown = request.cookies?.[cookieName];
  return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token) ? token : null;
}
const userEmailConstraints = ['users_email_key', 'users_email_official', 'users_email_per_shop'];
function isEmailUniqueViolation(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '23505'
    && 'constraint' in error && typeof error.constraint === 'string' && userEmailConstraints.includes(error.constraint);
}
export function toUser(row: UserRow, isDuplex = false): User {
  const pinclode = row.auth_kind === 'PINCLODE';
  const publicNo = row.public_no === null || row.public_no === undefined ? null : Number(row.public_no);
  const workspaceMode = !isDuplex
    ? undefined
    : pinclode && row.agent_id && row.role !== 'ADMIN'
      ? 'TEAM_OWNER' as const
      : !pinclode && row.team_agent_id
        ? 'TEAM_MEMBER' as const
        : 'RETAIL' as const;
  const teamAgentId = !isDuplex
    ? undefined
    : workspaceMode === 'TEAM_OWNER'
      ? (row.agent_id ?? null)
      : workspaceMode === 'TEAM_MEMBER'
        ? (row.team_agent_id ?? null)
        : null;
  const teamName = !isDuplex
    ? undefined
    : workspaceMode === 'TEAM_OWNER'
      ? (row.team_name ?? row.display_name)
      : workspaceMode === 'TEAM_MEMBER'
        ? (row.team_name ?? null)
        : null;
  return {
    id: row.id, email: pinclode ? '' : row.email, displayName: row.display_name,
    isDemo: row.is_demo, pointsBalance: row.points_balance, createdAt: row.created_at.toISOString(), role: row.role,
    authKind: row.auth_kind, agentId: row.agent_id ?? null,
    // PinClode accounts never expose the generated placeholder email or their public number.
    ...(pinclode || publicNo === null ? {} : { publicNo }),
    ...(isDuplex ? { workspaceMode, teamName, teamAgentId } : {}),
  };
}
@Injectable()
export class Authentication {
  constructor(private readonly db: Database, private readonly environment: Environment) {}
  get sandboxEnabled() { return this.environment.values.NODE_ENV !== 'production' && this.environment.values.LOCAL_SANDBOX; }
  /** Secure in production, and on any request that reached us over HTTPS (trusted proxy sets X-Forwarded-Proto). */
  private cookieOptions(response?: Response): CookieOptions {
    const https = response?.req?.secure === true;
    return { httpOnly: true, secure: this.environment.values.NODE_ENV === 'production' || https, sameSite: 'lax', path: '/' };
  }
  /**
   * Failed password attempts, two layers (2026-11-20): per account + client IP (10 / 15 min) locks out only the guesser,
   * and per account across all IPs (100 / 15 min) still stops spread-out guessing. A per-account-only limit let anyone
   * lock the real owner (or an admin) out with 10 wrong passwords.
   */
  private readonly loginFailures = new Map<string, { count: number; resetAt: number }>();
  private static readonly LOGIN_FAILURE_LIMIT = 10;
  private static readonly LOGIN_FAILURE_ACCOUNT_LIMIT = 100;
  private static readonly LOGIN_FAILURE_WINDOW_MS = 15 * 60_000;
  private loginFailureKey(email: string | undefined, scope?: UserShopScope) {
    return `${scope?.shopId ?? '-'}:${String(email ?? '').trim().toLowerCase()}`;
  }
  private assertLoginAllowed(key: string, limit = Authentication.LOGIN_FAILURE_LIMIT) {
    const entry = this.loginFailures.get(key);
    if (entry && entry.resetAt > Date.now() && entry.count >= limit) {
      throw new ApiFailure(429, 'RATE_LIMITED', 'Too many failed sign-in attempts');
    }
  }
  private recordLoginFailure(key: string) {
    const now = Date.now();
    if (this.loginFailures.size > 10_000) {
      for (const [k, v] of this.loginFailures) if (v.resetAt <= now) this.loginFailures.delete(k);
    }
    const entry = this.loginFailures.get(key);
    if (!entry || entry.resetAt <= now) this.loginFailures.set(key, { count: 1, resetAt: now + Authentication.LOGIN_FAILURE_WINDOW_MS });
    else entry.count += 1;
  }
  setSessionCookie(token: string, expiresAt: Date, response: Response) {
    // Remove the legacy API-only cookie so two cookies with the same name cannot disagree.
    response.clearCookie(this.environment.cookieName, { ...this.cookieOptions(response), path: '/api' });
    response.cookie(this.environment.cookieName, token, { ...this.cookieOptions(response), expires: expiresAt });
  }
  async issueSession(user: User, response: Response, expectedPasswordHash?: string): Promise<User> {
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + this.environment.sessionMaxAge);
    await this.db.transaction(async client => {
      const { rows: [account] } = await client.query<{ account_status: string; role: string; password_hash: string; auth_kind: string }>(
        'SELECT account_status,role,password_hash,auth_kind FROM users WHERE id=$1 FOR SHARE', [user.id]);
      if (!account || account.account_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_DISABLED', 'Account is disabled');
      if (account.auth_kind !== user.authKind) throw new ApiFailure(401, 'IDENTITY_CHANGED', 'Sign in again using the account identity provider');
      if (expectedPasswordHash && account.password_hash !== expectedPasswordHash) {
        throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'Invalid account or password');
      }
      const { rows: [agent] } = await client.query<{ status: string }>('SELECT status FROM agents WHERE user_id=$1 FOR SHARE', [user.id]);
      if (account.role !== 'ADMIN' && agent && agent.status !== 'ACTIVE') throw new ApiFailure(403, 'AGENT_NOT_ACTIVE', 'Agent account is suspended or terminated');
      await client.query('DELETE FROM sessions WHERE expires_at <= now()');
      await client.query('INSERT INTO sessions(token_hash, user_id, expires_at) VALUES($1,$2,$3)', [digest(token), user.id, expiresAt]);
    });
    this.setSessionCookie(token, expiresAt, response);
    return user;
  }
  /** `scope` is set only by OwnLine; undefined keeps the site-wide account behaviour of LinePool and ONCE. */
  async login(input: LoginInput, response: Response, scope?: UserShopScope, clientIp = '-') {
    const demoAlias = input.email === 'admin';
    const email = demoAlias
      ? this.environment.values.NODE_ENV !== 'production' ? this.environment.values.DEMO_EMAIL : undefined
      : input.email;
    const isDuplex = this.environment.siteId === 'duplex';
    const teamSelect = isDuplex
      ? `,tm.agent_id AS team_agent_id,tm.member_status AS team_member_status,COALESCE(ts.team_name,ta.name) AS team_name,COALESCE(ts.enabled,true) AS team_enabled`
      : '';
    const teamJoin = isDuplex
      ? `LEFT JOIN duplex_team_members tm ON tm.user_id=u.id
         LEFT JOIN agents ta ON ta.id=tm.agent_id
         LEFT JOIN duplex_team_settings ts ON ts.agent_id=tm.agent_id`
      : '';
    const { rows: [row] } = await this.db.query<UserRow>(
      `SELECT u.*,a.available_points AS points_balance,(SELECT agent.id FROM agents agent WHERE agent.user_id=u.id) AS agent_id${teamSelect}
       FROM users u JOIN point_accounts a ON a.user_id=u.id ${teamJoin} WHERE u.email=$1 AND u.auth_kind='LOCAL'
       AND ($2::boolean=false OR u.is_demo=true)${scope ? ' AND u.shop_id IS NOT DISTINCT FROM $3::uuid' : ''}`,
      scope ? [email, demoAlias, scope.shopId] : [email, demoAlias],
    );
    const accountKey = this.loginFailureKey(email, scope);
    const failureKey = `${accountKey}@${clientIp}`;
    this.assertLoginAllowed(failureKey);
    this.assertLoginAllowed(accountKey, Authentication.LOGIN_FAILURE_ACCOUNT_LIMIT);
    const valid = await compare(input.password, row?.password_hash ?? dummyHash);
    if (!row || !valid) {
      this.recordLoginFailure(failureKey);
      this.recordLoginFailure(accountKey);
      throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'Invalid account or password');
    }
    this.loginFailures.delete(failureKey);
    if (row.account_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_DISABLED', 'Account is disabled');
    if (isDuplex && row.team_agent_id) {
      if (row.team_member_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_DISABLED', 'Team member account is disabled');
      if (row.team_enabled === false) throw new ApiFailure(403, 'TEAM_SUSPENDED', 'Your team workspace is currently suspended');
    }
    return this.issueSession(toUser(row, isDuplex), response, row.password_hash);
  }
  async register(input: RegisterInput, response: Response, scope?: UserShopScope) {
    const passwordHash = await hash(input.password, 12);
    const row = await this.db.transaction(async client => {
      const { rows: [created] } = scope
        ? await this.insertScopedUser(client, input, passwordHash, scope)
        : await client.query<{ id: string }>(
          'INSERT INTO users(email,password_hash,display_name) VALUES($1,$2,$3) ON CONFLICT(email) DO NOTHING RETURNING id',
          [input.email, passwordHash, input.displayName],
        );
      if (!created) throw new ApiFailure(409, 'EMAIL_EXISTS', 'Email is already registered');
      await client.query('INSERT INTO point_accounts(user_id) VALUES($1)', [created.id]);
      const { rows: [user] } = await client.query<UserRow>(
        `SELECT u.*,a.available_points AS points_balance,(SELECT agent.id FROM agents agent WHERE agent.user_id=u.id) AS agent_id
         FROM users u JOIN point_accounts a ON a.user_id=u.id WHERE u.id=$1`, [created.id],
      );
      if (!user) throw new ApiFailure(500, 'WALLET_ACCOUNT_MISSING', 'Point account is missing');
      return user;
    });
    return this.issueSession(toUser(row, this.environment.siteId === 'duplex'), response, row.password_hash);
  }
  /** Old cookies are accepted only by the OTP recovery flow, never by SessionGuard. */
  async getLegacyOtpGuest(request: Request): Promise<string | null> {
    if (this.environment.siteId !== 'ownline' || userScopeOf(request)?.shopId !== null) return null;
    const token = sessionTokenOf(request, this.environment.cookieName);
    if (!token) return null;
    const { rows: [guest] } = await this.db.query<{ id: string }>(
      `SELECT u.id FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.expires_at>now() AND ${legacyOtpGuest}`, [digest(token)],
    );
    return guest?.id ?? null;
  }
  /** Attach a verified, unused email to the original user, preserving the wallet and all order references. */
  async claimLegacyOtpGuest(request: Request, email: string, response: Response): Promise<User> {
    const oldToken = sessionTokenOf(request, this.environment.cookieName);
    if (!oldToken || this.environment.siteId !== 'ownline' || userScopeOf(request)?.shopId !== null) {
      throw new ApiFailure(401, 'LEGACY_GUEST_EXPIRED', 'Open the original checkout in the browser that placed the order');
    }
    const token = randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + this.environment.sessionMaxAge);
    const displayName = email.split('@')[0]!.slice(0, 80);
    try {
      const user = await this.db.transaction(async client => {
        const { rows: [guest] } = await client.query<UserRow>(
          `UPDATE users u SET email=$2,display_name=$3
           WHERE ${legacyOtpGuest} AND u.id=(SELECT user_id FROM sessions WHERE token_hash=$1 AND expires_at>now())
           RETURNING u.*, (SELECT available_points FROM point_accounts WHERE user_id=u.id) AS points_balance`,
          [digest(oldToken), email, displayName],
        );
        if (!guest) throw new ApiFailure(401, 'LEGACY_GUEST_EXPIRED', 'Open the original checkout in the browser that placed the order');
        await client.query('DELETE FROM sessions WHERE user_id=$1', [guest.id]);
        await client.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,$3)', [digest(token), guest.id, expiresAt]);
        return toUser(guest);
      });
      this.setSessionCookie(token, expiresAt, response);
      return user;
    } catch (failure) {
      if (isEmailUniqueViolation(failure)) throw new ApiFailure(409, 'GUEST_EMAIL_IN_USE', 'Use an email address that does not already have an account');
      throw failure;
    }
  }
  /**
   * Email-code sign-in (OwnLine /otp, 2026-12-01; the caller has already checked the code). An existing self-service buyer
   * in this scope gets a session; a new email gets a real account with a random password (set one later with
   * forgot-password). Admins and agent accounts keep their password or provider login.
   */
  async emailSignIn(email: string, response: Response, scope?: UserShopScope): Promise<{ user: User; created: boolean }> {
    const { rows: [row] } = await this.db.query<UserRow>(
      `SELECT u.*,a.available_points AS points_balance,(SELECT agent.id FROM agents agent WHERE agent.user_id=u.id) AS agent_id
       FROM users u JOIN point_accounts a ON a.user_id=u.id WHERE u.email=$1${scope ? ' AND u.shop_id IS NOT DISTINCT FROM $2::uuid' : ''}`,
      scope ? [email, scope.shopId] : [email],
    );
    if (row) {
      if (row.auth_kind !== 'LOCAL' || row.role !== 'USER' || row.agent_id) {
        throw new ApiFailure(403, 'PASSWORD_LOGIN_REQUIRED', 'Sign in to this account with its password');
      }
      if (row.account_status !== 'ACTIVE') throw new ApiFailure(403, 'ACCOUNT_DISABLED', 'Account is disabled');
      return { user: await this.issueSession(toUser(row), response, row.password_hash), created: false };
    }
    const displayName = email.split('@')[0]!.slice(0, 80) || 'OwnLine';
    const user = await this.register({ email, password: randomBytes(32).toString('hex'), displayName }, response, scope);
    return { user, created: true };
  }
  /**
   * Scoped registration works both while users.email is still globally unique and after it becomes unique per shop:
   * any unique violation inside a savepoint means the email is taken in this scope (or, before the switch, anywhere).
   */
  private async insertScopedUser(client: Pick<PoolClient, 'query'>, input: RegisterInput, passwordHash: string, scope: UserShopScope) {
    await client.query('SAVEPOINT scoped_register');
    try {
      const result = await client.query<{ id: string }>(
        'INSERT INTO users(email,password_hash,display_name,shop_id) VALUES($1,$2,$3,$4) RETURNING id',
        [input.email, passwordHash, input.displayName, scope.shopId]);
      await client.query('RELEASE SAVEPOINT scoped_register');
      return result;
    } catch (failure) {
      await client.query('ROLLBACK TO SAVEPOINT scoped_register');
      await client.query('RELEASE SAVEPOINT scoped_register');
      if (isEmailUniqueViolation(failure)) return { rows: [] as Array<{ id: string }> };
      throw failure;
    }
  }
  async updateProfile(userId: string, sessionToken: string, input: AccountProfileInput, scope?: UserShopScope): Promise<Account> {
    const tokenHash = digest(sessionToken);
    try {
      return await this.db.transaction(async client => {
        const scopeCondition = scope ? ' AND u.shop_id IS NOT DISTINCT FROM $2::uuid' : '';
        const values = scope ? [userId, scope.shopId] : [userId];
        const { rows: [row] } = await client.query<UserRow & { phone_number: string | null }>(
          `SELECT u.*,a.available_points AS points_balance,(SELECT agent.id FROM agents agent WHERE agent.user_id=u.id) AS agent_id
           FROM users u JOIN point_accounts a ON a.user_id=u.id WHERE u.id=$1${scopeCondition} FOR UPDATE OF u`, values,
        );
        // Check again after acquiring the user lock, using a fresh statement snapshot after any concurrent email change.
        const session = await client.query(
          'SELECT token_hash FROM sessions WHERE user_id=$1 AND token_hash=$2 AND expires_at>now()', [userId, tokenHash],
        );
        if (!row || !session.rowCount || row.account_status !== 'ACTIVE') throw new ApiFailure(401, 'UNAUTHENTICATED', 'Login is required');
        if (row.auth_kind === 'PINCLODE' && input.field !== 'displayName') {
          throw new ApiFailure(409, 'PINCLODE_LOGIN_REQUIRED', 'Manage PinClode credentials with the connection provider');
        }
        if (input.field !== 'displayName' && !await compare(input.currentPassword, row.password_hash)) {
          throw new ApiFailure(403, 'INVALID_CURRENT_PASSWORD', 'Current password is incorrect');
        }
        // Field names are selected locally, never interpolated from the request.
        const column = input.field === 'displayName' ? 'display_name' : input.field === 'email' ? 'email' : input.field === 'password' ? 'password_hash' : 'phone_number';
        const value = input.field === 'displayName' ? input.displayName : input.field === 'email' ? input.email : input.field === 'password' ? await hash(input.newPassword, 12) : input.phoneNumber;
        await client.query(`UPDATE users SET ${column}=$2 WHERE id=$1`, [userId, value]);
        const isDuplex = this.environment.siteId === 'duplex';
        const teamSelect = isDuplex
          ? `,tm.agent_id AS team_agent_id,tm.member_status AS team_member_status,
              COALESCE(ts_member.team_name, ta_member.name, ts_owner.team_name) AS team_name,
              COALESCE(ts_member.enabled, true) AS team_enabled`
          : '';
        const teamJoin = isDuplex
          ? `LEFT JOIN duplex_team_members tm ON tm.user_id=u.id
             LEFT JOIN agents ta_member ON ta_member.id=tm.agent_id
             LEFT JOIN duplex_team_settings ts_member ON ts_member.agent_id=tm.agent_id
             LEFT JOIN agents ta_owner ON ta_owner.user_id=u.id
             LEFT JOIN duplex_team_settings ts_owner ON ts_owner.agent_id=ta_owner.id`
          : '';
        const { rows: [updated] } = await client.query<UserRow & { phone_number: string | null }>(
          `SELECT u.*,a.available_points AS points_balance,(SELECT agent.id FROM agents agent WHERE agent.user_id=u.id) AS agent_id${teamSelect}
           FROM users u JOIN point_accounts a ON a.user_id=u.id ${teamJoin} WHERE u.id=$1`, [userId],
        );
        if (!updated) throw new ApiFailure(401, 'UNAUTHENTICATED', 'Login is required');
        if (input.field === 'password' || (input.field === 'email' && input.email !== row.email)) {
          await client.query('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2', [userId, tokenHash]);
          await client.query('DELETE FROM password_reset_tokens WHERE user_id=$1', [userId]);
        }
        return { ...toUser(updated, isDuplex), phoneNumber: updated.phone_number,
          preferences: { expiryNotice: updated.expiry_notice, language: 'zh-CN' } };
      });
    } catch (failure) {
      if (input.field === 'email' && isEmailUniqueViolation(failure)) {
        throw new ApiFailure(409, 'EMAIL_EXISTS', 'Email is already registered');
      }
      throw failure;
    }
  }
  async getSession(request: Request) {
    const token = sessionTokenOf(request, this.environment.cookieName);
    if (!token) return null;
    const isDuplex = this.environment.siteId === 'duplex';
    const teamSelect = isDuplex
      ? `,tm.agent_id AS team_agent_id,tm.member_status AS team_member_status,
          COALESCE(ts_member.team_name, ta_member.name, ts_owner.team_name) AS team_name,
          COALESCE(ts_member.enabled, true) AS team_enabled`
      : '';
    const teamJoin = isDuplex
      ? `LEFT JOIN duplex_team_members tm ON tm.user_id=u.id
         LEFT JOIN agents ta_member ON ta_member.id=tm.agent_id
         LEFT JOIN duplex_team_settings ts_member ON ts_member.agent_id=tm.agent_id
         LEFT JOIN agents ta_owner ON ta_owner.user_id=u.id
         LEFT JOIN duplex_team_settings ts_owner ON ts_owner.agent_id=ta_owner.id`
      : '';
    const { rows: [row] } = await this.db.query<UserRow & { session_expires_at: Date }>(
      `SELECT u.*,a.available_points AS points_balance,s.expires_at AS session_expires_at,
        (SELECT agent.id FROM agents agent WHERE agent.user_id=u.id) AS agent_id${teamSelect}
       FROM users u JOIN point_accounts a ON a.user_id=u.id JOIN sessions s ON s.user_id=u.id
       ${teamJoin}
       WHERE s.token_hash=$1 AND s.expires_at>now() AND u.account_status='ACTIVE'
       AND ($2 <> 'ownline' OR u.email NOT LIKE '%@guest.ownline.invalid')
       AND (u.role='ADMIN' OR NOT EXISTS(SELECT 1 FROM agents a WHERE a.user_id=u.id AND a.status<>'ACTIVE'))
       AND (u.auth_kind='LOCAL' OR EXISTS(SELECT 1 FROM pc_agent_identities identity
         JOIN agents agent ON agent.id=identity.agent_id AND agent.user_id=u.id AND agent.status='ACTIVE'
         WHERE identity.user_id=u.id AND identity.site_id=$2 AND identity.application_id=$3 AND identity.issuer=$4))`,
      [digest(token), this.environment.siteId, this.environment.values.PC_APPLICATION_ID, this.environment.values.PC_ISSUER],
    );
    // Legacy password-less guests (migration 080, retired 2026-12-01) no longer count as signed in anywhere.
    if (!row) return null;
    if (isDuplex && row.team_agent_id && (row.team_member_status !== 'ACTIVE' || row.team_enabled === false)) return null;
    // OwnLine: a session only counts on hosts of the scope its account belongs to (cookies are host-only too).
    const scope = userScopeOf(request);
    if (scope && (row.shop_id ?? null) !== scope.shopId) return null;
    // OwnLine web (P1-04): a tab names the account it is showing; if this browser has since signed in as someone else,
    // refuse instead of serving the other account's data to the stale tab. Requests without the header are unchanged.
    const expected = request.headers?.['x-ownline-expect-user'];
    if (typeof expected === 'string' && expected !== '' && expected !== row.id) {
      throw new ApiFailure(409, 'SESSION_CHANGED', 'The signed-in account changed in another tab');
    }
    return { user: toUser(row, isDuplex), token, expiresAt: row.session_expires_at };
  }
  async logout(request: SessionRequest, response: Response) {
    await this.db.query('DELETE FROM sessions WHERE token_hash=$1', [digest(request.sessionToken)]);
    response.clearCookie(this.environment.cookieName, this.cookieOptions(response));
    response.clearCookie(this.environment.cookieName, { ...this.cookieOptions(response), path: '/api' });
  }
}
@Injectable()
export class SessionGuard implements CanActivate {
  constructor(private readonly authentication: Authentication) {}
  async canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<SessionRequest>();
    const session = await this.authentication.getSession(request);
    if (!session) throw new ApiFailure(401, 'UNAUTHENTICATED', 'Login is required');
    request.user = session.user;
    request.sessionToken = session.token;
    request.sessionExpiresAt = session.expiresAt;
    return true;
  }
}
