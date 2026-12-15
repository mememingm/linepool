import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { z } from 'zod';
import {
  emailSignInCodeInputSchema,
  emailSignInInputSchema,
  forgotPasswordInputSchema,
  loginInputSchema,
  registerEmailCodeInputSchema,
  registerInputSchema,
  resetPasswordInputSchema,
  type EmailSignInInput,
  type ForgotPasswordInput,
  type LoginInput,
  type RegisterEmailCodeInput,
  type RegisterInput,
  type ResetPasswordInput,
} from '@westripa/contracts';
import { ownlineAccountProfileInputSchema } from '@westripa/contracts/ownline';
import { Authentication, SessionGuard, type SessionRequest } from '../authentication.js';
import { Environment } from '../environment.js';
import { ApiFailure, SchemaPipe } from '../http.js';
import { PasswordRecovery } from '../password-recovery.js';
import { RegistrationEmail } from '../registration-email.js';
import { userScopeOf } from '../shop-scope.js';
import { TurnstileVerifier } from '../turnstile.js';

/**
 * Versioned Storefront Auth facade (`/api/storefront/v1/auth/*`).
 * Delegates 1-to-1 to the shared Authentication / RegistrationEmail / PasswordRecovery services
 * with identical throttling, Turnstile verification, and site-isolation gates.
 */
@Controller('storefront/v1/auth')
export class StorefrontAuthController {
  constructor(
    private readonly auth: Authentication,
    private readonly registrationEmail: RegistrationEmail,
    private readonly recovery: PasswordRecovery,
    private readonly turnstile: TurnstileVerifier,
    private readonly environment: Environment,
  ) {}

  @Get('me')
  @UseGuards(SessionGuard)
  me(@Req() request: SessionRequest, @Res({ passthrough: true }) response: Response) {
    this.auth.setSessionCookie(request.sessionToken, request.sessionExpiresAt, response);
    return { data: request.user };
  }

  @Get('register/email-code')
  registerEmailRequirement() {
    return { data: { required: this.registrationEmail.required } };
  }

  @Post('register/email-code')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async registerEmailCode(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(registerEmailCodeInputSchema)) input: RegisterEmailCodeInput,
  ) {
    await this.turnstile.verify(request, input.turnstileToken);
    return { data: await this.registrationEmail.send(input.email, userScopeOf(request), 'register', request.ip) };
  }

  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async login(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(loginInputSchema)) input: LoginInput,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.turnstile.verify(request, input.turnstileToken);
    return { data: await this.auth.login(input, response, userScopeOf(request), request.ip ?? '-') };
  }

  @Post('register')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  async register(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(registerInputSchema)) input: RegisterInput,
    @Res({ passthrough: true }) response: Response,
  ) {
    await this.turnstile.verify(request, input.turnstileToken);
    const scope = userScopeOf(request);
    this.registrationEmail.check(input.email, input.emailCode, scope);
    const user = await this.auth.register(input, response, scope);
    this.registrationEmail.consume(input.email, scope);
    return { data: user };
  }

  @Post('email-signin/code')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async emailSignInCode(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(emailSignInCodeInputSchema)) input: RegisterEmailCodeInput,
  ) {
    if (this.environment.siteId !== 'ownline' || !this.registrationEmail.required) {
      throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    }
    await this.turnstile.verify(request, input.turnstileToken, { requireFullNativeHeaders: true });
    return { data: await this.registrationEmail.send(input.email, userScopeOf(request), 'signin', request.ip) };
  }

  @Post('email-signin')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  async emailSignIn(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(emailSignInInputSchema)) input: EmailSignInInput,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (this.environment.siteId !== 'ownline' || !this.registrationEmail.required) {
      throw new ApiFailure(404, 'NOT_FOUND', 'Not found');
    }
    const scope = userScopeOf(request);
    this.registrationEmail.check(input.email, input.emailCode, scope, 'signin');
    this.registrationEmail.consume(input.email, scope, 'signin');
    const user = input.claimGuest
      ? await this.auth.claimLegacyOtpGuest(request, input.email, response)
      : (await this.auth.emailSignIn(input.email, response, scope)).user;
    return { data: user };
  }

  @Post('forgot-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  async forgotPassword(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(forgotPasswordInputSchema)) input: ForgotPasswordInput,
  ) {
    await this.turnstile.verify(request, input.turnstileToken);
    return { data: await this.recovery.request(input, userScopeOf(request)) };
  }

  @Post('reset-password')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async resetPassword(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(resetPasswordInputSchema)) input: ResetPasswordInput,
  ) {
    return { data: await this.recovery.reset(input, userScopeOf(request)) };
  }

  @Post('logout')
  @HttpCode(200)
  @UseGuards(SessionGuard)
  async logout(@Req() request: SessionRequest, @Res({ passthrough: true }) response: Response) {
    await this.auth.logout(request, response);
    return { data: { loggedOut: true } };
  }

  @Patch('profile')
  @UseGuards(SessionGuard)
  @Throttle({ default: { limit: 5, ttl: 60000 } })
  async updateProfile(
    @Req() request: SessionRequest,
    @Body(new SchemaPipe(ownlineAccountProfileInputSchema)) input: z.infer<typeof ownlineAccountProfileInputSchema>,
  ) {
    const profile = 'field' in input ? input : { field: 'displayName' as const, displayName: input.displayName };
    if (profile.field === 'email' && this.registrationEmail.required) {
      throw new ApiFailure(409, 'EMAIL_CHANGE_UNAVAILABLE', 'Email changes need verification and are not available yet');
    }
    return { data: await this.auth.updateProfile(request.user.id, request.sessionToken, profile, userScopeOf(request)) };
  }
}
