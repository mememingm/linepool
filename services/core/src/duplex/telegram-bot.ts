import { Injectable, Logger } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { Environment } from '../environment.js';

type InlineButton = { text: string; url?: string; callback_data?: string };
type TelegramUser = { id: number; username?: string; first_name?: string; last_name?: string };
type TelegramMessage = { message_id?: number; text?: string; chat?: { id: number; type?: string }; from?: TelegramUser; reply_to_message?: { message_id?: number; text?: string } };
type TelegramUpdate = {
  callback_query?: { id: string; data?: string; from?: TelegramUser; message?: { chat?: { id: number } } };
  message?: TelegramMessage;
};

/** Official @noonping_bot: 5-tier menu, feature highlights, B2B lead capture and double-sided restricted customer relay. */
@Injectable()
export class DuplexTelegramBot {
  private readonly logger = new Logger('DuplexTelegramBot');
  private readonly refs = new Map<string, string>();
  private readonly adminReplyToUser = new Map<string, number>();

  constructor(private readonly environment: Environment) {}

  verifySecret(header: string | undefined) {
    const expected = this.environment.values.DUPLEX_TG_WEBHOOK_SECRET;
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
    return (values.WEB_ORIGIN || 'https://noonping.com').replace(/\/+$/, '');
  }

  private telegramUsername(url: string | undefined) {
    if (!url) return '';
    const trimmed = url.trim().split('?')[0]!.replace(/\/+$/, '');
    const name = trimmed.slice(trimmed.lastIndexOf('/') + 1);
    return name ? `@${name}` : '';
  }

  private siteUrl(campaign: string, ref?: string) {
    const base = `${this.baseUrl()}/?utm_source=tg_bot&utm_medium=bot&utm_campaign=${campaign}`;
    return ref ? `${base}&invite=${encodeURIComponent(ref)}` : base;
  }

  private urlButton(text: string, url: string): InlineButton { return { text, url }; }
  private callbackButton(text: string, data: string): InlineButton { return { text, callback_data: data }; }

  private telegram(method: string, body: Record<string, unknown>): Promise<unknown> {
    const token = this.environment.values.DUPLEX_TG_BOT_TOKEN;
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
    const body: Record<string, unknown> = { chat_id: chatId, text, link_preview_options: { is_disabled: true } };
    if (keyboard?.length) body.reply_markup = { inline_keyboard: keyboard };
    return this.telegram('sendMessage', body) as Promise<{ message_id?: number } | undefined>;
  }

  private async sendId(chatId: number | string, text: string) {
    const result = await this.send(chatId, text);
    return result?.message_id ?? 0;
  }

  private menu(chatId: string): InlineButton[][] {
    const values = this.environment.values;
    const ref = this.refs.get(chatId);
    const rows: InlineButton[][] = [
      [this.callbackButton('🎚 5 档能力与定价对比', 'tiers'), this.callbackButton('🤖 AI 副驾 & SIP 语音亮点', 'features')],
      [this.callbackButton('🏢 申请 B2B 团队版演示', 'team'), this.urlButton('📱 获取 Android 客户端', `${this.baseUrl()}/get?utm_source=tg_bot&utm_medium=bot&utm_campaign=app${ref ? `&invite=${encodeURIComponent(ref)}` : ''}`)],
    ];
    const last: InlineButton[] = [];
    if (values.DUPLEX_TG_CHANNEL_URL) last.push(this.urlButton('📢 官方产品更新频道', values.DUPLEX_TG_CHANNEL_URL));
    last.push(this.callbackButton('👤 联系商务 / 防双向留言', 'support'));
    rows.push(last);
    return rows;
  }

  private welcomeText() {
    const values = this.environment.values;
    const support = this.telegramUsername(values.DUPLEX_TG_SUPPORT_URL);
    return [
      '👋 欢迎使用 NoonPing 官方助手 Bot / Welcome!',
      '',
      '🚀 美区双向短信 · 彩信 MMS · SIP 语音通话 · AI 副驾与 B2B 团队工作台',
      '',
      `🌐 官网：${this.baseUrl()}`,
      values.DUPLEX_TG_CHANNEL_URL ? `📢 官方频道：${values.DUPLEX_TG_CHANNEL_URL}` : '',
      support ? `👤 商务与客服：${support}` : '',
      '',
      '请选择下方按钮：',
    ].filter(Boolean).join('\n');
  }

  private tiersText() {
    return [
      '🎚 NoonPing 5 档能力与定价（30 天参考价 · USD）',
      '',
      '1️⃣ RECEIVE — 云端独立收件箱 $6.00',
      '2️⃣ SEND — 双向商务短信 $8.00',
      '3️⃣ MMS — 彩信图文 $11.00',
      '4️⃣ MMS_VOICE — 彩信 + 语音基础 $14.00',
      '5️⃣ VOICE — 完整 SIP 云语音通话 $18.00',
      '',
      '可选 30 / 90 / 180 / 365 天，长期更省；按业务阶段随时平滑升降档，无需换号。',
      `👉 查看实时定价：${this.siteUrl('tiers')}`,
    ].join('\n');
  }

  private featuresText() {
    return [
      '🤖 NoonPing 核心能力亮点',
      '',
      '• 真双向通信：不仅能收，还能主动发美国短信、发图文彩信 MMS、拨打/接听美国语音电话（SIP TLS）',
      '• AI 副驾：高意向线索独立标签页、AI 智能起草与群回复、云端锁屏队列',
      '• B2B 团队工作区：公司统一管理号码资产，多坐席分配，员工变动客户记录不流失',
      '• Web 工作台 + Android 客户端实时同步，弹性升降档保留历史记录',
      '',
      `👉 了解全部能力：${this.siteUrl('features')}`,
    ].join('\n');
  }

  private teamText() {
    return [
      '🏢 申请 B2B 团队版演示 / 大客户报价',
      '',
      '请直接在本聊天发送：团队人数 + 预计号码数 + 业务场景（是否需要 MMS / SIP 语音），Bot 会立即转发给商务同事跟进。',
      `也可以直接查看官网：${this.siteUrl('team')}`,
    ].join('\n');
  }

  private supportText() {
    const values = this.environment.values;
    const support = this.telegramUsername(values.DUPLEX_TG_SUPPORT_URL);
    return [
      '👤 联系商务与客服',
      '',
      values.DUPLEX_TG_SUPPORT_URL ? `官方商务/客服：${values.DUPLEX_TG_SUPPORT_URL}` : '',
      support ? `客服账号：${support}` : '',
      '如果因双向限制无法主动私聊，请直接在这里发送您的需求 / 团队人数 / 业务场景，Bot 会自动转发给商务同事并在这里回复您。',
      '⚠️ 所有订阅与升档均通过官网自助完成，官方客服不会私聊索要个人收款地址。',
    ].filter(Boolean).join('\n');
  }

  private async handleCallback(callback: NonNullable<TelegramUpdate['callback_query']>) {
    try { await this.telegram('answerCallbackQuery', { callback_query_id: callback.id }); } catch { /* non-critical */ }
    const chatId = String(callback.message?.chat?.id ?? callback.from?.id ?? '');
    const userId = String(callback.from?.id ?? chatId);
    const data = callback.data ?? '';
    if (data === 'tiers') {
      await this.send(chatId, this.tiersText(), [[this.urlButton('🎚 查看实时定价', this.siteUrl('tiers', this.refs.get(userId)))]]);
    } else if (data === 'features') {
      await this.send(chatId, this.featuresText(), [[this.urlButton('🌐 立即体验 NoonPing', this.siteUrl('features', this.refs.get(userId)))]]);
    } else if (data === 'team') {
      await this.send(chatId, this.teamText());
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
    const adminChat = this.environment.values.DUPLEX_TG_ADMIN_CHAT_ID ?? '';

    if (adminChat && String(chatId) === adminChat) {
      await this.handleAdminMessage(chatId, text, message.reply_to_message?.message_id ?? 0, message.reply_to_message?.text ?? '');
      return;
    }
    if (chatType !== 'private') return;

    const start = /^\/start(?:@\w+)?(?:\s+(?:invite|ref)_([A-Za-z0-9_-]{2,32}))?/i.exec(text);
    if (start) {
      if (start[1]) this.refs.set(userId, start[1]);
      await this.send(chatId, this.welcomeText(), this.menu(userId));
      return;
    }
    if (text.startsWith('/tiers') || text.startsWith('/plans')) {
      await this.send(chatId, this.tiersText(), [[this.urlButton('🎚 查看实时定价', this.siteUrl('tiers', this.refs.get(userId)))]]);
      return;
    }
    if (text.startsWith('/features')) {
      await this.send(chatId, this.featuresText());
      return;
    }
    if (text.startsWith('/team')) {
      await this.send(chatId, this.teamText());
      return;
    }
    if (text.startsWith('/app')) {
      await this.send(chatId, `📱 NoonPing Android 客户端（v0.7.30）\n\n• 120Hz 丝滑切换，高意向线索标签页、AI 群回复与云端锁屏队列\n• 与 Web 工作台实时同步，外出也能接听美区客户来电\n\n👉 获取客户端：${this.baseUrl()}/get?utm_source=tg_bot&utm_medium=bot&utm_campaign=app`);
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

    if (!adminChat) {
      const supportUrl = this.environment.values.DUPLEX_TG_SUPPORT_URL;
      await this.send(chatId, supportUrl ? `已收到您的消息。请通过 ${supportUrl} 联系商务客服。` : '已收到您的消息，请稍后联系商务客服。');
      return;
    }
    const username = from.username ? ` (@${from.username})` : '';
    const name = [from.first_name, from.last_name].filter(Boolean).join(' ') || 'Customer';
    const forwarded = `📩 商务线索 / 客户留言\nFrom: ${name}${username} | user_id=${from.id} | chat_id=${chatId}\n\n${text}\n\n—— 直接回复本条消息即可原路回复客户；或 /reply ${chatId} 内容`;
    try {
      const adminMessageId = await this.sendId(adminChat, forwarded);
      if (adminMessageId > 0) this.adminReplyToUser.set(String(adminMessageId), chatId);
      const support = this.telegramUsername(this.environment.values.DUPLEX_TG_SUPPORT_URL);
      await this.send(chatId, `✅ 已转发给商务客服${support ? ` ${support}` : ''}，会尽快在这里回复你。`);
    } catch (error) {
      this.logger.warn(`Telegram forward failed: ${error instanceof Error ? error.name : 'unknown'}`);
      const supportUrl = this.environment.values.DUPLEX_TG_SUPPORT_URL;
      await this.send(chatId, supportUrl ? `消息转发失败，请稍后重试或联系 ${supportUrl}。` : '消息转发失败，请稍后重试。');
    }
  }

  private async handleAdminMessage(adminChatId: number, text: string, replyTo: number, replyText = '') {
    let target = replyTo > 0 ? this.adminReplyToUser.get(String(replyTo)) : undefined;
    let content = text;
    const reply = /^\/reply\s+(-?\d+)\s+([\s\S]+)$/.exec(text);
    if (!target && reply) {
      target = Number(reply[1]);
      content = reply[2]!.trim();
    }
    if (!target && replyTo > 0) {
      const fromForwarded = /chat_id=(-?\d+)/.exec(replyText);
      if (fromForwarded) target = Number(fromForwarded[1]);
    }
    if (!target || !content) {
      await this.send(adminChatId, '回复客户：请对转发的留言使用 Telegram「回复」（长按/右滑那条客户留言），或发送 /reply <chat_id> <内容>。');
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
    if (update.message) await this.handleMessage(update.message);
  }
}
