import { useEffect, useMemo, useRef } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { StorefrontLease as OwnlineLease, LeaseMessage as OwnlineMessage } from '@westripa/storefront-sdk';
import { api } from '../../lib/api';
import { L } from '../../lib/i18n';
import { daysLeft, dateText, phoneText, tailDigits } from '../../lib/format';
import { useSession } from '../../lib/session';

export type InboxMessage = OwnlineMessage & { leaseId: string; line: string };

export function useLeases() {
  const { session } = useSession();
  return useQuery({ queryKey: ['leases'], queryFn: ({ signal }) => api.leases(signal), enabled: session.status === 'user' && session.user.authKind === 'LOCAL', refetchInterval: 30_000 });
}

/** First page of every live line, merged newest first. Pages share the ['messages', leaseId] cache with the conversation view. */
export function useInbox(leases: OwnlineLease[] | undefined) {
  const live = (leases ?? []).filter(lease => lease.status !== 'RELEASED');
  const results = useQueries({
    queries: live.map(lease => ({
      queryKey: ['inbox-page', lease.id],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.messages(lease.id, null, signal),
      refetchInterval: 10_000,
    })),
  });
  const pending = results.some(result => result.isPending);
  const error = results.find(result => result.isError)?.error ?? null;
  const stamp = results.map(result => result.dataUpdatedAt).join(',');
  const messages = useMemo<InboxMessage[]>(() => {
    const merged: InboxMessage[] = [];
    results.forEach((result, index) => {
      const lease = live[index];
      if (!lease || !result.data) return;
      for (const item of result.data.items) merged.push({ ...item, leaseId: lease.id, line: lease.number });
    });
    return merged.sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp]);
  /** Cursor after each line's first page; null means that line has nothing older. */
  const cursors = useMemo(() => {
    const map: Record<string, string | null> = {};
    results.forEach((result, index) => { const lease = live[index]; if (lease && result.data) map[lease.id] = result.data.nextCursor; });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp]);
  return { messages, cursors, pending: live.length > 0 && pending, error };
}

export type Alert = { key: string; tone: 'bad' | 'warn' | 'info'; title: string; detail: string; to: string; action: string };

/** Reminders ordered by urgency: paused lines, used-up allowance, lines ending within 3 days, low allowance, unread texts. */
export function leaseAlerts(leases: OwnlineLease[]): Alert[] {
  const alerts: Alert[] = [];
  for (const lease of leases) {
    if (lease.status === 'RELEASED') continue;
    const tail = L(`尾号 ${tailDigits(lease.number)}`, `Ending ${tailDigits(lease.number)}`);
    if (lease.status === 'HELD') {
      alerts.push({ key: `held-${lease.id}`, tone: 'bad', title: L(`${tail} 已停止收码`, `${tail} is paused`),
        detail: L(`号码保留到 ${dateText(lease.holdUntil)}，过后会被回收。续租后恢复收码。`, `Kept for you until ${dateText(lease.holdUntil)}. Renew to resume.`),
        to: `/app/numbers/${lease.id}?renew=1`, action: L('续租', 'Renew') });
      continue;
    }
    if (lease.quota.state === 'EXHAUSTED') {
      alerts.push({ key: `quota-${lease.id}`, tone: 'bad', title: L(`${tail} 短信额度用完了`, `${tail} is out of messages`),
        detail: L('新短信暂时收不到，加购短信包后立即恢复。', 'New texts can’t arrive until you add a pack.'), to: `/app/numbers/${lease.id}?pack=1`, action: L('加购', 'Add pack') });
    }
    const left = daysLeft(lease.expiresAt);
    if (left <= 3) {
      alerts.push({ key: `exp-${lease.id}`, tone: 'warn', title: L(`${tail} ${left === 0 ? '今天' : `${left} 天后`}到期`, `${tail} ends ${left === 0 ? 'today' : `in ${left} days`}`),
        detail: L('到期后会暂停收码，提前续租不会断。', 'Receiving pauses at the end date; renew early to avoid a gap.'), to: `/app/numbers/${lease.id}?renew=1`, action: L('续租', 'Renew') });
    }
    const { remaining, total } = lease.quota;
    if (lease.quota.state === 'OK' && remaining !== null && total && remaining / total <= 0.1) {
      alerts.push({ key: `low-${lease.id}`, tone: 'warn', title: L(`${tail} 只剩 ${remaining} 条短信`, `${tail} has ${remaining} messages left`),
        detail: L('额度快用完了，建议加购短信包。', 'Running low; consider adding a pack.'), to: `/app/numbers/${lease.id}?pack=1`, action: L('加购', 'Add pack') });
    }
  }
  const unread = leases.reduce((sum, lease) => sum + lease.unread, 0);
  if (unread) {
    const first = leases.find(lease => lease.unread > 0)!;
    alerts.push({ key: 'unread', tone: 'info', title: L(`${unread} 条未读短信`, `${unread} unread messages`),
      detail: L(`最新的在 ${phoneText(first.number)}`, `Latest on ${phoneText(first.number)}`), to: `/app/n/${first.id}`, action: L('查看', 'Open') });
  }
  const rank = { bad: 0, warn: 1, info: 2 };
  return alerts.sort((a, b) => rank[a.tone] - rank[b.tone]);
}

/** Desktop notification for new verification codes while the workspace is open (opt-in, stored per browser). */
export function readNotify(): boolean {
  try { return localStorage.getItem('dx-notify') === '1'; } catch { return false; }
}
export function writeNotify(value: boolean) {
  try { if (value) localStorage.setItem('dx-notify', '1'); else localStorage.removeItem('dx-notify'); } catch { /* storage unavailable */ }
}

export function useCodeNotifications(messages: InboxMessage[], onNew: (message: InboxMessage) => void) {
  const seen = useRef<Set<string> | null>(null);
  const latest = messages[0]?.id;
  useEffect(() => {
    if (!messages.length) return;
    if (!seen.current) { seen.current = new Set(messages.map(message => message.id)); return; }
    const fresh = messages.filter(message => !seen.current!.has(message.id));
    fresh.forEach(message => seen.current!.add(message.id));
    for (const message of fresh.slice(0, 3)) {
      onNew(message);
      if (message.code && readNotify() && typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.hidden) {
        try { new Notification(L(`验证码 ${message.code}`, `Code ${message.code}`), { body: `${message.sender} → ${phoneText(message.line)}`, tag: message.id }); } catch { /* blocked */ }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [latest]);
}
