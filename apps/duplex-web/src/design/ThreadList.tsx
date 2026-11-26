import { Link } from 'react-router-dom';
import { L } from '../lib/i18n';

/**
 * name: the service or contact people recognise (may be null); title: the sender as it arrived (short code / number).
 * Rows read like a log, not like a contact list: no placeholder avatars, the code is visible without opening the thread.
 */
export type ThreadSummary = {
  key: string; counterparty: string; title: string; name?: string | null; code?: string | null;
  time: string; last: string; unread: boolean; to: string;
};

export function ThreadList({ threads, activeKey, label }: { threads: ThreadSummary[]; activeKey: string | null; label: string }) {
  return (
    <ul className="dx-threads" aria-label={label}>
      {threads.map(thread => (
        <li key={thread.key}>
          <Link to={thread.to} className={thread.unread ? 'dx-thread dx-thread--unread' : 'dx-thread'} aria-current={thread.key === activeKey ? 'true' : undefined}>
            <span className="dx-thread__top">
              <strong className="dx-thread__name">{thread.name ?? thread.title}</strong>
              {thread.code ? <span className="dx-thread__code">{thread.code}</span> : null}
              <span className="dx-thread__time">{thread.time}</span>
            </span>
            {thread.name && thread.name !== thread.title ? <span className="dx-thread__from">{thread.title}</span> : null}
            <span className="dx-thread__last">{thread.last.trim() || L('（空短信）', '(empty message)')}</span>
            {thread.unread ? <span className="dx-thread__unread" aria-label={L('未读', 'Unread')} /> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
