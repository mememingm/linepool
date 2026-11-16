import { Link } from 'react-router-dom';
import { tailDigits } from '../lib/format';
import { L } from '../lib/i18n';

export type ThreadSummary = { key: string; counterparty: string; title: string; time: string; last: string; unread: boolean; to: string };

export function ThreadList({ threads, activeKey, label }: { threads: ThreadSummary[]; activeKey: string | null; label: string }) {
  return (
    <ul className="dx-threads" aria-label={label}>
      {threads.map(thread => (
        <li key={thread.key}>
          <Link to={thread.to} className="dx-thread" aria-current={thread.key === activeKey ? 'true' : undefined}>
            <span className="dx-thread__tail" aria-hidden="true">{tailDigits(thread.counterparty)}</span>
            <span className="dx-thread__body">
              <span className="dx-thread__meta"><span>{thread.title}</span><span>{thread.time}</span></span>
              <span className="dx-thread__last">{thread.last}</span>
            </span>
            {thread.unread ? <span className="dx-thread__unread" aria-label={L('未读', 'Unread')} /> : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}
