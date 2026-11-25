import { useState } from 'react';
import { MessageSquareText } from 'lucide-react';
import { api, errorText, type FeedbackItem, type FeedbackStatus } from '../api';
import { ErrorBox, Notice, formatTime, useLoad, useTitle } from '../ui';
import { Empty, PageHead, Panel, Pill, SkeletonRows } from '../console/kit';
import { L } from '../i18n';

const STATUS: Record<FeedbackStatus, { label: string; tone: 'warn' | 'mute' | 'ok' }> = {
  NEW: { label: L('未读', 'New'), tone: 'warn' },
  READ: { label: L('已读', 'Read'), tone: 'mute' },
  DONE: { label: L('已处理', 'Done'), tone: 'ok' },
};
const FILTERS: (FeedbackStatus | 'ALL')[] = ['NEW', 'ALL', 'DONE'];

/** /admin/feedback — what users send from the app's 我的 → 意见反馈 (migration 075). */
export function AdminFeedback() {
  useTitle(L('反馈', 'Feedback'));
  const [filter, setFilter] = useState<FeedbackStatus | 'ALL'>('NEW');
  const list = useLoad(signal => api.adminFeedback(filter, signal), [filter]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const mark = async (item: FeedbackItem, status: FeedbackStatus) => {
    setBusy(item.id); setError(null);
    try { await api.setFeedbackStatus(item.id, status); list.reload(); } catch (cause) { setError(cause); } finally { setBusy(null); }
  };
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('反馈', 'Feedback')}
      lead={L('用户在 App「我的 → 意见反馈」里发来的内容。看过标「已读」，处理完标「已处理」。', 'What users send from the app (Me → Feedback). Mark read once seen, done once handled.')} />
    {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    <div style={{ display: 'flex', gap: 8, margin: '0 0 14px' }}>
      {FILTERS.map(f => <button key={f} type="button" className={`ol-btn ol-btn-sm ${filter === f ? '' : 'ol-btn-ghost'}`} onClick={() => setFilter(f)}>
        {f === 'ALL' ? L('全部', 'All') : STATUS[f].label}{f === 'NEW' && list.data ? ` · ${list.data.counts.new}` : f === 'ALL' && list.data ? ` · ${list.data.counts.total}` : ''}
      </button>)}
    </div>
    {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data ? <Panel><SkeletonRows rows={4} /></Panel>
      : !list.data.items.length ? <Panel><Empty icon={MessageSquareText} title={filter === 'NEW' ? L('没有未读反馈', 'No new feedback') : L('还没有反馈', 'No feedback yet')} /></Panel>
      : <Panel pad={false}>
        <table className="ol-table"><thead><tr><th>{L('时间', 'Time')}</th><th>{L('账号', 'Account')}</th><th>{L('内容', 'Message')}</th><th>{L('联系方式', 'Contact')}</th><th>{L('版本 / 机型', 'Version / device')}</th><th>{L('状态', 'Status')}</th><th /></tr></thead>
          <tbody>{list.data.items.map(item => <tr key={item.id}>
            <td style={{ whiteSpace: 'nowrap' }}>{formatTime(item.createdAt)}</td>
            <td>{item.displayName ? <><b>{item.displayName}</b><br /></> : null}<small>{item.email}</small></td>
            <td style={{ whiteSpace: 'pre-wrap', maxWidth: 420, wordBreak: 'break-word' }}>{item.body}</td>
            <td>{item.contact ?? '—'}</td>
            <td><small>{[item.source === 'APP' ? `App ${item.appVersion ?? ''}`.trim() : L('网页', 'Web'), item.device].filter(Boolean).join(' · ')}</small></td>
            <td><Pill tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Pill></td>
            <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
              {item.status === 'NEW' ? <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" disabled={busy === item.id} onClick={() => void mark(item, 'READ')}>{L('已读', 'Read')}</button> : null}
              {item.status !== 'DONE' ? <button type="button" className="ol-btn ol-btn-sm" disabled={busy === item.id} onClick={() => void mark(item, 'DONE')}>{L('已处理', 'Done')}</button>
                : <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" disabled={busy === item.id} onClick={() => void mark(item, 'READ')}>{L('重新打开', 'Reopen')}</button>}
            </td>
          </tr>)}</tbody>
        </table>
      </Panel>}
  </>;
}
