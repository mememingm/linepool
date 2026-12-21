import { useEffect, useRef, useState } from 'react';
import { Bot, Megaphone, MessageCircle, Send, X } from 'lucide-react';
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
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  if (!links.channelUrl && !links.supportUrl && !links.botUrl) return null;
  const closeAndTrack = () => {
    track('cta_click', { button: 'telegram', position: 'floating' });
    setOpen(false);
  };

  return (
    <div ref={rootRef} className={`ol-tg-fab${open ? ' ol-tg-fab-open' : ''}`}>
      {open && (
        <div className="ol-tg-pop" role="dialog" aria-label={L('Telegram 商务入口', 'Telegram business contact')}>
          <div className="ol-tg-pop-head">
            <b>{L('NoonPing on Telegram', 'NoonPing on Telegram')}</b>
            <button
              type="button"
              className="ol-tg-close"
              aria-label={L('关闭 Telegram 菜单', 'Close Telegram menu')}
              onClick={() => { setOpen(false); triggerRef.current?.focus(); }}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
          {links.channelUrl && (
            <a href={links.channelUrl} target="_blank" rel="noreferrer" onClick={closeAndTrack}>
              <Megaphone size={15} aria-hidden="true" />
              <span>{L('官方产品频道', 'Official channel')}</span>
            </a>
          )}
          {links.supportUrl && (
            <a href={links.supportUrl} target="_blank" rel="noreferrer" onClick={closeAndTrack}>
              <MessageCircle size={15} aria-hidden="true" />
              <span>{L('商务 1v1 咨询', 'Talk to sales')}</span>
            </a>
          )}
          {links.botUrl && (
            <a href={links.botUrl} target="_blank" rel="noreferrer" onClick={closeAndTrack}>
              <Bot size={15} aria-hidden="true" />
              <span>{L('官方助手 Bot', 'Official bot')}</span>
            </a>
          )}
        </div>
      )}
      <button
        ref={triggerRef}
        type="button"
        className="ol-tg-btn"
        aria-label={open ? L('收起 Telegram 入口', 'Close Telegram menu') : L('打开 Telegram 入口', 'Open Telegram menu')}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => {
          setOpen(value => !value);
          if (!open) track('cta_click', { button: 'telegram', position: 'floating' });
        }}
      >
        {open ? <X size={15} aria-hidden="true" /> : <Send size={15} aria-hidden="true" />}
        <span>Telegram</span>
      </button>
    </div>
  );
}
