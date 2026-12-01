import { ownlineSenderLabel } from '@linepool/contracts/ownline';
import { L } from './i18n';

const RETENTION_DAYS = 30;

/**
 * Sender as shown in the app. The shared helper returns "短号码 22395" for short codes; translate that part so the
 * English UI does not mix languages.
 */
export function senderLabel(sender: string, body: string) {
  const raw = ownlineSenderLabel(sender, body);
  const local = (text: string) => text.replace(/^短号码 /, L('短号码 ', 'Short code '));
  return { service: raw.service, label: local(raw.label), detail: local(raw.detail) };
}

/**
 * Text for a message with no body. Retention clears content after 30 days; a newer empty body really was empty
 * (the website shows "(empty message)" for the same case).
 */
export function emptyBodyText(receivedAt: string) {
  const purged = Date.now() - new Date(receivedAt).getTime() > RETENTION_DAYS * 86_400_000;
  return purged ? L('内容已超过 30 天保留期，已清除', 'Cleared after the 30-day retention period') : L('（空短信）', '(empty message)');
}
