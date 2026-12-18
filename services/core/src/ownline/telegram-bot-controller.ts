import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { ApiFailure, SignedWebhook } from '../http.js';
import { OwnlineTelegramBot } from './telegram-bot.js';

/** Telegram Bot API webhook for @ownline_bot. Secret header replaces Origin checks; no session/cookie is sent by Telegram. */
@Controller('ownline/telegram')
export class OwnlineTelegramWebhookController {
  constructor(private readonly bot: OwnlineTelegramBot) {}

  @Post('webhook')
  @SignedWebhook()
  @SkipThrottle()
  @HttpCode(200)
  webhook(@Req() request: Request, @Body() update: unknown) {
    const header = request.headers['x-telegram-bot-api-secret-token'];
    if (!this.bot.verifySecret(typeof header === 'string' ? header : undefined)) {
      throw new ApiFailure(401, 'UNAUTHORIZED', 'Invalid Telegram webhook secret');
    }
    this.bot.handleUpdate(update);
    return { ok: true };
  }
}
