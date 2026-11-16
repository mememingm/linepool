import { L, lang } from './i18n';

/** `+12135550147` → ['213', '555', '0147']; anything else is returned as one group. */
export function phoneGroups(number: string): string[] {
  const digits = number.replace(/\D/g, '');
  const national = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (national.length !== 10) return [number];
  return [national.slice(0, 3), national.slice(3, 6), national.slice(6)];
}

export function phoneText(number: string, separator = ' '): string {
  const groups = phoneGroups(number);
  return groups.length === 3 ? `+1 ${groups.join(separator)}` : number;
}

/** Last four digits, used as the large label of a conversation. Short codes keep their own digits. */
export function tailDigits(number: string): string {
  const digits = number.replace(/\D/g, '');
  return digits.length <= 6 ? digits : digits.slice(-4);
}

export function isShortCode(number: string): boolean {
  return /^\d{3,6}$/.test(number.replace(/\D/g, ''));
}

const locale = () => (lang === 'en' ? 'en-US' : 'zh-CN');

export function dateText(iso: string): string {
  return new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric' }).format(new Date(iso));
}

export function dateTimeText(iso: string): string {
  return new Intl.DateTimeFormat(locale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

export function timeText(iso: string): string {
  return new Intl.DateTimeFormat(locale(), { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso));
}

/** Short relative label for lists: time today, "昨天"/"Yesterday", otherwise the date. */
export function listTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (date.getTime() >= startOfToday) return timeText(iso);
  if (date.getTime() >= startOfToday - 86_400_000) return L('昨天', 'Yesterday');
  return dateText(iso);
}

export function dayHeading(iso: string, now = new Date()): string {
  const date = new Date(iso);
  const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (sameDay(date, now)) return L('今天', 'Today');
  if (sameDay(date, new Date(now.getTime() - 86_400_000))) return L('昨天', 'Yesterday');
  return new Intl.DateTimeFormat(locale(), { year: 'numeric', month: 'long', day: 'numeric' }).format(date);
}

export function daysLeft(iso: string, now = new Date()): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now.getTime()) / 86_400_000));
}

export function pointsText(points: number): string {
  return `${new Intl.NumberFormat(locale()).format(points)} ${L('积分', 'pts')}`;
}

export function countdown(msLeft: number): string {
  const total = Math.max(0, Math.floor(msLeft / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}
