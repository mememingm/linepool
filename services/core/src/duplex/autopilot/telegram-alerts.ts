import { Injectable, Logger } from '@nestjs/common';
import { request as httpsRequest } from 'node:https';
import { Environment } from '../../environment.js';

/**
 * Dedicated Telegram push client for B2B Autopilot high-intent handoffs and L5 circuit-breaker alerts.
 * Uses DUPLEX_TG_BOT_TOKEN over IPv4 HTTPS (non-blocking, best-effort with clear error reporting on test calls).
 */
@Injectable()
export class AutopilotTelegramAlerts {
  private readonly logger = new Logger('AutopilotTelegramAlerts');

  constructor(private readonly environment: Environment) {}

  get configured(): boolean {
    return Boolean(this.environment.values.DUPLEX_TG_BOT_TOKEN);
  }

  private webOrigin(): string {
    return (this.environment.values.OWNLINE_PUBLIC_BASE_URL || this.environment.values.WEB_ORIGIN || 'https://noonping.com')
      .replace(/\/+$/, '');
  }

  private resolveChatId(teamChatId: string | null | undefined): string | null {
    const clean = teamChatId?.trim();
    if (clean && /^-?\d{1,20}$/.test(clean)) return clean;
    const opsFallback = this.environment.values.OWNLINE_OPS_ALERT_TELEGRAM_CHAT?.trim();
    if (opsFallback && /^-?\d{1,20}$/.test(opsFallback)) return opsFallback;
    return null;
  }

  async sendText(
    chatId: string,
    text: string,
    button?: { text: string; url: string },
  ): Promise<void> {
    const token = this.environment.values.DUPLEX_TG_BOT_TOKEN;
    if (!token) throw new Error('Telegram Bot 未配置（缺少 DUPLEX_TG_BOT_TOKEN）');
    const body: Record<string, unknown> = {
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: true },
    };
    if (button) {
      body.reply_markup = { inline_keyboard: [[{ text: button.text, url: button.url }]] };
    }
    const payload = JSON.stringify(body);
    await new Promise<void>((resolve, reject) => {
      const req = httpsRequest(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        family: 4,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        timeout: 12_000,
      }, res => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data) as { ok?: boolean; description?: string };
            if (parsed.ok) resolve();
            else reject(new Error(parsed.description ?? `Telegram HTTP ${res.statusCode}`));
          } catch {
            reject(new Error(`Telegram HTTP ${res.statusCode}`));
          }
        });
      });
      req.on('timeout', () => req.destroy(new Error('Telegram push timeout')));
      req.on('error', reject);
      req.end(payload);
    });
  }

  async notifyHandoff(input: {
    teamChatId: string | null;
    teamName: string;
    phoneNumber: string;
    memberName: string;
    peer: string;
    intentScore: number;
    reasonZh: string;
    latestInbound: string;
    playbookName?: string | null;
  }): Promise<void> {
    const chatId = this.resolveChatId(input.teamChatId);
    if (!chatId || !this.configured) return;
    const isHot = input.intentScore >= 70;
    const header = isHot ? '🔥 【NoonPing AI 高意向转人工】' : '🚨 【NoonPing AI 异常/人工接管提醒】';
    const text = [
      header,
      `团队：${input.teamName}`,
      `托管号：${input.phoneNumber}（归属：${input.memberName}）`,
      `客户号码：${input.peer}`,
      `意向评分：${input.intentScore} / 100${input.playbookName ? ` · 剧本：${input.playbookName}` : ''}`,
      `触发原因：${input.reasonZh}`,
      input.latestInbound ? `客户最新回复：「${input.latestInbound.slice(0, 260)}」` : '',
      'AI 已暂停该会话自动回复，请及时在 NoonPing App 或工作台人工跟进！',
    ].filter(Boolean).join('\n');

    try {
      await this.sendText(chatId, text, {
        text: '打开工作台查看对话',
        url: `${this.webOrigin()}/agent/autopilot?tab=threads`,
      });
    } catch (err) {
      this.logger.warn(`Failed to send TG handoff alert: ${err instanceof Error ? err.message : 'unknown'}`);
    }
  }

  async notifyCircuitBreak(input: {
    teamChatId: string | null;
    teamName: string;
    phoneNumber: string;
    memberName: string;
    healthScore: number;
    cooldownHours: number;
    reason: string;
  }): Promise<void> {
    const chatId = this.resolveChatId(input.teamChatId);
    if (!chatId || !this.configured) return;
    const text = [
      '⚠️ 【NoonPing 防风控自动熔断告警】',
      `团队：${input.teamName}`,
      `受保护号码：${input.phoneNumber}（归属：${input.memberName}）`,
      `当前健康分：${input.healthScore} / 100`,
      `熔断原因：${input.reason}`,
      `自动保护：已暂停主动外发 ${input.cooldownHours} 小时（已聊上客户仍可正常回复）。`,
    ].join('\n');

    try {
      await this.sendText(chatId, text, {
        text: '前往号码健康大盘',
        url: `${this.webOrigin()}/agent/autopilot?tab=lines`,
      });
    } catch (err) {
      this.logger.warn(`Failed to send TG circuit alert: ${err instanceof Error ? err.message : 'unknown'}`);
    }
  }
}
