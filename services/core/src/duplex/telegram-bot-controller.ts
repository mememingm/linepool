import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request } from 'express';
import { ApiFailure, SignedWebhook } from '../http.js';
import { DuplexTelegramBot } from './telegram-bot.js';

/** Telegram Bot API webhook for @noonping_bot. Secret header replaces Origin checks; no session/cookie is sent by Telegram. */
@Controller('duplex/telegram')
export class DuplexTelegramWebhookController {
  constructor(private readonly bot: DuplexTelegramBot) {}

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
