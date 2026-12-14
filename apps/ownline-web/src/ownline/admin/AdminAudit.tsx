import { useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardList, Eye, RefreshCw } from 'lucide-react';
import { api, errorText } from '../api';
import { IS_DUPLEX } from '../brand';
import { Chips, Empty, PageHead, Pager, Pill, SearchField, SkeletonRows, useAgo, useQueryParam, type Tone } from '../console/kit';
import { L } from '../i18n';
import { Button, ErrorBox, Modal, Notice, formatTime, useLoad, useTitle } from '../ui';

type AuditItem = Awaited<ReturnType<typeof api.adminAudit>>['items'][number];

const TARGET_TYPES = IS_DUPLEX ? [
  { value: '', label: L('全部对象', 'All targets') },
  { value: 'user', label: L('用户', 'User') },
  { value: 'number', label: L('号码', 'Number') },
  { value: 'lease', label: L('租约', 'Lease') },
  { value: 'shop', label: L('店铺 / 定价', 'Shop / Pricing') },
  { value: 'recharge', label: L('充值', 'Recharge') },
  { value: 'PC_CONNECTION', label: L('连接', 'Connection') },
] : [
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

const COMMON_ACTIONS = [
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

function actionTone(action: string): Tone {
  if (/INTERRUPT|DISABLE|SUSPEND|TERMINATE|CANCEL|CLAWBACK|HOLD|REVOKE/i.test(action)) return 'bad';
  if (/UNSUSPEND|ENABLE|RESUME|RESOLVE|SWAP|REHOME|GRANT|REWARD/i.test(action)) return 'ok';
  if (/PAUSE|RESET|RELIST|PRICING|PLAN|SWITCH/i.test(action)) return 'warn';
  return 'info';
}

function prettyJson(value: unknown) {
  if (value === null || value === undefined) return 'null';
  try { return JSON.stringify(value, null, 2); } catch { return String(value); }
}

/** /admin/audit — Read-only filterable audit log viewer supporting both paged and cursor responses. */
export function AdminAudit() {
  useTitle(L('审计日志', 'Audit log'));
  const actionParam = useQueryParam('action');
  const searchParam = useQueryParam('search');
  const targetParam = useQueryParam('targetId');

  const [action, setAction] = useState(actionParam);
  const [targetType, setTargetType] = useState('');
  const [targetId, setTargetId] = useState(targetParam);
  const [term, setTerm] = useState(searchParam);
  const [search, setSearch] = useState(searchParam.trim());
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<AuditItem | null>(null);
  const ago = useAgo();

  useEffect(() => { setAction(actionParam); setPage(1); }, [actionParam]);
  useEffect(() => { setTerm(searchParam); setSearch(searchParam.trim()); setPage(1); }, [searchParam]);
  useEffect(() => { setTargetId(targetParam); setPage(1); }, [targetParam]);
  useEffect(() => {
    const t = window.setTimeout(() => { setSearch(term.trim()); setPage(1); }, 300);
    return () => window.clearTimeout(t);
  }, [term]);

  const audit = useLoad(
    signal => api.adminAudit({
      action: action || undefined,
      targetType: targetType || undefined,
      targetId: targetId.trim() || undefined,
      search: search || undefined,
      page,
      pageSize: 50,
    }, signal),
    [action, targetType, targetId, search, page],
  );

  // Cursor fallback for deployments returning nextCursor without page-based pagination.
  const [extra, setExtra] = useState<AuditItem[]>([]);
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
    setCursor(audit.data?.pagination ? null : (audit.data?.nextCursor ?? null));
    setMoreBusy(false);
    setMoreError(null);
    return () => {
      moreAbortRef.current?.abort();
      moreAbortRef.current = null;
    };
  }, [audit.data, action, targetType, targetId, search, page]);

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
        targetType: targetType || undefined,
        targetId: targetId.trim() || undefined,
        search: search || undefined,
        cursor,
      }, controller.signal);
      if (controller.signal.aborted || moreGenRef.current !== gen) return;
      setExtra(prev => [...prev, ...next.items]);
      setCursor(next.nextCursor ?? null);
    } catch (err) {
      if (!controller.signal.aborted && moreGenRef.current === gen) setMoreError(err);
    } finally {
      if (moreGenRef.current === gen) {
        if (moreAbortRef.current === controller) moreAbortRef.current = null;
        setMoreBusy(false);
      }
    }
  };

  const items = audit.data ? [...audit.data.items, ...extra] : [];
  const actions = useMemo(() => {
    const serverActions = audit.data?.actions ?? [];
    return serverActions.length ? serverActions : COMMON_ACTIONS;
  }, [audit.data?.actions]);
  const pagination = audit.data?.pagination;

  return <>
    <PageHead eyebrow={L('运维', 'Operations')} title={L('审计日志', 'Audit log')}
      lead={IS_DUPLEX
        ? L('所有高危运维操作（账号封禁、余额调整、号码锁定/强退/换号/迁移、SIP 吊销、全站开关、定价修改与充值复核）的只读不可篡改记录。', 'Immutable read-only audit trail for all sensitive admin operations (account bans, wallet adjustments, number quarantine/swap/rehome, SIP actions, site switches, pricing and recharge reviews).')
        : L('只读记录所有管理员敏感操作（调价、发赠/扣回、封禁、号码锁定、强退换号、HeroSMS 中断、停用店铺等）的前后快照与原因。', 'Read-only trail of every admin mutation with actor, reason, and before/after snapshots.')}
      actions={<Button size="sm" variant="ghost" disabled={audit.loading} onClick={audit.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>} />

    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('按对象筛选', 'Filter by target')} value={targetType} onChange={v => { setTargetType(v); setPage(1); }} items={TARGET_TYPES} />
        <span className="oc-grow" />
        <select className="oc-select" aria-label={L('操作类型', 'Action')} value={action} onChange={e => { setAction(e.target.value); setPage(1); }}>
          <option value="">{L('全部操作', 'All actions')}</option>
          {actions.map(a => <option key={a} value={a}>{a}</option>)}
        </select>
        <input
          className="ol-input"
          style={{ width: 180 }}
          value={targetId}
          onChange={e => { setTargetId(e.target.value); setPage(1); }}
          placeholder={L('目标 ID（可选）', 'Target ID (optional)')}
          aria-label={L('目标 ID', 'Target ID')}
        />
        <SearchField value={term} onChange={setTerm} placeholder={L('搜索操作人、目标 ID 或原因', 'Search actor, target ID or reason')} />
      </div>

      {audit.error && !audit.data ? <div className="oc-panel-body"><ErrorBox error={audit.error} onRetry={audit.reload} /></div>
        : !audit.data ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div>
        : !items.length ? <Empty icon={ClipboardList} title={L('没有符合条件的审计记录', 'No audit records match')} desc={action || targetType || targetId || search ? L('换个筛选条件试试。', 'Try changing the filters.') : undefined} />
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
              <span className="oc-cell-main">{item.actorName ?? '—'}</span>
              <span className="oc-cell-sub oc-mono">{item.actorEmail ?? item.actorId.slice(0, 8)}</span>
            </td>
            <td><Pill tone={actionTone(item.action)}><span className="oc-mono">{item.action}</span></Pill></td>
            <td>
              {item.targetType && <Pill tone="mute">{item.targetType}</Pill>}
              <span className="oc-cell-sub oc-mono" style={{ maxWidth: 180, overflow: 'hidden', textOverflow: 'ellipsis' }} title={item.targetId}>{item.targetId}</span>
            </td>
            <td style={{ maxWidth: 320, whiteSpace: 'pre-wrap', wordBreak: 'break-word', fontSize: 13 }}>{item.reason}</td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              <Button size="sm" variant="quiet" onClick={e => { e.stopPropagation(); setSelected(item); }}><Eye size={13} aria-hidden="true" />{L('详情', 'Details')}</Button>
            </td>
          </tr>)}</tbody>
        </table></div>}

      {Boolean(moreError) && <div className="oc-panel-body"><Notice tone="bad">{errorText(moreError)}</Notice></div>}
      {pagination ? (
        <Pager page={pagination.page} pages={pagination.totalPages} total={pagination.totalItems} unit={L('条日志', 'entries')} onPage={setPage} />
      ) : cursor ? (
        <div className="oc-pager" style={{ justifyContent: 'center' }}>
          <Button size="sm" variant="ghost" disabled={moreBusy} onClick={() => void loadMore()}>{moreBusy ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button>
        </div>
      ) : null}
    </section>

    {selected && <Modal wide title={selected.action} desc={`${selected.actorName ?? selected.actorId}${selected.actorEmail ? ` (${selected.actorEmail})` : ''} · ${formatTime(selected.createdAt)}`}
      onClose={() => setSelected(null)} footer={<Button variant="ghost" onClick={() => setSelected(null)}>{L('关闭', 'Close')}</Button>}>
      <div className="ol-stack">
        <dl className="ol-kv">
          <dt>{L('日志 ID', 'Audit ID')}</dt><dd className="oc-mono">{selected.id}</dd>
          <dt>{L('操作人', 'Actor')}</dt><dd>{selected.actorName ?? '—'} · <span className="oc-mono">{selected.actorEmail ?? selected.actorId}</span></dd>
          <dt>{L('对象类型 / ID', 'Target')}</dt><dd className="oc-mono">{selected.targetType ? `${selected.targetType} · ` : ''}{selected.targetId}</dd>
          <dt>{L('原因', 'Reason')}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{selected.reason}</dd>
          <dt>{L('时间', 'Time')}</dt><dd className="oc-mono">{formatTime(selected.createdAt)}</dd>
        </dl>
        <div className="oc-grid">
          <div style={{ gridColumn: 'span 6' }}>
            <h4 style={{ margin: '0 0 6px' }}>{L('变更前 (beforeData)', 'Before (beforeData)')}</h4>
            <pre className="oc-mono" style={{ fontSize: 12, padding: 10, borderRadius: 8, background: 'var(--ol-bg-2, rgba(0,0,0,0.04))', maxHeight: 280, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {prettyJson(selected.beforeData)}
            </pre>
          </div>
          <div style={{ gridColumn: 'span 6' }}>
            <h4 style={{ margin: '0 0 6px' }}>{L('变更后 (afterData)', 'After (afterData)')}</h4>
            <pre className="oc-mono" style={{ fontSize: 12, padding: 10, borderRadius: 8, background: 'var(--ol-bg-2, rgba(0,0,0,0.04))', maxHeight: 280, overflow: 'auto', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {prettyJson(selected.afterData)}
            </pre>
          </div>
        </div>
      </div>
    </Modal>}
  </>;
}
