import { Navigate } from 'react-router-dom';
import { L } from '../../lib/i18n';
import { EmptyState } from '../../design/feedback';
import { Arrow, LinkButton } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';

/** /app/inbox opens the line with the most unread texts (or the first live line). */
export function InboxRedirect() {
  return (
    <ConsoleShell>
      {leases => {
        const live = leases.filter(lease => lease.status !== 'RELEASED');
        const target = live.slice().sort((a, b) => b.unread - a.unread)[0];
        if (target) return <Navigate to={`/app/n/${target.id}`} replace />;
        return (
          <div className="dx-page">
            <EmptyState title={L('还没有号码', 'No numbers yet')} action={<LinkButton to="/buy" size="lg">{L('去选号', 'Browse numbers')} <Arrow /></LinkButton>}>
              {L('租一个号码后，短信会按联系人排成对话出现在这里。', 'Once you rent a number, texts appear here as conversations.')}
            </EmptyState>
          </div>
        );
      }}
    </ConsoleShell>
  );
}
