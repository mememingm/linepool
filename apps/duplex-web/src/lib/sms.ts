/**
 * SMS segment counting for the composer hint. GSM-7 text: 160 chars in one message, 153 per part when split.
 * Anything outside GSM-7 (Chinese, emoji, most accents) is UCS-2: 70 in one message, 67 per part.
 */
const GSM_BASIC = '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà';
const GSM_EXTENDED = '^{}\\[~]|€\f';

export type SegmentInfo = { encoding: 'GSM-7' | 'UCS-2'; units: number; segments: number; perSegment: number };

export function segmentInfo(text: string): SegmentInfo {
  let gsm = true;
  let units = 0;
  for (const char of text) {
    if (GSM_BASIC.includes(char)) units += 1;
    else if (GSM_EXTENDED.includes(char)) units += 2;
    else { gsm = false; break; }
  }
  if (!gsm) {
    const length = [...text].reduce((sum, char) => sum + (char.codePointAt(0)! > 0xffff ? 2 : 1), 0);
    const single = 70;
    const multi = 67;
    return { encoding: 'UCS-2', units: length, segments: length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi), perSegment: length <= single ? single : multi };
  }
  const single = 160;
  const multi = 153;
  return { encoding: 'GSM-7', units, segments: units === 0 ? 0 : units <= single ? 1 : Math.ceil(units / multi), perSegment: units <= single ? single : multi };
}

/** Delivery states from the upstream send API, collapsed to the five glyphs of the design (§3.4 StatusGlyph). */
export type SendState = 'QUEUED' | 'SENDING' | 'SENT' | 'DELIVERED' | 'UNDELIVERABLE' | 'FAILED' | 'UNCERTAIN';
export type Glyph = 'queued' | 'sending' | 'delivered' | 'failed' | 'uncertain';

export function glyphFor(state: SendState): Glyph {
  switch (state) {
    case 'QUEUED': return 'queued';
    case 'SENDING':
    case 'SENT': return 'sending';
    case 'DELIVERED': return 'delivered';
    case 'UNDELIVERABLE':
    case 'FAILED': return 'failed';
    case 'UNCERTAIN': return 'uncertain';
  }
}
