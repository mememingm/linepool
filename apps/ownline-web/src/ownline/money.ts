/**
 * OwnLine wallet amounts are US cents (2026-11-18): every API field still named `points`, `balance` or `pointsBalance`
 * is a whole number of cents. Show them only through these helpers so the page never says "积分".
 */
export function usd(cents: number | null | undefined, options: { sign?: boolean } = {}): string {
  if (cents === null || cents === undefined || !Number.isFinite(cents)) return '—';
  const negative = cents < 0;
  const abs = Math.abs(Math.trunc(cents));
  const text = `$${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
  if (negative) return `-${text}`;
  return options.sign && cents > 0 ? `+${text}` : text;
}

/** Parses a dollar amount typed by a person ("6.99", "$7") into whole cents; null when it is not a valid amount. */
export function centsFromInput(value: string): number | null {
  const text = value.trim().replace(/^\$/, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) return null;
  const cents = Math.round(Number(text) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Cents → the plain "6.99" shown inside a dollar input. */
export function dollarsForInput(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '';
  return (cents / 100).toFixed(2);
}
