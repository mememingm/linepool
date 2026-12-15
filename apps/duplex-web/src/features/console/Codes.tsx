import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { StorefrontLease as OwnlineLease } from '@westripa/storefront-sdk';
import { api, errorText } from '../../lib/api';
import { L } from '../../lib/i18n';
import { dateTimeText, listTime, phoneText, senderText, serviceName, tailDigits } from '../../lib/format';
import { CopyButton } from '../../design/CodeCard';
import { EmptyState, SkeletonRows } from '../../design/feedback';
import { IconSearch } from '../../design/icons';
import { Arrow, Button, LinkButton, Notice, SelectField } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { useInbox, type InboxMessage } from './data';
import { PageHead } from './PageHead';

export function Codes() {
  return <ConsoleShell>{leases => <CodeStream leases={leases} />}</ConsoleShell>;
}

function CodeStream({ leases }: { leases: OwnlineLease[] }) {
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const line = search.get('lease') ?? 'ALL';
  const [query, setQuery] = useState('');
  const live = leases.filter(lease => lease.status !== 'RELEASED');
  const inbox = useInbox(leases);
  const older = useOlderPages(live, inbox.cursors, line);
  const all = useMemo(() => {
    const byId = new Map<string, InboxMessage>();
    for (const message of [...inbox.messages, ...older.messages]) if (!byId.has(message.id)) byId.set(message.id, message);
    return [...byId.values()].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  }, [inbox.messages, older.messages]);
  const text = query.trim().toLowerCase();
  const codes = all.filter(message => message.code
    && (line === 'ALL' || message.leaseId === line)
    && (!text || message.code.includes(text) || message.sender.toLowerCase().includes(text) || message.body.toLowerCase().includes(text)));

  if (!live.length) {
    return (
      <div className="dx-page">
        <EmptyState title={L('还没有号码', 'No numbers yet')} action={<LinkButton to="/buy" size="lg">{L('去选号', 'Browse numbers')} <Arrow /></LinkButton>}>
          {L('租一个号码，就能在这里收验证码。', 'Rent a number to start receiving codes here.')}
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="dx-page dx-console__main">
      <PageHead label={L('验证码', 'Codes')} title={L('收到的验证码', 'Codes received')}
        description={L('自动识别短信里的验证码，点"复制"直接用。每 10 秒刷新。', 'Codes are picked out of each text automatically. Refreshes every 10 seconds.')} />
      <div className="dx-toolbar">
        <div style={{ minWidth: 220 }}>
          <SelectField label={L('号码', 'Number')} hideLabel value={line} onChange={event => navigate(event.target.value === 'ALL' ? '/app/codes' : `/app/codes?lease=${event.target.value}`, { replace: true })}>
            <option value="ALL">{L('全部号码', 'All numbers')}</option>
            {live.map(lease => <option key={lease.id} value={lease.id}>{phoneText(lease.number)}</option>)}
          </SelectField>
        </div>
        <label className="dx-search" style={{ flex: '1 1 260px', maxWidth: 380 }}>
          <IconSearch size={18} />
          <span className="dx-visually-hidden">{L('搜索验证码、发件方或内容', 'Search codes, senders or text')}</span>
          <input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder={L('验证码、发件方或内容', 'Code, sender or text')} />
        </label>
      </div>
      {inbox.pending ? <SkeletonRows rows={3} height={150} /> : null}
      {inbox.error ? <Notice role="alert">{errorText(inbox.error)}</Notice> : null}
      {!inbox.pending && codes.length === 0 ? (
        <EmptyState title={text ? L('没有找到', 'Nothing found') : L('还没有收到验证码', 'No codes yet')}>
          {text ? L('换个关键词试试。', 'Try another keyword.') : L('在需要验证的地方填你的号码，码到了会出现在这里。', 'Use your number where you need a code; it shows up here.')}
        </EmptyState>
      ) : null}
      {codes.length ? (
        <ul className="dx-codes" aria-label={L('验证码列表', 'Code list')}>
          {codes.map((message, index) => {
            const name = serviceName(message.sender, message.body);
            return (
            <li key={message.id} className={index === 0 ? 'dx-codes__latest' : undefined}>
              <span className="dx-codes__head">
                <strong>{name ?? senderText(message.sender)}</strong>
                {index === 0 ? <span className="dx-codes__new">{L('最新', 'Latest')}</span> : null}
                <span className="dx-codes__time">{index === 0 ? listTime(message.receivedAt) : dateTimeText(message.receivedAt)}</span>
              </span>
              {name && name !== message.sender ? <span className="dx-codes__from">{senderText(message.sender)}</span> : null}
              <span className="dx-numeral-m dx-codes__value">{message.code}</span>
              <span className="dx-muted dx-codes__body">{message.body}</span>
              <span style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', marginTop: 'auto' }}>
                <CopyButton text={message.code!} className={index === 0 ? 'dx-btn--primary' : 'dx-btn--outline'} />
                <Link to={`/app/n/${message.leaseId}?with=${encodeURIComponent(message.sender)}`} className="dx-codes__line">{L(`尾号 ${tailDigits(message.line)} · 看原文`, `Ending ${tailDigits(message.line)} · open`)}</Link>
              </span>
            </li>
            );
          })}
        </ul>
      ) : null}
      {older.error ? <Notice role="alert">{errorText(older.error)}</Notice> : null}
      {!inbox.pending && older.hasMore ? (
        <div style={{ display: 'flex', justifyContent: 'center' }}>
          <Button variant="outline" onClick={older.load} disabled={older.loading} aria-busy={older.loading}>
            {older.loading ? L('正在加载…', 'Loading…') : L('加载更早的', 'Load earlier')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Older pages fetched on demand, per line, continuing from each line's first-page cursor. */
function useOlderPages(live: OwnlineLease[], firstCursors: Record<string, string | null>, line: string) {
  const [pages, setPages] = useState<Record<string, { items: InboxMessage[]; cursor: string | null }>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const scope = live.filter(lease => line === 'ALL' || lease.id === line);
  const cursorOf = (leaseId: string) => (leaseId in pages ? pages[leaseId]!.cursor : firstCursors[leaseId] ?? null);
  const hasMore = scope.some(lease => cursorOf(lease.id));
  const load = async () => {
    setLoading(true); setError(null);
    try {
      const next = { ...pages };
      await Promise.all(scope.map(async lease => {
        const cursor = cursorOf(lease.id);
        if (!cursor) return;
        const page = await api.messages(lease.id, cursor);
        next[lease.id] = {
          items: [...(pages[lease.id]?.items ?? []), ...page.items.map(item => ({ ...item, leaseId: lease.id, line: lease.number }))],
          cursor: page.nextCursor,
        };
      }));
      setPages(next);
    } catch (failure) { setError(failure); } finally { setLoading(false); }
  };
  const messages = useMemo(() => Object.values(pages).flatMap(page => page.items), [pages]);
  return { messages, hasMore, loading, error, load };
}
