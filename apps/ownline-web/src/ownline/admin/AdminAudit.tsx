import { useEffect, useRef, useState } from 'react';
import { FileText, RefreshCw } from 'lucide-react';
import type { OwnlineAdminAuditItem } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { Button, ErrorBox, Modal, Notice, formatTime, useLoad, useTitle } from '../ui';
import { Empty, PageHead, Pill, SearchField, SkeletonRows, useAgo, useQueryParam } from '../console/kit';
import { L } from '../i18n';

const COMMON_ACTIONS = [
  '',
  'OWNLINE_USER_STATUS',
  'OWNLINE_POINTS_GRANT',
  'OWNLINE_POINTS_CLAWBACK',
  'OWNLINE_NUMBER_HOLD',
  'OWNLINE_NUMBER_RELIST',
  'OWNLINE_LEASE_TERMINATE_REFUND',
  'OWNLINE_LEASE_SWAP',
  'OWNLINE_NUMBER_REHOME',
  'OWNLINE_RECHARGE_REVIEW_RESOLVE',
  'DUPLEX_SITE_SWITCHES',
  'DUPLEX_TIER_PRICES',
  'DUPLEX_TEAM_UPDATE',
  'DUPLEX_VOICE_FORCE_REVOKE',
  'DUPLEX_VOICE_SUSPEND',
  'DUPLEX_VOICE_RESUME',
  'DUPLEX_OUTBOUND_RETRY',
  'DUPLEX_OUTBOUND_CANCEL',
  'PC_POLLING_PAUSE',
  'PC_POLLING_RESUME',
  'PC_MESSAGE_CHECKPOINT_RESET',
];

function prettyJson(value: unknown) {
  if (value === null || value === undefined) return '—';
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

/** /admin/audit — Read-only filterable audit log viewer over admin_audit. */
export function AdminAudit() {
  useTitle(L('审计日志', 'Audit log'));
  const actionParam = useQueryParam('action');
  const searchParam = useQueryParam('search');
  const targetParam = useQueryParam('targetId');

  const [action, setAction] = useState(actionParam);
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam.trim());
  const [targetId, setTargetId] = useState(targetParam);
  const [open, setOpen] = useState<OwnlineAdminAuditItem | null>(null);

  useEffect(() => { setAction(actionParam); }, [actionParam]);
  useEffect(() => { setTerm(searchParam); setSearch(searchParam.trim()); }, [searchParam]);
  useEffect(() => { setTargetId(targetParam); }, [targetParam]);
  useEffect(() => {
    const t = window.setTimeout(() => setSearch(term.trim()), 300);
    return () => window.clearTimeout(t);
  }, [term]);

  const first = useLoad(
    signal => api.adminAudit({
      action: action || undefined,
      targetId: targetId.trim() || undefined,
      search: search || undefined,
      cursor: undefined,
    }, signal),
    [action, targetId, search],
  );
  const [extra, setExtra] = useState<OwnlineAdminAuditItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const moreGenRef = useRef(0);
  const moreAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    moreGenRef.current += 1;
    moreAbortRef.current?.abort();
    moreAbortRef.current = null;
    setExtra([]);
    setCursor(first.data?.nextCursor ?? null);
    setMoreBusy(false);
    setMoreError(null);
    return () => {
      moreAbortRef.current?.abort();
      moreAbortRef.current = null;
    };
  }, [first.data, action, targetId, search]);

  const loadMore = async () => {
    if (!cursor || moreBusy) return;
    const gen = moreGenRef.current;
    moreAbortRef.current?.abort();
    const controller = new AbortController();
    moreAbortRef.current = controller;
    setMoreBusy(true); setMoreError(null);
    try {
      const next = await api.adminAudit({
        action: action || undefined,
        targetId: targetId.trim() || undefined,
        search: search || undefined,
        cursor,
      }, controller.signal);
      if (controller.signal.aborted || moreGenRef.current !== gen) return;
      setExtra(prev => [...prev, ...next.items]);
      setCursor(next.nextCursor);
    } catch (err) {
      if (!controller.signal.aborted && moreGenRef.current === gen) setMoreError(err);
    } finally {
      if (moreGenRef.current === gen) {
        if (moreAbortRef.current === controller) moreAbortRef.current = null;
        setMoreBusy(false);
      }
    }
  };

  const ago = useAgo();
  const items = first.data ? [...first.data.items, ...extra] : undefined;

  return <>
    <PageHead
      eyebrow={L('运维', 'Operations')}
      title={L('审计日志', 'Audit log')}
      lead={L('所有高危运维操作（账号封禁、余额调整、号码锁定/强退/换号/迁移、SIP 吊销、全站开关、定价修改与充值复核）的只读不可篡改记录。', 'Immutable read-only audit trail for all sensitive admin operations (account bans, wallet adjustments, number quarantine/swap/rehome, SIP actions, site switches, pricing and recharge reviews).')}
      actions={<Button size="sm" variant="ghost" disabled={first.loading} onClick={first.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>}
    />
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <select className="oc-select" aria-label={L('操作类型', 'Action')} value={action} onChange={e => setAction(e.target.value)}>
          <option value="">{L('全部操作类型', 'All actions')}</option>
          {COMMON_ACTIONS.filter(Boolean).map(code => <option key={code} value={code}>{code}</option>)}
        </select>
        <input
          className="ol-input"
          style={{ width: 200 }}
          value={targetId}
          onChange={e => setTargetId(e.target.value)}
          placeholder={L('目标 ID（可选）', 'Target ID (optional)')}
          aria-label={L('目标 ID', 'Target ID')}
        />
        <span className="oc-grow" />
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索操作、原因、操作人或目标', 'Search action, reason, actor or target')} />
      </div>
      {first.error ? <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div>
        : !items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
          : !items.length ? <Empty icon={FileText} title={L('没有审计记录', 'No audit entries')} desc={action || search || targetId ? L('换个筛选条件试试。', 'Try different filters.') : undefined} />
            : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
              <th>{L('时间', 'Time')}</th>
              <th>{L('操作', 'Action')}</th>
              <th>{L('操作人', 'Actor')}</th>
              <th>{L('目标 ID', 'Target')}</th>
              <th>{L('原因', 'Reason')}</th>
              <th />
            </tr></thead><tbody>{items.map(row => <tr key={row.id} data-clickable style={{ cursor: 'pointer' }} onClick={() => setOpen(row)}>
              <td title={formatTime(row.createdAt)} style={{ whiteSpace: 'nowrap' }}>{ago(row.createdAt)}</td>
              <td><Pill tone={row.action.includes('REVOKE') || row.action.includes('TERMINATE') || row.action.includes('DISABLE') || row.action.includes('HOLD') ? 'warn' : 'info'}><span className="oc-mono">{row.action}</span></Pill></td>
              <td>
                <span className="oc-cell-main">{row.actorName ?? '—'}</span>
                <span className="oc-cell-sub oc-mono">{row.actorEmail ?? row.actorId.slice(0, 8)}</span>
              </td>
              <td className="oc-mono" style={{ fontSize: 12 }}>{row.targetId}</td>
              <td style={{ maxWidth: 320 }}><span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.reason}</span></td>
              <td style={{ textAlign: 'right' }}><Button size="sm" variant="quiet" onClick={e => { e.stopPropagation(); setOpen(row); }}>{L('详情', 'Diff')}</Button></td>
            </tr>)}</tbody></table></div>}
      {Boolean(moreError) && <div className="oc-panel-body"><Notice tone="bad">{errorText(moreError)}</Notice></div>}
      {cursor && <div className="oc-pager" style={{ justifyContent: 'center' }}>
        <Button size="sm" variant="ghost" disabled={moreBusy} onClick={() => void loadMore()}>{moreBusy ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button>
      </div>}
    </section>

    {open && <Modal wide title={open.action} desc={`${formatTime(open.createdAt)} · ${open.actorName ?? open.actorId}`} onClose={() => setOpen(null)}
      footer={<Button variant="ghost" onClick={() => setOpen(null)}>{L('关闭', 'Close')}</Button>}>
      <div className="ol-stack">
        <dl className="oc-dl" style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 16px', fontSize: 13.5 }}>
          <dt className="ol-muted">{L('审计 ID', 'Audit ID')}</dt><dd className="oc-mono">{open.id}</dd>
          <dt className="ol-muted">{L('操作人', 'Actor')}</dt><dd>{open.actorName ?? '—'} <span className="oc-mono ol-muted">({open.actorEmail ?? open.actorId})</span></dd>
          <dt className="ol-muted">{L('目标 ID', 'Target ID')}</dt><dd className="oc-mono">{open.targetId}</dd>
          <dt className="ol-muted">{L('原因', 'Reason')}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{open.reason}</dd>
        </dl>
        <div className="oc-grid" style={{ marginTop: 8 }}>
          <div style={{ gridColumn: 'span 6' }}>
            <b style={{ fontSize: 12.5 }}>{L('变更前 (beforeData)', 'Before')}</b>
            <pre className="oc-mono" style={{ fontSize: 12, padding: 10, borderRadius: 8, background: 'var(--ol-surface-2, rgba(0,0,0,0.04))', overflow: 'auto', maxHeight: 260 }}>{prettyJson(open.beforeData)}</pre>
          </div>
          <div style={{ gridColumn: 'span 6' }}>
            <b style={{ fontSize: 12.5 }}>{L('变更后 (afterData)', 'After')}</b>
            <pre className="oc-mono" style={{ fontSize: 12, padding: 10, borderRadius: 8, background: 'var(--ol-surface-2, rgba(0,0,0,0.04))', overflow: 'auto', maxHeight: 260 }}>{prettyJson(open.afterData)}</pre>
          </div>
        </div>
      </div>
    </Modal>}
  </>;
}
