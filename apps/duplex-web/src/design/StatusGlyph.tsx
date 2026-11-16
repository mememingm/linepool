import type { Glyph } from '../lib/sms';
import { L } from '../lib/i18n';

export function glyphLabel(glyph: Glyph): string {
  switch (glyph) {
    case 'queued': return L('排队中', 'Queued');
    case 'sending': return L('发送中', 'Sending');
    case 'delivered': return L('已送达', 'Delivered');
    case 'failed': return L('未送达', 'Not delivered');
    case 'uncertain': return L('结果未知', 'Result unknown');
  }
}

export function GlyphMark({ glyph, size = 12 }: { glyph: Glyph; size?: number }) {
  const signal = 'var(--dx-signal)';
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true">
      {glyph === 'queued' ? <circle cx="6" cy="6" r="4.5" fill="none" stroke={signal} strokeWidth="1.5" /> : null}
      {glyph === 'sending' ? <><path d="M6 1.5 A4.5 4.5 0 0 1 6 10.5 Z" fill={signal} /><circle cx="6" cy="6" r="4.5" fill="none" stroke={signal} strokeWidth="1.5" /></> : null}
      {glyph === 'delivered' ? <circle cx="6" cy="6" r="5" fill={signal} /> : null}
      {glyph === 'failed' ? <path d="M2 2 L10 10 M10 2 L2 10" stroke="var(--dx-ink)" strokeWidth="2" /> : null}
      {glyph === 'uncertain' ? <circle cx="6" cy="6" r="4.5" fill="none" stroke="var(--dx-muted)" strokeWidth="1.5" strokeDasharray="2 2" /> : null}
    </svg>
  );
}

/** Geometric delivery state, always paired with words (§3.4). */
export function StatusGlyph({ glyph, text }: { glyph: Glyph; text?: string }) {
  return (
    <span className="dx-status">
      <GlyphMark glyph={glyph} />
      {text ?? glyphLabel(glyph)}
    </span>
  );
}
