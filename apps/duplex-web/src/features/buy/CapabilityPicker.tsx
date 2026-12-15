import type { CapabilityCode, CapabilityOffer } from '@westripa/storefront-sdk';
import { usd } from '../../lib/format';
import { L } from '../../lib/i18n';

export const CAPABILITY_ORDER: readonly CapabilityCode[] = ['RECEIVE', 'SEND', 'MMS', 'MMS_VOICE', 'VOICE'];

export function tierRank(code: CapabilityCode | undefined): number {
  const idx = CAPABILITY_ORDER.indexOf(code ?? 'RECEIVE');
  return idx >= 0 ? idx : 0;
}

/** Matches backend `services/core/src/duplex/capabilities.ts#prorate` byte-for-byte. */
export function prorateSurcharge(per30d: number, days: number): number {
  return per30d <= 0 ? 0 : Math.ceil((per30d * days) / 30);
}

export function capabilityLabel(code: CapabilityCode): string {
  switch (code) {
    case 'RECEIVE': return L('仅收短信', 'Receive SMS');
    case 'SEND': return L('双向短信', 'Two-way SMS');
    case 'MMS': return L('短信 + 彩信', 'SMS + MMS');
    case 'MMS_VOICE': return L('彩信 + 语音消息', 'MMS + Audio');
    case 'VOICE': return L('全能（语音通话）', 'Voice + MMS + SMS');
  }
}

export function CapabilityPicker({
  offers,
  days,
  value,
  current,
  onChange,
}: {
  offers: CapabilityOffer[];
  days: number;
  value: CapabilityCode | null;
  current?: CapabilityCode;
  onChange: (code: CapabilityCode) => void;
}) {
  if (!offers.length) return null;
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <span className="dx-label">{L('功能档位', 'Capability tier')}</span>
      <div className="dx-presets" role="radiogroup" aria-label={L('功能档位', 'Capability tier')}>
        {offers.map(offer => {
          const surcharge = prorateSurcharge(offer.surchargePer30d, days);
          const selected = value === offer.code;
          const isCurrent = current === offer.code;
          return (
            <button
              key={offer.code}
              type="button"
              role="radio"
              aria-checked={selected}
              aria-pressed={selected}
              disabled={!offer.purchasable}
              className="dx-area"
              style={!offer.purchasable ? { opacity: 0.45, cursor: 'not-allowed' } : undefined}
              onClick={() => onChange(offer.code)}
            >
              <span className="dx-area__code" style={{ fontSize: 14 }}>
                {capabilityLabel(offer.code)}
                {isCurrent ? ` (${L('当前', 'Current')})` : ''}
              </span>
              <span className="dx-area__meta" style={{ fontSize: 12 }}>
                {!offer.purchasable
                  ? L('暂不可购', 'Unavailable')
                  : surcharge > 0
                    ? `+${usd(surcharge)}`
                    : L('含在基础价', 'Included')}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
