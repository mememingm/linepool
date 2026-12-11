import { useEffect, useState } from 'react';
import { ClipboardList, Eye, RefreshCw } from 'lucide-react';
import type { OwnlineAdminAuditItem } from '@linepool/contracts/ownline';
import { api } from '../api';
import { Chips, Empty, PageHead, Pager, Pill, SearchField, SkeletonRows, useAgo, type Tone } from '../console/kit';
import { L } from '../i18n';
import { Button, ErrorBox, Modal, formatTime, useLoad, useTitle } from '../ui';

const TARGET_TYPES = [
  { value: '', label: L('全部对象', 'All targets') },
  { value: 'user', label: L('用户', 'User') },
  { value: 'number', label: L('号码', 'Number') },
  { value: 'lease', label: L('租约', 'Lease') },
  { value: 'shop', label: L('店铺', 'Shop') },
  { value: 'recharge', label: L('充值', 'Recharge') },
  { value: 'herosms', label: 'HeroSMS' },
  { value: 'otp', label: 'OTP' },
  { value: 'PC_CONNECTION', label: L('连接', 'Connection') },
];

function actionTone(action: string): Tone {
  if (/INTERRUPT|DISABLE|SUSPEND|TERMINATE|CANCEL|CLAWBACK|HOLD/i.test(action)) return 'bad';
  if (/UNSUSPEND|ENABLE|RESUME|RESOLVE|SWAP|REHOME|GRANT|REWARD/i.test(action)) return 'ok';
  if (/PAUSE|RESET|RELIST|PRICING|PLAN/i.test(action)) return 'warn';
  return 'info';
}

export function AdminAudit() {
  useTitle(L('审计日志', 'Audit log'));
  const [action, setAction] = useState('');
  const [targetType, setTargetType] = useState('');
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<OwnlineAdminAuditItem | null>(null);
  const ago = useAgo();

  useEffect(() => {
    const t = window.setTimeout(() => { setSearch(term.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(t);
  }, [term]);

  const audit = useLoad(
    signal => api.adminAudit({ action: action || undefined, targetType: targetType || undefined, search: search || undefined, page, pageSize: 50 }, signal),
    [action, targetType, search, page],
  );

  const items = audit.data?.items ?? [];
  const actions = audit.data?.actions ?? [];
  const pagination = audit.data?.pagination;

  return <>
    <PageHead eyebrow={L('运维', 'Operations')} title={L('审计日志', 'Audit log')}
      lead={L('只读记录所有管理员敏感操作（调价、发赠/扣回、封禁、号码锁定、强退换号、HeroSMS 中断、停用店铺等）的前后快照与原因。', 'Read-only trail of every admin mutation with actor, reason, and before/after snapshots.')}
      actions={<Button size="sm" variant="ghost" disabled={audit.loading} onClick={audit.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>} />

    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('按对象筛选', 'Filter by target')} value={targetType} onChange={v => { setTargetType(v); setPage(1); }} items={TARGET_TYPES} />
        <span className="oc-grow" />
        <select className="oc-select" aria-label={L('操作类型', 'Action')} value={action} onChange={e => { setAction(e.target.value); setPage(1); }}>
          <option value="">{L('全部操作', 'All actions')}</option>
          {actions.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索操作人、目标 ID 或原因', 'Search actor, target ID or reason')} />
      </div>

      {audit.error && !audit.data ? <div className="oc-panel-body"><ErrorBox error={audit.error} onRetry={audit.reload} /></div>
        : !audit.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !items.length ? <Empty icon={ClipboardList} title={L('没有符合条件的审计记录', 'No audit records match')} desc={action || targetType || search ? L('换个筛选条件试试。', 'Try changing the filters.') : undefined} />
        : <div className="oc-table-wrap"><table className="ol-table">
          <thead><tr>
            <th>{L('时间', 'Time')}</th>
            <th>{L('操作人', 'Actor')}</th>
            <th>{L('动作', 'Action')}</th>
            <th>{L('对象', 'Target')}</th>
            <th>{L('原因 / 说明', 'Reason')}</th>
            <th style={{ textAlign: 'right' }}>{L('快照', 'Snapshot')}</th>
          </tr></thead>
          <tbody>{items.map(item => <tr key={item.id} data-clickable="" onClick={() => setSelected(item)}>
            <td style={{ whiteSpace: 'nowrap' }} title={formatTime(item.createdAt)}>
              <span>{ago(item.createdAt)}</span>
              <span className="oc-cell-sub oc-mono">{formatTime(item.createdAt)}</span>
            </td>
            <td>
              <span className="oc-cell-main">{item.actorName}</span>
              <span className="oc-cell-sub oc-mono">{item.actorEmail}</span>
            </td>
            <td><Pill tone={actionTone(item.action)}><span className="oc-mono">{item.action}</span></Pill></td>
            <td>
              <Pill tone="mute">{item.targetType}</Pill>
              <span className="oc-cell-sub oc-mono" style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }} title={item.targetId}>{item.targetId}</span>
            </td>
            <td style={{ maxWidth: 320, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13 }}>{item.reason}</td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <Button size="sm" variant="quiet" onClick={e => { e.stopPropagation(); setSelected(item); }}><Eye size={13} aria-hidden="true" />{L('详情', 'Details')}</Button>
            </td>
          </tr>)}</tbody>
        </table></div>}

      {pagination && <Pager page={pagination.page} pages={pagination.totalPages} total={pagination.totalItems} unit={L('条日志', 'entries')} onPage={setPage} />}
    </section>

    {selected && <Modal wide title={selected.action} desc={`${selected.actorName} (${selected.actorEmail}) · ${formatTime(selected.createdAt)}`}
      onClose={() => setSelected(null)} footer={<Button variant="ghost" onClick={() => setSelected(null)}>{L('关闭', 'Close')}</Button>}>
      <div className="ol-stack">
        <dl className="ol-kv">
          <dt>{L('日志 ID', 'Audit ID')}</dt><dd className="oc-mono">{selected.id}</dd>
          <dt>{L('操作人', 'Actor')}</dt><dd>{selected.actorName} · <span className="oc-mono">{selected.actorEmail}</span></dd>
          <dt>{L('对象类型 / ID', 'Target')}</dt><dd className="oc-mono">{selected.targetType} · {selected.targetId}</dd>
          <dt>{L('原因', 'Reason')}</dt><dd>{selected.reason}</dd>
          <dt>{L('时间', 'Time')}</dt><dd className="oc-mono">{formatTime(selected.createdAt)}</dd>
        </dl>
        <div className="oc-grid">
          <div style={{ gridColumn: 'span 6' }}>
            <h4 style={{ margin: '0 0 6px' }}>{L('变更前 (beforeData)', 'Before (beforeData)')}</h4>
            <pre className="oc-mono" style={{ fontSize: 12, padding: 10, borderRadius: 8, background: 'var(--ol-bg-2, rgba(0,0,0,0.04))', maxHeight: 280, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {selected.beforeData == null ? 'null' : JSON.stringify(selected.beforeData, null, 2)}
            </pre>
          </div>
          <div style={{ gridColumn: 'span 6' }}>
            <h4 style={{ margin: '0 0 6px' }}>{L('变更后 (afterData)', 'After (afterData)')}</h4>
            <pre className="oc-mono" style={{ fontSize: 12, padding: 10, borderRadius: 8, background: 'var(--ol-bg-2, rgba(0,0,0,0.04))', maxHeight: 280, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {selected.afterData == null ? 'null' : JSON.stringify(selected.afterData, null, 2)}
            </pre>
          </div>
        </div>
      </div>
    </Modal>}
  </>;
}
