import { Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectThrottlerOptions, InjectThrottlerStorage, ThrottlerGuard,
  type ThrottlerModuleOptions, type ThrottlerStorage } from '@nestjs/throttler';
import type { Request } from 'express';
import { Authentication } from './authentication.js';

@Injectable()
export class BusinessThrottlerGuard extends ThrottlerGuard {
  constructor(@InjectThrottlerOptions() options: ThrottlerModuleOptions,
    @InjectThrottlerStorage() storage: ThrottlerStorage, reflector: Reflector,
    private readonly auth: Authentication) { super(options, storage, reflector); }
  protected override async getTracker(request: Request): Promise<string> {
    // Public authentication endpoints always use the verified client IP, even with a valid cookie.
    const routePath = (request.route?.path ?? request.path).replace(/\/{2,}/g, '/');
    if (!/^\/api\/(?:storefront\/v1\/)?auth\/(?:login|register|register\/email-code|email-signin|email-signin\/code|forgot-password|reset-password)\/*$/i.test(routePath)) {
      const session = await this.auth.getSession(request);
      if (session) return `account:${session.user.id}`;
    }
    return super.getTracker(request);
  }
}
