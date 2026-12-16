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
    {open && <div className="ol-tg-pop" role="dialog" aria-label={L('Telegram 商务入口', 'Telegram business contact')}>
      <b>{L('NoonPing on Telegram', 'NoonPing on Telegram')}</b>
      {links.channelUrl && <a href={links.channelUrl} target="_blank" rel="noreferrer" onClick={closeAndTrack}><span>📢</span><span>{L('官方产品频道', 'Official channel')}</span></a>}
      {links.supportUrl && <a href={links.supportUrl} target="_blank" rel="noreferrer" onClick={closeAndTrack}><span>👤</span><span>{L('商务 1v1 咨询', 'Talk to sales')}</span></a>}
      {links.botUrl && <a href={links.botUrl} target="_blank" rel="noreferrer" onClick={closeAndTrack}><span>🤖</span><span>{L('官方助手 Bot', 'Official bot')}</span></a>}
    </div>}
    <button type="button" className="ol-tg-btn" aria-label="Telegram" onClick={() => { setOpen(value => !value); if (!open) track('cta_click', { button: 'telegram', position: 'floating' }); }}>
      <Send size={15} aria-hidden="true" /><span>Telegram</span>
    </button>
  </div>;
}
