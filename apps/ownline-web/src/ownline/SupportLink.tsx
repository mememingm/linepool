import { L } from './i18n';
import { useSite } from './site';

/** Official support channels and published contact details. */
export const SUPPORT = {
  email: 'support@getownline.com',
  hoursZh: '周一至周日 09:00–21:00 (UTC+8)，工作日 24 小时内响应',
  hoursEn: 'Mon–Sun 09:00–21:00 (UTC+8), response within 24 hours on business days',
  telegramBot: 'https://t.me/ownlinekefubot',
  telegramGroup: 'https://t.me/+vdc-2ilhMyZkYzhl',
  wecomGroup: 'https://c.weixin.com/g/7LsTq94BawobO0Oh',
} as const;

export function SupportLink({ className }: { className?: string }) {
  if (useSite().kind !== 'OFFICIAL') return null;
  return <a className={className} href={`mailto:${SUPPORT.email}`}>
    {L(`联系客服 (${SUPPORT.email})`, `Support (${SUPPORT.email})`)}
  </a>;
}
