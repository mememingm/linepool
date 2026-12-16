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
    const routePath = request.route?.path ?? request.path;
    // Login throttles by (IP + target loginId) so 100+ staff behind one office NAT Wi-Fi can sign in simultaneously
    // while brute-force attempts against any single account remain capped at 10/min.
    if (/^\/api\/auth\/login\/*$/i.test(routePath)) {
      const ip = await super.getTracker(request);
      const rawBody = request.body as Record<string, unknown> | undefined;
      const loginKey = typeof rawBody?.email === 'string' ? rawBody.email.trim().toLowerCase().slice(0, 120) : '';
      return loginKey ? `login:${ip}:${loginKey}` : `login:${ip}`;
    }
    // Other public authentication endpoints always use the verified client IP, even with a valid cookie.
    if (!/^\/api\/auth\/(?:register|register\/email-code|forgot-password|reset-password)\/*$/i.test(routePath)) {
      const session = await this.auth.getSession(request);
      if (session) return `account:${session.user.id}`;
    }
    return super.getTracker(request);
  }
}
