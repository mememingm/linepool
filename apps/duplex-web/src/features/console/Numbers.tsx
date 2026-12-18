import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { OwnlineLease } from '@linepool/contracts/ownline';
import { L } from '../../lib/i18n';
import { dateText, daysLeft } from '../../lib/format';
import { NumberDisplay } from '../../design/NumberDisplay';
import { QuotaTicks } from '../../design/QuotaTicks';
import { Badge, EmptyState, Segmented } from '../../design/feedback';
import { IconChevron } from '../../design/icons';
import { Arrow, LinkButton } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { PageHead } from './PageHead';

export function leaseStatusText(lease: OwnlineLease): string {
  if (lease.status === 'ACTIVE') return L(`收发中 · 到 ${dateText(lease.expiresAt)}（还有 ${daysLeft(lease.expiresAt)} 天）`, `Live · until ${dateText(lease.expiresAt)} (${daysLeft(lease.expiresAt)} days)`);
  if (lease.status === 'HELD') return L(`已停止收码 · 号码保留到 ${dateText(lease.holdUntil)}`, `Paused · kept for you until ${dateText(lease.holdUntil)}`);
  return L('已回收', 'Released');
}

type Filter = 'all' | 'active' | 'held' | 'released';

export function Numbers() {
  const [filter, setFilter] = useState<Filter>('all');
  return (
    <ConsoleShell>
      {leases => {
        const counts = {
          all: leases.filter(lease => lease.status !== 'RELEASED').length,
          active: leases.filter(lease => lease.status === 'ACTIVE').length,
          held: leases.filter(lease => lease.status === 'HELD').length,
          released: leases.filter(lease => lease.status === 'RELEASED').length,
        };
        const visible = leases
          .filter(lease => filter === 'all' ? lease.status !== 'RELEASED' : lease.status === ({ active: 'ACTIVE', held: 'HELD', released: 'RELEASED' } as const)[filter])
          .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
        return (
          <div className="dx-page dx-console__main">
            <PageHead
              label={L('我的号码', 'My numbers')}
              title={counts.all ? L(`${counts.all} 条线路`, `${counts.all} line${counts.all === 1 ? '' : 's'}`) : L('还没有号码', 'No numbers yet')}
              description={L('按到期先后排列。点进号码可以续租、加购短信包、保号或设置转发。', 'Sorted by end date. Open a number to renew, add messages, keep it, or set up forwarding.')}
              actions={<>
                <LinkButton to="/claim/usimbox" variant="outline">{L('USIMBox 托管', 'USIMBox hosting')}</LinkButton>
                <LinkButton to="/buy" variant="outline">{L('再租一个', 'Rent another')} <Arrow /></LinkButton>
              </>}
            />
            {leases.length ? (
              <Segmented<Filter> label={L('按状态筛选', 'Filter by status')} value={filter} onChange={setFilter} options={[
                { value: 'all', label: L('全部', 'All'), count: counts.all },
                { value: 'active', label: L('收发中', 'Live'), count: counts.active },
                { value: 'held', label: L('已停止', 'Paused'), count: counts.held },
                { value: 'released', label: L('已回收', 'Released'), count: counts.released },
              ]} />
            ) : null}
            {visible.length === 0 ? (
              <EmptyState
                title={leases.length ? L('这个分类下没有号码', 'Nothing in this view') : L('租一个美国号码', 'Rent a US number')}
                action={leases.length ? undefined : <LinkButton to="/buy" size="lg">{L('去选号', 'Browse numbers')} <Arrow /></LinkButton>}
              >
                {leases.length ? null : L('验证码和短信都会出现在这里。', 'Its codes and texts show up here.')}
              </EmptyState>
            ) : (
              <ul className="dx-lines">
                {visible.map(lease => (
                  <li key={lease.id}>
                    <Link to={`/app/numbers/${lease.id}`} className="dx-line-row dx-line-row--link">
                      <span style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
                        <NumberDisplay number={lease.number} size="m" signal={0} thin={2} />
                        {lease.unread ? <span><Badge>{L(`${lease.unread} 条未读`, `${lease.unread} unread`)}</Badge></span> : null}
                      </span>
                      <span style={{ fontSize: 15 }}>{leaseStatusText(lease)}</span>
                      <QuotaTicks quota={lease.quota} label={L('剩余短信', 'Messages left')} />
                      <span className="dx-line-row__actions"><IconChevron /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      }}
    </ConsoleShell>
  );
}
