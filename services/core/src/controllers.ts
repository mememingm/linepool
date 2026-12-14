import { Body, Controller, Get, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import {
  forgotPasswordInputSchema, resetPasswordInputSchema, type ForgotPasswordInput, type ResetPasswordInput,
  loginInputSchema, registerInputSchema,
  registerEmailCodeInputSchema, type RegisterEmailCodeInput,
  emailSignInCodeInputSchema, emailSignInInputSchema, type EmailSignInInput,
  type LoginInput, type RegisterInput,
} from '@westripa/contracts';
import { Authentication, SessionGuard, type SessionRequest } from './authentication.js';
import { ApiFailure, SchemaPipe } from './http.js';
import { Database } from './database.js';
import { Environment } from './environment.js';
import { PasswordRecovery } from './password-recovery.js';
import { RegistrationEmail } from './registration-email.js';
import { TurnstileVerifier } from './turnstile.js';
import { userScopeOf } from './shop-scope.js';

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: Authentication, private readonly registrationEmail: RegistrationEmail,
    private readonly turnstile: TurnstileVerifier, private readonly environment: Environment) {}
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
    if (this.environment.siteId !== 'ownline' || !this.registrationEmail.required) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    await this.turnstile.verify(request, input.turnstileToken, { requireFullNativeHeaders: true });
    return { data: await this.registrationEmail.send(input.email, userScopeOf(request), 'signin', request.ip) };
  }
  @Post('email-signin')
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async emailSignIn(@Req() request: SessionRequest, @Body(new SchemaPipe(emailSignInInputSchema)) input: EmailSignInInput, @Res({ passthrough: true }) response: Response) {
    if (this.environment.siteId !== 'ownline' || !this.registrationEmail.required) throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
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
    this.auth.setSessionCookie(request.sessionToken, request.sessionExpiresAt, response);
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

@Controller('health')
export class HealthController {
  constructor(private readonly db: Database, private readonly environment: Environment) {}
  @Get()
  async health() {
    await this.db.query('SELECT 1');
    return { data: { status: 'ok', database: 'ok', mode: this.environment.values.PC_MODE } };
  }
}
