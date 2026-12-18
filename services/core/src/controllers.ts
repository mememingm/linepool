import { Body, Controller, Get, Param, Patch, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import {
  forgotPasswordInputSchema, resetPasswordInputSchema, type ForgotPasswordInput, type ResetPasswordInput,
  accountProfileInputSchema, createOrderInputSchema, inboxQuerySchema, inboxWaitInputSchema, listQuerySchema, loginInputSchema, markReadInputSchema,
  createRenewalInputSchema, paginationQuerySchema, usageQuerySchema,
  numbersQuerySchema, pointsQuerySchema, preferencesInputSchema, registerInputSchema, uuidSchema,
  registerEmailCodeInputSchema, type RegisterEmailCodeInput,
  emailSignInCodeInputSchema, emailSignInInputSchema, type EmailSignInInput,
  type CreateOrderInput, type InboxQuery, type ListQuery, type LoginInput, type NumbersQuery,
  type AccountProfileInput, type PointsQuery, type RegisterInput, type CreateRenewalInput, type PaginationQuery, type UsageQuery,
} from '@linepool/contracts';
import { Authentication, SessionGuard, type SessionRequest } from './authentication.js';
import { ApiFailure, SchemaPipe } from './http.js';
import { Database } from './database.js';
import { Environment } from './environment.js';
import { Ordering } from './ordering.js';
import { Workspace } from './workspace.js';
import { NumberServices } from './number-services.js';
import { PasswordRecovery } from './password-recovery.js';
import { RegistrationEmail } from './registration-email.js';
import { TurnstileVerifier } from './turnstile.js';
import { PcConnections } from './pc/connections.js';
import { userScopeOf } from './shop-scope.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: Authentication, private readonly registrationEmail: RegistrationEmail, private readonly turnstile: TurnstileVerifier) {}
  @Get('register/email-code')
  registerEmailRequirement() {
    return { data: { required: this.registrationEmail.required } };
  }
  @Post('register/email-code')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async registerEmailCode(@Req() request: SessionRequest, @Body(new SchemaPipe(registerEmailCodeInputSchema)) input: RegisterEmailCodeInput) {
    await this.turnstile.verify(request, input.turnstileToken);
    return { data: await this.registrationEmail.send(input.email, userScopeOf(request), 'register', request.ip) };
  }
  @Post('login')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async login(@Req() request: SessionRequest, @Body(new SchemaPipe(loginInputSchema)) input: LoginInput, @Res({ passthrough: true }) response: Response) {
    await this.turnstile.verify(request, input.turnstileToken);
    return { data: await this.auth.login(input, response, userScopeOf(request), request.ip ?? '-') };
  }
  @Post('register')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  async register(@Req() request: SessionRequest, @Body(new SchemaPipe(registerInputSchema)) input: RegisterInput, @Res({ passthrough: true }) response: Response) {
    await this.turnstile.verify(request, input.turnstileToken);
    const scope = userScopeOf(request);
    this.registrationEmail.check(input.email, input.emailCode, scope);
    const user = await this.auth.register(input, response, scope);
    this.registrationEmail.consume(input.email, scope);
    return { data: user };
  }
  /** OwnLine email-code sign-in (new or existing buyer). Only where verification email is configured. */
  @Post('email-signin/code')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async emailSignInCode(@Req() request: SessionRequest, @Body(new SchemaPipe(emailSignInCodeInputSchema)) input: RegisterEmailCodeInput) {
    if (!this.registrationEmail.required) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    await this.turnstile.verify(request, input.turnstileToken, { requireFullNativeHeaders: true });
    return { data: await this.registrationEmail.send(input.email, userScopeOf(request), 'signin', request.ip) };
  }
  @Post('email-signin')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async emailSignIn(@Req() request: SessionRequest, @Body(new SchemaPipe(emailSignInInputSchema)) input: EmailSignInInput, @Res({ passthrough: true }) response: Response) {
    if (!this.registrationEmail.required) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    const scope = userScopeOf(request);
    this.registrationEmail.check(input.email, input.emailCode, scope, 'signin');
    this.registrationEmail.consume(input.email, scope, 'signin');
    const user = input.claimGuest
      ? await this.auth.claimLegacyOtpGuest(request, input.email, response)
      : (await this.auth.emailSignIn(input.email, response, scope)).user;
    return { data: user };
  }
  @Get('me')
  @UseGuards(SessionGuard)
  me(@Req() request: SessionRequest, @Res({ passthrough: true }) response: Response) {
    // Existing API-only sessions migrate during the shared login page's session check.
    if (!request.sessionCookieRefreshed) {
      this.auth.setSessionCookie(request.sessionToken, request.sessionExpiresAt, response);
    }
    return { data: request.user };
  }
  @Post('logout')
  @UseGuards(SessionGuard)
  async logout(@Req() request: SessionRequest, @Res({ passthrough: true }) response: Response) {
    await this.auth.logout(request, response);
    return { data: { loggedOut: true } };
  }
}
@Controller('auth')
export class PasswordRecoveryController {
  constructor(private readonly recovery: PasswordRecovery, private readonly turnstile: TurnstileVerifier) {}
  @Post('forgot-password')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  async forgotPassword(@Req() request: SessionRequest, @Body(new SchemaPipe(forgotPasswordInputSchema)) input: ForgotPasswordInput) {
    await this.turnstile.verify(request, input.turnstileToken);
    return { data: await this.recovery.request(input, userScopeOf(request)) };
  }
  @Post('reset-password')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async resetPassword(@Req() request: SessionRequest, @Body(new SchemaPipe(resetPasswordInputSchema)) input: ResetPasswordInput) {
    return { data: await this.recovery.reset(input, userScopeOf(request)) };
  }
}
@Controller()
@UseGuards(SessionGuard)
export class WorkspaceController {
  constructor(private readonly workspace: Workspace, private readonly ordering: Ordering, private readonly auth: Authentication,
    private readonly connections: PcConnections) {}
  @Get('catalog')
  async catalog() { return { data: await this.workspace.catalog() }; }
  @Get('dashboard')
  async dashboard(@Req() request: SessionRequest) { return { data: await this.workspace.dashboard(request.user.id) }; }
  @Get('dashboard/overview')
  async overview(@Req() request: SessionRequest) { return { data: await this.workspace.dashboardOverview(request.user.id) }; }
  @Get('numbers')
  numbers(@Req() request: SessionRequest, @Query(new SchemaPipe(numbersQuerySchema)) input: NumbersQuery) {
    return this.workspace.numbers(request.user.id, input);
  }
  @Get('orders')
  orders(@Req() request: SessionRequest, @Query(new SchemaPipe(listQuerySchema)) input: ListQuery) {
    return this.workspace.orders(request.user.id, input);
  }
  @Get('orders/:id')
  async order(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string) {
    return { data: await this.workspace.orderDetail(request.user.id, id) };
  }
  @Post('orders')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async createOrder(@Req() request: SessionRequest, @Body(new SchemaPipe(createOrderInputSchema)) input: CreateOrderInput) {
    return { data: await this.ordering.create(request.user.id, input) };
  }
  @Get('inbox')
  inbox(@Req() request: SessionRequest, @Query(new SchemaPipe(inboxQuerySchema)) input: InboxQuery) {
    return this.workspace.inbox(request.user.id, input);
  }
  @Post('inbox/wait')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async waitInbox(@Req() request: SessionRequest, @Body(new SchemaPipe(inboxWaitInputSchema)) input: z.infer<typeof inboxWaitInputSchema>) {
    return { data: await this.connections.waitInbox(request.user, request.sessionToken, input) };
  }
  @Post('inbox/read')
  async markRead(@Req() request: SessionRequest, @Body(new SchemaPipe(markReadInputSchema)) input: z.infer<typeof markReadInputSchema>) {
    return { data: await this.workspace.markRead(request.user.id, input.ids) };
  }
  @Get('points')
  points(@Req() request: SessionRequest, @Query(new SchemaPipe(pointsQuerySchema)) input: PointsQuery) {
    return this.workspace.points(request.user.id, input);
  }
  @Get('account')
  async account(@Req() request: SessionRequest) { return { data: { ...await this.workspace.account(request.user.id), sandboxEnabled: this.auth.sandboxEnabled } }; }
  @Patch('account/profile')
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async profile(@Req() request: SessionRequest, @Body(new SchemaPipe(accountProfileInputSchema)) input: AccountProfileInput) {
    return { data: await this.auth.updateProfile(request.user.id, request.sessionToken, input) };
  }
  @Patch('account/preferences')
  async preferences(@Req() request: SessionRequest, @Body(new SchemaPipe(preferencesInputSchema)) input: z.infer<typeof preferencesInputSchema>) {
    return { data: await this.workspace.preferences(request.user.id, input.expiryNotice) };
  }
}
@Controller('numbers/:id')
@UseGuards(SessionGuard)
export class NumberServicesController {
  constructor(private readonly numbers: NumberServices) {}
  @Get('renewal-options')
  async options(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string) {
    return { data: await this.numbers.options(request.user.id, id) };
  }
  @Get('renewals')
  records(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Query(new SchemaPipe(paginationQuerySchema)) input: PaginationQuery) {
    return this.numbers.list(request.user.id, id, input);
  }
  @Post('renewals')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async create(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Body(new SchemaPipe(createRenewalInputSchema)) input: CreateRenewalInput) {
    return { data: await this.numbers.create(request.user.id, id, input) };
  }
  @Get('usage')
  async usage(@Req() request: SessionRequest, @Param('id', new SchemaPipe(uuidSchema)) id: string,
    @Query(new SchemaPipe(usageQuerySchema)) input: UsageQuery) {
    return { data: await this.numbers.usage(request.user.id, id, input) };
  }
}
/** Public, aggregated storefront summary for the home page (no session; no stock counts). */
@Controller('catalog')
export class CatalogSummaryController {
  constructor(private readonly workspace: Workspace) {}
  @Get('summary')
  async summary() { return { data: await this.workspace.catalogSummary() }; }
}
@Controller('health')
export class HealthController {
  constructor(private readonly db: Database, private readonly environment: Environment) {}
  @Get()
  async health() {
    await this.db.query('SELECT 1');
    return { data: { status: 'ok', database: 'ok', mode: this.environment.pcProvider === 'pingcode' ? 'real' : 'mock' } };
  }
}
