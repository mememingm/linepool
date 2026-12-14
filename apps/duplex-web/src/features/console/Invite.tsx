import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, errorText, isNotOpen } from '../../lib/api';
import { L } from '../../lib/i18n';
import { dateText, usd } from '../../lib/format';
import { CopyButton } from '../../design/CodeCard';
import { ComingSoon, EmptyState, SkeletonRows, Stat } from '../../design/feedback';
import { Label, Notice } from '../../design/primitives';
import { ConsoleShell } from './ConsoleShell';
import { PageHead } from './PageHead';

export function Invite() {
  return <ConsoleShell>{() => <InviteBody />}</ConsoleShell>;
}

function InviteBody() {
  const referral = useQuery({ queryKey: ['referral'], queryFn: ({ signal }) => api.referral(signal), retry: false });
  const open = referral.isSuccess && referral.data.enabled;
  const friends = useQuery({ queryKey: ['referral-friends'], queryFn: ({ signal }) => api.referralFriends(null, signal), enabled: open, retry: false });
  const notOpen = (referral.isError && isNotOpen(referral.error)) || (referral.isSuccess && !referral.data.enabled);
  const rate = referral.data?.rule.ratePercent ?? 10;
  const [spend, setSpend] = useState(2000);
  const link = referral.data?.code ? `${window.location.origin}/?invite=${referral.data.code}` : null;

  return (
    <div className="dx-page dx-console__main">
      <PageHead label={L('邀请好友', 'Invite friends')} title={L('好友消费，你拿返利', 'Friends spend, you earn')}
        description={L('好友用你的链接注册后，每次租号、续租或买短信包成功，你都按比例拿到返利，计入赠送金。', 'When friends sign up with your link, every successful order earns you a share, credited as bonus funds.')} />
      {referral.isPending ? <SkeletonRows rows={2} height={80} /> : null}
      {notOpen ? <ComingSoon>{L('开放后这里会显示你的邀请码和链接，好友和返利明细也都能在这里查到。', 'Once open you’ll find your code, link, friends and rewards here.')}</ComingSoon> : null}
      {referral.isError && !notOpen ? <Notice role="alert">{errorText(referral.error)}</Notice> : null}

      <div className="dx-grid-2">
        <section className="dx-panel">
          <header className="dx-panel__head"><span className="dx-label">{L('我的邀请链接', 'Your link')}</span></header>
          <div className="dx-panel__body">
            <span className="dx-numeral-m" style={{ letterSpacing: '.12em' }}>{referral.data?.code ?? '— — — —'}</span>
            <div className="dx-copyline"><span className="dx-mono">{link ?? L('开放后生成', 'Generated when open')}</span></div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              {link ? <CopyButton text={link} className="dx-btn--primary" label={L('复制链接', 'Copy link')} /> : <button type="button" className="dx-btn dx-btn--primary" disabled>{L('复制链接', 'Copy link')}</button>}
              {link ? <CopyButton text={L(`我在用 Duplex 的美国号码收验证码，用这个链接注册：${link}`, `I use Duplex for a US number. Sign up here: ${link}`)} className="dx-btn--outline" label={L('复制分享文案', 'Copy message')} /> : null}
            </div>
            <span className="dx-muted" style={{ fontSize: 14 }}>{L('朋友打开链接后 30 天内注册，都会算作你邀请的。', 'Friends who sign up within 30 days of opening your link count as yours.')}</span>
          </div>
        </section>

        <section className="dx-panel">
          <header className="dx-panel__head"><span className="dx-label">{L('返利计算', 'Reward estimate')}</span></header>
          <div className="dx-panel__body">
            <label htmlFor="dx-spend">{L(`好友消费 ${usd(spend)}`, `Friend spends ${usd(spend)}`)}</label>
            <input id="dx-spend" type="range" min={500} max={20000} step={500} value={spend} onChange={event => setSpend(Number(event.target.value))} className="dx-range" />
            <span className="dx-stat__value" style={{ color: 'var(--dx-signal)' }}>{usd(Math.floor((spend * rate) / 100), { sign: true })}</span>
            <span className="dx-muted" style={{ fontSize: 14 }}>{L(`按好友实付现金的 ${rate}% 计算${referral.data?.rule.rewardDays ? `，好友注册后 ${referral.data.rule.rewardDays} 天内的消费计入` : ''}。返利计入赠送金，不能提现。`, `${rate}% of what friends pay in cash. Rewards are bonus funds and cannot be withdrawn.`)}</span>
          </div>
        </section>
      </div>

      <div className="dx-grid-3">
        <Stat label={L('已邀请', 'Invited')} value={referral.data?.stats.invited ?? '—'} />
        <Stat label={L('已到账', 'Earned')} value={referral.data ? usd(referral.data.stats.earned) : '—'} note={L('赠送金', 'bonus')} />
        {referral.data?.stats.pending ? <Stat label={L('待到账', 'Pending')} value={usd(referral.data.stats.pending)} note={referral.data.rule.settleDays ? L(`订单完成 ${referral.data.rule.settleDays} 天后到账`, `Paid ${referral.data.rule.settleDays} days after the order`) : L('订单完成后立即到账', 'Paid when the order completes')} /> : null}
      </div>

      <section className="dx-panel">
        <header className="dx-panel__head"><span className="dx-label">{L('我邀请的好友', 'Your friends')}</span></header>
        {open && friends.data?.items.length ? (
          <ul className="dx-rows">
            {friends.data.items.map(friend => (
              <li key={friend.id} className="dx-row">
                <span className="dx-row__main"><span className="dx-row__title">{friend.name}</span><span className="dx-row__sub">{L(`${dateText(friend.joinedAt)} 加入`, `Joined ${dateText(friend.joinedAt)}`)}</span></span>
                <span className="dx-row__end"><Label>{L('带来', 'Earned')}</Label><strong className="dx-mono">{usd(friend.earnedPoints, { sign: true })}</strong></span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="dx-panel__body"><EmptyState title={L('还没有好友加入', 'No friends yet')}>{L('把链接发到群里或朋友圈，好友注册后会出现在这里。名字会做脱敏处理。', 'Share your link; friends appear here once they sign up, with names masked.')}</EmptyState></div>
        )}
      </section>
    </div>
  );
}
