import { useId, useState, type FormEvent, type KeyboardEvent } from 'react';
import { segmentInfo } from '../lib/sms';
import { L } from '../lib/i18n';

type Props = {
  from: string;
  /** Until sending is wired (stage D3) the composer is shown but cannot send. */
  enabled: boolean;
  disabledReason?: string;
  onSend?: (text: string) => Promise<void> | void;
};

export function Composer({ from, enabled, disabledReason, onSend }: Props) {
  const id = useId();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const info = segmentInfo(text);
  const canSend = enabled && !busy && text.trim().length > 0 && text.length <= 4000;

  async function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!canSend || !onSend) return;
    setBusy(true);
    try { await onSend(text.trim()); setText(''); } finally { setBusy(false); }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  }

  const hintId = `${id}-hint`;
  return (
    <form className="dx-composer" onSubmit={submit}>
      <label htmlFor={id} className="dx-visually-hidden">{L('写短信', 'Write a message')}</label>
      <div className="dx-composer__row">
        <textarea
          id={id}
          className="dx-composer__input"
          rows={2}
          value={text}
          maxLength={4000}
          onChange={event => setText(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={L(`写短信，从 ${from} 发出`, `Write a message from ${from}`)}
          aria-describedby={hintId}
        />
        <button type="button" className="dx-composer__icon" aria-label={L('添加图片（彩信即将开放）', 'Add a picture (MMS coming soon)')} aria-disabled="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
            <rect x="3" y="5" width="18" height="14" /><circle cx="9" cy="10" r="1.8" /><path d="M21 16l-5-5-8 8" />
          </svg>
        </button>
        <button type="submit" className="dx-composer__send" disabled={!canSend}>
          {busy ? L('发送中', 'Sending') : L('发送 →', 'Send →')}
        </button>
      </div>
      <div className="dx-composer__foot" id={hintId}>
        <span>
          {text.length === 0
            ? L('Enter 发送 · Shift + Enter 换行', 'Enter to send · Shift + Enter for a new line')
            : L(`${info.units} 字 · 按 ${info.segments} 条计`, `${info.units} chars · ${info.segments} message${info.segments === 1 ? '' : 's'}`)}
        </span>
        <span>{enabled ? L('彩信即将开放', 'MMS coming soon') : (disabledReason ?? L('发送功能即将开放', 'Sending is coming soon'))}</span>
      </div>
    </form>
  );
}
