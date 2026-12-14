import type { ReactNode } from 'react';
import type { Glyph } from '../lib/sms';
import { L } from '../lib/i18n';
import { StatusGlyph } from './StatusGlyph';
import { copyText } from './CodeCard';
import { useToast } from './feedback';
import { pulse } from './flow';

type Props = {
  direction: 'in' | 'out';
  body: string;
  /** Verification code found in a received message; highlighted in place. */
  code?: string | null;
  time: string;
  glyph?: Glyph;
  onRetry?: () => void;
  fresh?: boolean;
};

/** The code inside the text is itself a copy button, so nobody has to select digits by hand. */
function CodeChip({ code }: { code: string }) {
  const toast = useToast();
  return (
    <button type="button" className="dx-bubble__code" title={L('点击复制', 'Click to copy')}
      onClick={async event => { const target = event.currentTarget; const ok = await copyText(code); if (ok) pulse(target, 1); toast(ok ? L(`已复制 ${code}`, `Copied ${code}`) : L('复制失败，请手动选择', 'Copy failed, select it manually'), 'signal'); }}>
      {code}
    </button>
  );
}

function withCode(body: string, code: string | null | undefined): ReactNode {
  if (!code) return body;
  const at = body.indexOf(code);
  if (at < 0) return <>{body} <CodeChip code={code} /></>;
  return <>{body.slice(0, at)}<CodeChip code={code} />{body.slice(at + code.length)}</>;
}

export function Bubble({ direction, body, code, time, glyph, onRetry, fresh }: Props) {
  const tone = direction === 'in' ? 'in' : glyph === 'queued' ? 'queued' : glyph === 'failed' ? 'failed' : 'out';
  return (
    <div className={`dx-bubble-row dx-bubble-row--${direction}${fresh ? ' dx-bubble-row--fresh' : ''}`}>
      <div className={`dx-bubble dx-bubble--${tone}`}>{direction === 'in' ? withCode(body, code) : body}</div>
      <span className="dx-bubble-row__foot">
        {direction === 'in'
          ? <span>{L('收到', 'Received')} {time}</span>
          : glyph ? <StatusGlyph glyph={glyph} text={undefined} /> : null}
        {direction === 'out' ? <span>{time}</span> : null}
        {glyph === 'failed' && onRetry
          ? <button type="button" className="dx-btn dx-btn--outline dx-bubble-row__retry" onClick={onRetry}>{L('重发', 'Retry')}</button>
          : null}
      </span>
    </div>
  );
}

export function DayDivider({ children }: { children: ReactNode }) {
  return <div className="dx-label dx-day">{children}</div>;
}
