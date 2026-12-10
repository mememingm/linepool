import { useEffect, useRef, useState } from 'react';
import { MessageSquareText } from 'lucide-react';
import { api, errorText, OwnlineApiError, type FeedbackItem, type FeedbackStatus } from '../api';
import { ErrorBox, Notice, formatTime, useLoad, useTitle } from '../ui';
import { Empty, PageHead, Panel, Pill, SkeletonRows } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';

const STATUS: Record<FeedbackStatus, { label: string; tone: 'warn' | 'mute' | 'ok' }> = {
  NEW: { label: L('未读', 'New'), tone: 'warn' },
  READ: { label: L('已读', 'Read'), tone: 'mute' },
  DONE: { label: L('已处理', 'Done'), tone: 'ok' },
};
const FILTERS: (FeedbackStatus | 'ALL')[] = ['NEW', 'READ', 'DONE', 'ALL'];
type FeedbackFilter = (typeof FILTERS)[number];

/** /admin/feedback — what users send from the app's 我的 → 意见反馈 (migration 075). */
export function AdminFeedback() {
  useTitle(L('反馈', 'Feedback'));
  const [filter, setFilter] = useState<FeedbackFilter>('NEW');
  const [cursors, setCursors] = useState<(string | null)[]>([null]);
  const cursor = cursors.at(-1) ?? null;
  return <FeedbackPage key={`${filter}:${cursor ?? ''}`} filter={filter} cursor={cursor}
    onFilter={next => { setFilter(next); setCursors([null]); }}
    onPrevious={cursors.length > 1 ? () => setCursors(history => history.slice(0, -1)) : undefined}
    onNext={next => setCursors(history => [...history, next])} />;
}

function FeedbackPage({ filter, cursor, onFilter, onPrevious, onNext }: {
  filter: FeedbackFilter;
  cursor: string | null;
  onFilter: (filter: FeedbackFilter) => void;
  onPrevious?: () => void;
  onNext: (cursor: string) => void;
}) {
  const list = useLoad(signal => api.adminFeedback(filter, cursor, signal), [filter, cursor]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = busy || list.loading;
  const nextCursor = list.error ? null : list.data?.nextCursor;
  const recovered = useRef(false);
  useEffect(() => {
    if (recovered.current || !cursor || !list.data || list.data.items.length || list.loading || list.error) return;
    recovered.current = true;
    onPrevious?.();
  }, [cursor, list.data, list.error, list.loading, onPrevious]);
  const mark = async (item: FeedbackItem, status: FeedbackStatus) => {
    if (pending) return;
    setBusy(true);
    setError(null);
    try {
      await api.setFeedbackStatus(item.id, status, item.status);
      list.reload();
    } catch (cause) {
      if (cause instanceof OwnlineApiError && cause.code === 'FEEDBACK_STATUS_CONFLICT') {
        setError(L('这条反馈的状态已更新。查看最新状态后重试。', 'This feedback status changed. Review the latest status and try again.'));
        list.reload();
      } else {
        setError(errorText(cause));
      }
    } finally {
      setBusy(false);
    }
  };
  const rewards = list.data?.rewards;
  const reward = async (item: FeedbackItem, points: number) => {
    if (pending || !item.userId) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const who = item.displayName || item.email;
    try {
      const result = await api.rewardFeedback(item.id, points);
      setNotice(L(`已给 ${who} 发放 ${usd(points)} 赠送金。本月还可再奖励 ${usd(result.monthRemainingPoints)}。`,
        `Gave ${who} ${usd(points)} gift balance. ${usd(result.monthRemainingPoints)} left for this user this month.`));
      list.reload();
    } catch (cause) {
      setError(rewardError(cause, who));
      if (cause instanceof OwnlineApiError && cause.code === 'FEEDBACK_ALREADY_REWARDED') list.reload();
    } finally {
      setBusy(false);
    }
  };
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('反馈', 'Feedback')}
      lead={L('用户在 App「我的 → 意见反馈」里发来的内容。看过标「已读」，处理完标「已处理」。有用的反馈可以点 $1 / $3 / $5 奖励赠送金：每条只能奖励一次，每人每月最多 $10。', 'What users send from the app (Me → Feedback). Mark read once seen, done once handled. Reward useful feedback with $1 / $3 / $5 gift balance: once per message, at most $10 per user a month.')} />
    {error ? <Notice tone="bad">{error}</Notice> : null}
    {notice ? <Notice tone="good">{notice}</Notice> : null}
    <div style={{ display: 'flex', gap: 8, margin: '0 0 14px' }}>
      {FILTERS.map(f => <button key={f} type="button" className={`ol-btn ol-btn-sm ${filter === f ? '' : 'ol-btn-ghost'}`} disabled={busy} onClick={() => { if (f !== filter) onFilter(f); }}>
        {f === 'ALL' ? L('全部', 'All') : STATUS[f].label}{f === 'NEW' && list.data ? ` · ${list.data.counts.new}` : f === 'ALL' && list.data ? ` · ${list.data.counts.total}` : ''}
      </button>)}
    </div>
    {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data ? <Panel><SkeletonRows rows={4} /></Panel>
      : !list.data.items.length ? <Panel><Empty icon={MessageSquareText} title={filter === 'NEW' ? L('没有未读反馈', 'No new feedback') : L('还没有反馈', 'No feedback yet')} /></Panel>
      : <Panel pad={false}>
        <table className="ol-table"><thead><tr><th>{L('时间', 'Time')}</th><th>{L('账号', 'Account')}</th><th>{L('内容', 'Message')}</th><th>{L('联系方式', 'Contact')}</th><th>{L('版本 / 机型', 'Version / device')}</th><th>{L('状态', 'Status')}</th><th>{L('奖励', 'Reward')}</th><th /></tr></thead>
          <tbody>{list.data.items.map(item => <tr key={item.id}>
            <td style={{ whiteSpace: 'nowrap' }}>{formatTime(item.createdAt)}</td>
            <td>{item.displayName ? <><b>{item.displayName}</b><br /></> : null}<small>{item.email}</small></td>
            <td style={{ whiteSpace: 'pre-wrap', maxWidth: 420, wordBreak: 'break-word' }}>{item.body}</td>
            <td>{item.contact ?? '—'}</td>
            <td><small>{[item.source === 'APP' ? `App ${item.appVersion ?? ''}`.trim() : L('网页', 'Web'), item.device].filter(Boolean).join(' · ')}</small></td>
            <td><Pill tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Pill></td>
            <td style={{ whiteSpace: 'nowrap' }}><RewardCell item={item} rewards={rewards} disabled={pending} onReward={points => void reward(item, points)} /></td>
            <td style={{ whiteSpace: 'nowrap', textAlign: 'right' }}>
              {item.status === 'NEW' ? <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" disabled={pending} onClick={() => void mark(item, 'READ')}>{L('已读', 'Read')}</button> : null}
              {item.status !== 'DONE' ? <button type="button" className="ol-btn ol-btn-sm" disabled={pending} onClick={() => void mark(item, 'DONE')}>{L('已处理', 'Done')}</button>
                : <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" disabled={pending} onClick={() => void mark(item, 'READ')}>{L('重新打开', 'Reopen')}</button>}
            </td>
          </tr>)}</tbody>
        </table>
      </Panel>}
    {onPrevious || nextCursor ? <div className="oc-pager" style={{ justifyContent: 'center' }}>
      <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" disabled={pending || !onPrevious} onClick={onPrevious}>{L('上一页', 'Previous')}</button>
      <button type="button" className="ol-btn ol-btn-ghost ol-btn-sm" disabled={pending || !nextCursor} onClick={() => { if (nextCursor) onNext(nextCursor); }}>{L('下一页', 'Next')}</button>
    </div> : null}
  </>;
}

type RewardConfig = { enabled: boolean; points: number[]; monthlyCapPoints: number } | undefined;

/** One-click gift balance for useful feedback; the server enforces once per feedback and the monthly cap. */
function RewardCell({ item, rewards, disabled, onReward }: { item: FeedbackItem; rewards: RewardConfig; disabled: boolean; onReward: (points: number) => void }) {
  if (item.reward) {
    const by = item.reward.rewardedBy ? ` · ${item.reward.rewardedBy}` : '';
    return <span title={`${formatTime(item.reward.rewardedAt)}${by}`}><Pill tone="ok">{L(`已奖励 ${usd(item.reward.points)}`, `Rewarded ${usd(item.reward.points)}`)}</Pill></span>;
  }
  if (!rewards) return <small>—</small>;
  const blocked = !item.userId ? L('匿名反馈不能奖励', 'Anonymous feedback cannot be rewarded')
    : !rewards.enabled ? L('奖励未开启（ADMIN_POINTS_GRANT_ENABLED）', 'Rewards are off (ADMIN_POINTS_GRANT_ENABLED)') : null;
  return <span style={{ display: 'inline-flex', gap: 4 }} title={blocked ?? L('发放赠送金（只能消费，不能提现）', 'Give gift balance (spend-only, not withdrawable)')}>
    {rewards.points.map(points => <button key={points} type="button" className="ol-btn ol-btn-ghost ol-btn-sm" disabled={disabled || Boolean(blocked)}
      onClick={() => onReward(points)}>{usd(points)}</button>)}
  </span>;
}

function rewardError(cause: unknown, who: string) {
  if (!(cause instanceof OwnlineApiError)) return errorText(cause);
  const details = (cause.details ?? {}) as { remainingPoints?: number; capPoints?: number; reward?: { points?: number } };
  switch (cause.code) {
    case 'FEEDBACK_ALREADY_REWARDED':
      return L(`这条反馈已经奖励过${details.reward?.points ? ` ${usd(details.reward.points)}` : ''}，不能重复奖励。`, `This feedback was already rewarded${details.reward?.points ? ` ${usd(details.reward.points)}` : ''}; it can't be rewarded twice.`);
    case 'FEEDBACK_REWARD_CAP': {
      const left = details.remainingPoints ?? 0, cap = details.capPoints ?? 1000;
      return left > 0
        ? L(`${who} 本月反馈奖励已接近上限 ${usd(cap)}，最多还能再奖励 ${usd(left)}。`, `${who} is near this month's ${usd(cap)} feedback reward cap; at most ${usd(left)} more.`)
        : L(`${who} 本月反馈奖励已达上限 ${usd(cap)}，下个月才能再奖励。`, `${who} has reached this month's ${usd(cap)} feedback reward cap; try next month.`);
    }
    case 'FEEDBACK_ANONYMOUS': return L('匿名反馈不能奖励', 'Anonymous feedback cannot be rewarded');
    case 'ADMIN_POINTS_GRANT_DISABLED': return L('奖励未开启：需要服务器打开 ADMIN_POINTS_GRANT_ENABLED', 'Rewards are off: the server needs ADMIN_POINTS_GRANT_ENABLED');
    case 'SELF_SERVICE_REQUIRED': case 'SELF_SERVICE_ACCOUNT_REQUIRED': return L('这个账号不是本站账号，不能发放赠送金', 'This is not a site account; gift balance cannot be given');
    case 'ACCOUNT_RESTRICTED': return L('这个账号已被禁用，不能发放赠送金', 'This account is disabled; gift balance cannot be given');
    default: return errorText(cause);
  }
}
