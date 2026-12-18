import { Injectable, Logger } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { Environment } from '../environment.js';
import { OwnlineScopes } from './scope.js';
import { OwnlineCatalog } from './catalog.js';

type InlineButton = { text: string; url?: string; callback_data?: string };
type TelegramUser = { id: number; username?: string; first_name?: string; last_name?: string };
type TelegramMessage = { message_id?: number; text?: string; chat?: { id: number; type?: string }; from?: TelegramUser; reply_to_message?: { message_id?: number } };
type TelegramUpdate = {
  callback_query?: { id: string; data?: string; from?: TelegramUser; message?: { chat?: { id: number } } };
  message?: TelegramMessage;
};

@Injectable()
export class OwnlineTelegramBot {
  private readonly logger = new Logger('OwnlineTelegramBot');
  private readonly refs = new Map<string, string>();
  private readonly adminReplyToUser = new Map<string, number>();

  constructor(
    private readonly environment: Environment,
    private readonly scopes: OwnlineScopes,
    private readonly catalog: OwnlineCatalog,
  ) {}

  verifySecret(header: string | undefined) {
    const expected = this.environment.values.OWNLINE_TG_WEBHOOK_SECRET;
    if (!expected || !header) return false;
    const a = Buffer.from(expected);
    const b = Buffer.from(header);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  handleUpdate(raw: unknown) {
    const update = raw as TelegramUpdate;
    void this.process(update).catch(error => this.logger.warn(`Telegram update failed: ${error instanceof Error ? error.name : 'unknown'}`));
  }

  private baseUrl() {
    const values = this.environment.values;
    return (values.OWNLINE_PUBLIC_BASE_URL ?? values.WEB_ORIGIN).replace(/\/+$/, '');
  }

  private telegramUsername(url: string | undefined) {
    if (!url) return '';
    const trimmed = url.trim().split('?')[0]!.replace(/\/+$/, '');
    const name = trimmed.slice(trimmed.lastIndexOf('/') + 1);
    return name ? `@${name}` : '';
  }

  private buyUrl(ref?: string) {
    const base = `${this.baseUrl()}/buy/?utm_source=tg_bot&utm_medium=bot&utm_campaign=menu`;
    return ref ? `${base}&invite=${encodeURIComponent(ref)}` : base;
  }

  private urlButton(text: string, url: string): InlineButton {
    return { text, url };
  }

  private callbackButton(text: string, data: string): InlineButton {
    return { text, callback_data: data };
  }

  private telegram(method: string, body: Record<string, unknown>): Promise<unknown> {
    const token = this.environment.values.OWNLINE_TG_BOT_TOKEN;
    if (!token) return Promise.reject(new Error('Telegram bot token is not configured'));
    const payload = JSON.stringify(body);
    return new Promise((resolve, reject) => {
      const req = httpsRequest(`https://api.telegram.org/bot${token}/${method}`, {
        method: 'POST',
        family: 4,
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
        timeout: 15000,
      }, response => {
        let data = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { data += chunk; });
        response.on('end', () => {
          try {
            const parsed = JSON.parse(data) as { ok?: boolean; description?: string; result?: unknown };
            if (parsed.ok) resolve(parsed.result);
            else reject(new Error(parsed.description ?? `Telegram ${method} failed`));
          } catch {
            reject(new Error('Invalid Telegram response'));
          }
        });
      });
      req.on('timeout', () => req.destroy(new Error('Telegram request timeout')));
      req.on('error', reject);
      req.end(payload);
    });
  }

  private async send(chatId: number | string, text: string, keyboard?: InlineButton[][]) {
    const body: Record<string, unknown> = {
      chat_id: chatId,
      text,
      link_preview_options: { is_disabled: true },
    };
    if (keyboard?.length) body.reply_markup = { inline_keyboard: keyboard };
    return this.telegram('sendMessage', body) as Promise<{ message_id?: number } | undefined>;
  }

  private async sendId(chatId: number | string, text: string) {
    const result = await this.send(chatId, text);
    return result?.message_id ?? 0;
  }

  private menu(chatId: string): InlineButton[][] {
    const ref = this.refs.get(chatId);
    const values = this.environment.values;
    const rows: InlineButton[][] = [
      [this.callbackButton('🔍 查看实时在售号段', 'plans'), this.urlButton('🛒 立即自助选号', this.buyUrl(ref))],
      [this.urlButton('📱 下载 Android App', `${this.baseUrl()}/get?utm_source=tg_bot&utm_medium=bot&utm_campaign=app`), this.callbackButton('🤝 申请独立分销子站', 'partner')],
    ];
    const last: InlineButton[] = [];
    if (values.OWNLINE_TG_CHANNEL_URL) last.push(this.urlButton('📢 加入官方上新频道', values.OWNLINE_TG_CHANNEL_URL));
    last.push(this.callbackButton('👤 联系客服 / 防双向留言', 'support'));
    rows.push(last);
    return rows;
  }

  private welcomeText() {
    const values = this.environment.values;
    const support = this.telegramUsername(values.OWNLINE_TG_SUPPORT_URL);
    return [
      '👋 欢迎使用 OwnLine 官方自助 Bot / Welcome!',
      '',
      '☁️ 云端独立专属海外号码 · 免插卡 · 免 eSIM · 免备用机',
      '一客一号，Web + Android App 实时推送 + 邮件转发，72h 临期续费提醒。',
      '',
      `🌐 官网：${this.baseUrl()}`,
      values.OWNLINE_TG_CHANNEL_URL ? `📢 官方频道：${values.OWNLINE_TG_CHANNEL_URL}` : '',
      support ? `👤 官方客服：${support}` : '',
      '',
      '请选择下方按钮：',
    ].filter(Boolean).join('\n');
  }

  private async plansText() {
    const shopId = await this.scopes.sellingShopId({ kind: 'OFFICIAL', host: 'official' });
    const summary = await this.catalog.summary(shopId);
    const available = summary.countries[0]?.available ?? 0;
    const min = summary.minPoints;
    const lines = ['🔍 OwnLine 实时在售号段', ''];
    lines.push(`• 当前可用号码：${available} 个`);
    if (available > 0 && min !== null && min !== undefined) lines.push(`• 首期低至：$${(min / 100).toFixed(2)} 起（可按预算选时长）`);
    else if (available === 0) lines.push('• 当前号段暂时售罄，补货会在官方频道通知。');
    lines.push('', '✅ 一客一号独立专属号码，非共享池；Web + Android App + 邮件实时收件。');
    lines.push(`👉 立即选号：${this.buyUrl()}`);
    return lines.join('\n');
  }

  private appText() {
    return [
      '📱 OwnLine Android 官方客户端',
      '',
      '• 支持邮箱验证码一键免密登录 + 30 天长效登录态',
      '• 内置通知权限与防省电引导，后台推送实时送达',
      '• 到期前 72 小时首页自动展示续费卡片，一键续订不掉号',
      '',
      `⬇️ 官方下载：${this.baseUrl()}/get?utm_source=tg_bot&utm_medium=bot&utm_campaign=app`,
    ].join('\n');
  }

  private partnerText() {
    const supportUrl = this.environment.values.OWNLINE_TG_SUPPORT_URL ?? '';
    return [
      '🤝 申请独立分销子站（yourname.getownline.com）',
      '',
      '✅ 零研发成本，拥有专属子域名独立店铺与后台定价权',
      '✅ 号池托管、实时收件箱、续费提醒与推送由 OwnLine 稳定运维',
      '✅ 专注获客与服务社群客户，赚取持续月度续费差价',
      '',
      supportUrl ? `📩 申请开通请联系：${supportUrl}（备注：分销合作 + 预计月量）` : '📩 请通过官网客服入口联系我们申请开通。',
    ].join('\n');
  }

  private supportText() {
    const values = this.environment.values;
    const support = this.telegramUsername(values.OWNLINE_TG_SUPPORT_URL);
    return [
      '👤 联系人工客服',
      '',
      values.OWNLINE_TG_SUPPORT_URL ? `官方客服：${values.OWNLINE_TG_SUPPORT_URL}` : '',
      support ? `客服账号：${support}` : '',
      '如果因双向限制无法主动私聊，请直接在这里发送您的需求 / 订单号，Bot 会自动转发给人工客服并在这里回复您。',
      '⚠️ 所有 USDT 付款仅认官网订单页自动生成的收款信息，客服不会私聊索要个人收款地址。',
    ].filter(Boolean).join('\n');
  }

  private async handleCallback(callback: NonNullable<TelegramUpdate['callback_query']>) {
    try {
      await this.telegram('answerCallbackQuery', { callback_query_id: callback.id });
    } catch { /* non-critical */ }
    const chatId = String(callback.message?.chat?.id ?? callback.from?.id ?? '');
    const userId = String(callback.from?.id ?? chatId);
    const data = callback.data ?? '';
    if (data === 'plans') {
      const text = await this.plansText();
      await this.send(chatId, text, [[this.urlButton('🛒 立即选号', this.buyUrl(this.refs.get(userId)))]]);
    } else if (data === 'app') {
      await this.send(chatId, this.appText(), [[this.urlButton('⬇️ 下载 Android App', `${this.baseUrl()}/get?utm_source=tg_bot&utm_medium=bot&utm_campaign=app`)]]);
    } else if (data === 'partner') {
      const supportUrl = this.environment.values.OWNLINE_TG_SUPPORT_URL;
      await this.send(chatId, this.partnerText(), supportUrl ? [[this.urlButton('💬 联系客服申请分销', supportUrl)]] : undefined);
    } else if (data === 'support') {
      await this.send(chatId, this.supportText());
    } else {
      await this.send(chatId, this.welcomeText(), this.menu(userId));
    }
  }

  private async handleMessage(message: TelegramMessage) {
    const chatId = message.chat?.id ?? 0;
    const chatType = message.chat?.type ?? '';
    const text = (message.text ?? '').trim();
    if (!chatId || !text) return;
    const from = message.from ?? { id: chatId };
    const userId = String(from.id);
    const adminChat = this.environment.values.OWNLINE_TG_ADMIN_CHAT_ID ?? '';

    // Admin chat: only reply-to-forwarded-message and /reply are treated as customer replies.
    if (adminChat && String(chatId) === adminChat) {
      const replyTo = message.reply_to_message?.message_id ?? 0;
      if (replyTo > 0 || text.startsWith('/reply')) {
        await this.handleAdminMessage(chatId, text, replyTo);
        return;
      }
    }

    if (chatType !== 'private') return;

    const start = /^\/start(?:@\w+)?(?:\s+(?:invite|ref)_([A-Za-z0-9_-]{2,32}))?/i.exec(text);
    if (start) {
      if (start[1]) this.refs.set(userId, start[1]);
      await this.send(chatId, this.welcomeText(), this.menu(userId));
      return;
    }
    if (text.startsWith('/plans')) {
      const plans = await this.plansText();
      await this.send(chatId, plans, [[this.urlButton('🛒 立即选号', this.buyUrl(this.refs.get(userId)))]]);
      return;
    }
    if (text.startsWith('/app')) {
      await this.send(chatId, this.appText());
      return;
    }
    if (text.startsWith('/partner')) {
      await this.send(chatId, this.partnerText());
      return;
    }
    if (text.startsWith('/support')) {
      await this.send(chatId, this.supportText());
      return;
    }
    if (text.startsWith('/')) {
      await this.send(chatId, this.welcomeText(), this.menu(userId));
      return;
    }

    // Free-form message: forward to the human admin so double-sided restricted users can still reach support.
    if (!adminChat) {
      const supportUrl = this.environment.values.OWNLINE_TG_SUPPORT_URL;
      await this.send(chatId, supportUrl ? `已收到您的消息。请通过 ${supportUrl} 联系人工客服。` : '已收到您的消息，请稍后联系人工客服。');
      return;
    }
    const username = from.username ? ` (@${from.username})` : '';
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Customer';
    const forwarded = `📩 客户留言 / Customer message\nFrom: ${name}${username} | user_id=${from.id} | chat_id=${chatId}\n\n${text}\n\n—— 直接回复本条消息即可原路回复客户；或 /reply ${chatId} 内容`;
    try {
      const adminMessageId = await this.sendId(adminChat, forwarded);
      if (adminMessageId > 0) this.adminReplyToUser.set(String(adminMessageId), chatId);
      const support = this.telegramUsername(this.environment.values.OWNLINE_TG_SUPPORT_URL);
      await this.send(chatId, `✅ 已转发给人工客服${support ? ` ${support}` : ''}，客服会尽快在这里回复你。\n如您受双向限制无法主动私聊，Bot 会直接在这里把回复发给您，无需加好友。`);
    } catch (error) {
      this.logger.warn(`Telegram forward failed: ${error instanceof Error ? error.name : 'unknown'}`);
      const supportUrl = this.environment.values.OWNLINE_TG_SUPPORT_URL;
      await this.send(chatId, supportUrl ? `消息转发失败，请稍后重试或联系 ${supportUrl}。` : '消息转发失败，请稍后重试。');
    }
  }

  private async handleAdminMessage(adminChatId: number, text: string, replyTo: number) {
    let target = replyTo > 0 ? this.adminReplyToUser.get(String(replyTo)) : undefined;
    let content = text;
    const reply = /^\/reply\s+(-?\d+)\s+([\s\S]+)$/.exec(text);
    if (!target && reply) {
      target = Number(reply[1]);
      content = reply[2]!.trim();
    }
    if (!target || !content) {
      if (text.startsWith('/')) await this.send(adminChatId, '回复客户：请对转发的留言使用 Telegram「回复」，或发送 /reply <chat_id> <内容>');
      return;
    }
    try {
      await this.send(target, content);
      if (replyTo > 0) this.adminReplyToUser.delete(String(replyTo));
    } catch (error) {
      this.logger.warn(`Telegram admin relay failed: ${error instanceof Error ? error.name : 'unknown'}`);
      await this.send(adminChatId, '回复客户失败，请稍后重试。');
    }
  }

  private async process(update: TelegramUpdate) {
    if (update.callback_query) {
      await this.handleCallback(update.callback_query);
      return;
    }
    if (update.message) {
      await this.handleMessage(update.message);
    }
  }
}
