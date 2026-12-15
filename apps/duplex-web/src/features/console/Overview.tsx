import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { StorefrontLease as OwnlineLease } from '@westripa/storefront-sdk';
import { L } from '../../lib/i18n';
import { dateText, daysLeft, isShortCode, listTime, phoneText, senderText, serviceName, tailDigits, usd } from '../../lib/format';
import { useSession } from '../../lib/session';
import { CodeCard } from '../../design/CodeCard';
import { NumberDisplay } from '../../design/NumberDisplay';
import { SignalBars } from '../../design/SignalBars';
import { Badge, EmptyState, SkeletonRows, Stat } from '../../design/feedback';
import { IconAlert, IconBell, IconChevron } from '../../design/icons';
import { Arrow, Label, LinkButton } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { leaseAlerts, useInbox, type InboxMessage } from './data';
import { PageHead } from './PageHead';

export function Overview() {
  return <ConsoleShell>{leases => <OverviewBody leases={leases} />}</ConsoleShell>;
}

function topSenders(messages: InboxMessage[]) {
  const counts = new Map<string, number>();
  for (const message of messages) counts.set(message.sender, (counts.get(message.sender) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
}

function OverviewBody({ leases }: { leases: OwnlineLease[] }) {
  const { session } = useSession();
  const live = leases.filter(lease => lease.status !== 'RELEASED');
  const inbox = useInbox(leases);
  const alerts = useMemo(() => leaseAlerts(leases), [leases]);
  const latest = inbox.messages.find(message => message.code) ?? null;
  const weekAgo = Date.now() - 7 * 86_400_000;
  const codes7d = inbox.messages.filter(message => message.code && new Date(message.receivedAt).getTime() >= weekAgo).length;
  const signals = useMemo(() => inbox.messages.slice(0, 48).reverse().map(message => ({ id: message.id, direction: 'in' as const, length: message.body.length })), [inbox.messages]);
  const senders = topSenders(inbox.messages);
  const name = session.status === 'user' ? session.user.displayName : '';

  if (live.length === 0) {
    return (
      <div className="dx-page dx-console__main">
        <PageHead label={L('总览', 'Overview')} title={L(`你好，${name}`, `Hi, ${name}`)} />
        <EmptyState
          title={L('三步拥有一个美国号码', 'A US number in three steps')}
          action={<LinkButton to="/buy" size="lg">{L('去选号', 'Browse numbers')} <Arrow /></LinkButton>}
        >
          <ol style={{ margin: 0, paddingLeft: 20, lineHeight: 2 }}>
            <li>{L('按区号挑一个号码，锁定 10 分钟。', 'Pick a number by area code; it is held for 10 minutes.')}</li>
            <li>{L('选租期，用余额付款，号码立刻归你。', 'Choose a term and pay from your balance; it’s yours at once.')}</li>
            <li>{L('在任何 App 填这个号码，验证码和短信会出现在这里。', 'Use it anywhere; codes and texts land here.')}</li>
          </ol>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="dx-page dx-console__main">
      <PageHead label={L('总览', 'Overview')} title={L(`你好，${name}`, `Hi, ${name}`)}
        actions={<LinkButton to="/buy" variant="outline">{L('再租一个', 'Rent another')} <Arrow /></LinkButton>} />

      <div className="dx-overview-top">
        {inbox.pending ? <SkeletonRows rows={1} height={190} /> : (
          <CodeCard
            code={latest?.code ?? null}
            source={latest ? (serviceName(latest.sender, latest.body) ?? senderText(latest.sender)) : undefined}
            time={latest ? `${listTime(latest.receivedAt)} · ${L('尾号', 'ending')} ${tailDigits(latest.line)}` : undefined}
          />
        )}
        <section className="dx-panel" aria-label={L('提醒', 'Reminders')}>
          <header className="dx-panel__head">
            <span className="dx-label">{L('提醒', 'Reminders')}</span>
            {alerts.length ? <Badge tone={alerts.some(alert => alert.tone === 'bad') ? 'signal' : 'ink'}>{alerts.length}</Badge> : null}
          </header>
          {alerts.length === 0 ? (
            <div className="dx-panel__body"><span style={{ display: 'flex', gap: 10, alignItems: 'center' }}><IconBell size={18} />{L('一切正常：号码都在租期内，额度充足。', 'All good: every line is active with messages to spare.')}</span></div>
          ) : (
            <ul className="dx-rows">
              {alerts.slice(0, 4).map(alert => (
                <li key={alert.key}>
                  <Link to={alert.to} className="dx-row">
                    <span className={`dx-alert-dot dx-alert-dot--${alert.tone}`} aria-hidden="true">{alert.tone === 'bad' ? <IconAlert size={14} /> : null}</span>
                    <span className="dx-row__main"><span className="dx-row__title">{alert.title}</span><span className="dx-row__sub">{alert.detail}</span></span>
                    <span className="dx-row__end">{alert.action}<IconChevron size={16} /></span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="dx-grid-3">
        <Stat label={L('在用号码', 'Active lines')} value={live.filter(lease => lease.status === 'ACTIVE').length} note={L(`共 ${live.length} 条线路`, `${live.length} lines in total`)} />
        <Stat label={L('近 7 天验证码', 'Codes, last 7 days')} value={inbox.pending ? '—' : codes7d} note={L('按收到时间统计', 'By time received')} />
        <Stat label={L('余额', 'Balance')} value={session.status === 'user' ? usd(session.user.pointsBalance) : '—'} note={<Link to="/app/points">{L('充值与明细', 'Top up & history')}</Link>} />
      </div>

      <div className="dx-grid-2">
        <section className="dx-panel" aria-label={L('收信', 'Incoming')}>
          <header className="dx-panel__head"><span className="dx-label">{L('SIGNAL · 最近收到的短信', 'SIGNAL · recent messages')}</span><Link to="/app/codes">{L('全部验证码', 'All codes')}</Link></header>
          <div className="dx-panel__body">
            {signals.length ? <SignalBars signals={signals} height={150} /> : <p className="dx-muted" style={{ margin: 0 }}>{L('收到短信后，这里会画出一根根竖线。', 'Once texts arrive, each one draws a bar here.')}</p>}
            {senders.length ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <Label>{L('最常给你发码的', 'Top senders')}</Label>
                {senders.map(([sender, count]) => (
                  <div key={sender} className="dx-sender">
                    <span className="dx-mono">{isShortCode(sender) ? sender : phoneText(sender)}</span>
                    <span className="dx-sender__bar"><span style={{ width: `${(count / senders[0]![1]) * 100}%` }} /></span>
                    <span className="dx-muted">{count}</span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </section>

        <section className="dx-panel" aria-label={L('我的号码', 'My numbers')}>
          <header className="dx-panel__head"><span className="dx-label">{L('到期时间线', 'Expiry timeline')}</span><Link to="/app/numbers">{L('管理号码', 'Manage')}</Link></header>
          <ul className="dx-rows">
            {live.slice().sort((a, b) => a.expiresAt.localeCompare(b.expiresAt)).map(lease => {
              const left = daysLeft(lease.expiresAt);
              const held = lease.status === 'HELD';
              return (
                <li key={lease.id}>
                  <Link to={`/app/numbers/${lease.id}`} className="dx-row">
                    <span style={{ width: 150, flex: '0 0 auto' }}><NumberDisplay number={lease.number} size="s" signal={0} /></span>
                    <span className="dx-row__main">
                      <span className="dx-expiry"><span className={held ? 'dx-expiry__fill dx-expiry__fill--held' : 'dx-expiry__fill'} style={{ width: held ? '100%' : `${Math.max(4, Math.min(100, (left / 30) * 100))}%` }} /></span>
                      <span className="dx-row__sub">{held ? L(`已停止收码 · 保留到 ${dateText(lease.holdUntil)}`, `Paused · kept until ${dateText(lease.holdUntil)}`) : L(`${left} 天后到期 · ${dateText(lease.expiresAt)}`, `${left} days left · ${dateText(lease.expiresAt)}`)}</span>
                    </span>
                    {lease.unread ? <Badge>{lease.unread}</Badge> : <IconChevron size={16} />}
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
    </div>
  );
}
