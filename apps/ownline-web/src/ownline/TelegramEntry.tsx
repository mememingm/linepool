import { useState } from 'react';
import { Send } from 'lucide-react';
import { useSite } from './site';
import { track } from './analytics';
import { L } from './i18n';

/** Official Telegram entry links come from GET /api/ownline/site; empty when not configured. */
export function useTelegramLinks() {
  const site = useSite();
  if (site.kind !== 'OFFICIAL') return { channelUrl: '', supportUrl: '', botUrl: '' };
  return {
    channelUrl: site.telegramChannelUrl ?? '',
    supportUrl: site.telegramSupportUrl ?? '',
    botUrl: site.telegramBotUrl ?? '',
  };
}

export function TelegramFab() {
  const links = useTelegramLinks();
  const [open, setOpen] = useState(false);
  if (!links.channelUrl && !links.supportUrl && !links.botUrl) return null;
  const closeAndTrack = () => { track('cta_click', { button: 'telegram', position: 'floating' }); setOpen(false); };
  return <div className={`ol-tg-fab${open ? ' ol-tg-fab-open' : ''}`}>
    {open && <div className="ol-tg-pop" role="dialog" aria-label={L('Telegram 官方入口', 'Official Telegram')}>
      <b>{L('OwnLine Telegram 官方入口', 'OwnLine on Telegram')}</b>
      {links.channelUrl && <a href={links.channelUrl} target="_blank" rel="noreferrer" onClick={closeAndTrack}><span>📢</span><span>{L('官方上新频道', 'Official channel')}</span></a>}
      {links.supportUrl && <a href={links.supportUrl} target="_blank" rel="noreferrer" onClick={closeAndTrack}><span>👤</span><span>{L('Telegram 在线客服', 'Telegram support')}</span></a>}
      {links.botUrl && <a href={links.botUrl} target="_blank" rel="noreferrer" onClick={closeAndTrack}><span>🤖</span><span>{L('官方自助 Bot', 'Self-serve bot')}</span></a>}
    </div>}
    <button type="button" className="ol-tg-btn" aria-label="Telegram" onClick={() => { setOpen(value => !value); if (!open) track('cta_click', { button: 'telegram', position: 'floating' }); }}>
      <Send size={15} aria-hidden="true" /><span>Telegram</span>
    </button>
  </div>;
}

export function TelegramFooterLinks() {
  const links = useTelegramLinks();
  if (!links.channelUrl && !links.supportUrl && !links.botUrl) return null;
  const click = () => track('cta_click', { button: 'telegram', position: 'footer' });
  return <>
    {links.channelUrl && <a href={links.channelUrl} target="_blank" rel="noreferrer" onClick={click}>{L('Telegram 官方频道', 'Telegram channel')}</a>}
    {links.supportUrl && <a href={links.supportUrl} target="_blank" rel="noreferrer" onClick={click}>{L('Telegram 在线客服', 'Telegram support')}</a>}
    {links.botUrl && <a href={links.botUrl} target="_blank" rel="noreferrer" onClick={click}>{L('官方自助 Bot', 'Official bot')}</a>}
  </>;
}
