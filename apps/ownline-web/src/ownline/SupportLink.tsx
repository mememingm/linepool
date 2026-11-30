import { L } from './i18n';
import { useSite } from './site';

export function SupportLink({ className }: { className?: string }) {
  if (useSite().kind !== 'OFFICIAL') return null;
  return <a className={className} href="https://t.me/ownlinekefubot" target="_blank" rel="noreferrer">
    {L('Telegram 客服', 'Telegram support')}
  </a>;
}
