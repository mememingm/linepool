import { L } from './i18n';
import { useSite } from './site';

/** Official support channels. The WeCom group link comes from the group's QR card; replace it when the group QR is regenerated. */
export const SUPPORT = {
  telegramBot: 'https://t.me/ownlinekefubot',
  telegramGroup: 'https://t.me/+vdc-2ilhMyZkYzhl',
  wecomGroup: 'https://c.weixin.com/g/7LsTq94BawobO0Oh',
} as const;

export function SupportLink({ className }: { className?: string }) {
  if (useSite().kind !== 'OFFICIAL') return null;
  return <a className={className} href={SUPPORT.telegramBot} target="_blank" rel="noreferrer">
    {L('Telegram 客服', 'Telegram support')}
  </a>;
}
