import { useState, type CSSProperties } from 'react';
import { Check, Copy, Gift, HandCoins, Link2, Share2, UserPlus, Users } from 'lucide-react';
import { api, OwnlineApiError, type ReferralReward } from '../api';
import { BRAND } from '../brand';
import { inviteLink } from '../invite';
import { Button, ErrorBox, formatTime, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { Empty, Kpi, PageHead, Panel, Pill, SkeletonRows, useAgo, type Tone } from '../console/kit';
import type { BuyerCtx } from './BuyerShell';
import { useCopy, useCursorPages } from './parts';
import { L } from '../i18n';
import { useSiteBrand } from '../site';
import { usd } from '../money';
import { track } from '../analytics';

const REWARD: Record<ReferralReward['status'], { label: string; tone: Tone }> = {
  PENDING: { label: L('待到账', 'Pending'), tone: 'info' }, GRANTED: { label: L('已到账', 'Credited'), tone: 'ok' }, REVOKED: { label: L('已撤销', 'Revoked'), tone: 'mute' },
};
/** The referral API is not deployed yet when it answers 404; show the "coming soon" page instead of an error. */
const notReady = (error: unknown) => error instanceof OwnlineApiError && (error.status === 404 || error.code === 'NOT_FOUND' || error.code === 'REFERRAL_DISABLED');

export function InvitePage(_: BuyerCtx) {
  useTitle(L('邀请好友', 'Invite friends'));
  const brand = useSiteBrand();
  const referral = useLoad(signal => api.referral(signal), [], 60000);
  const r = referral.data;
  const off = notReady(referral.error) || (r && !r.enabled);
  const head = <PageHead eyebrow={L('邀请', 'Referral')} title={<>{L('邀请好友，', 'Invite friends, ')}<em>{L('消费返现金', 'earn cash back')}</em></>}
    lead={r?.enabled ? L(`好友用你的链接注册后，每次消费成功，你都能拿到实付金额 ${r.rule.ratePercent}% 的返利，计入赠送金。`, `When friends sign up with your link, you get ${r.rule.ratePercent}% of every successful purchase they pay for, as bonus balance.`) : L('好友用你的链接注册后，每次消费成功，你都能按比例拿到返利。', 'When friends sign up with your link, you earn a share of every purchase.')} />;

  if (referral.error && !off) return <>{head}<ErrorBox error={referral.error} onRetry={referral.reload} /></>;
  if (off) return <>{head}<ComingSoon /></>;
  if (!r) return <>{head}<div className="oc-kpis">{[0, 1, 2, 3].map(i => <Kpi key={i} label="…" icon={Users} value={undefined} />)}</div><SkeletonRows rows={6} /></>;

  return <>
    {head}
    <div className="oc-kpis">
      <Kpi label={L('已邀请', 'Invited')} icon={UserPlus} tone="seal" value={r.stats.invited} foot={<span>{L('通过你的链接注册', 'Signed up via your link')}</span>} />
      <Kpi label={L('已消费的好友', 'Friends who bought')} icon={Users} tone="ok" value={r.stats.ordered} foot={<span>{r.stats.invited ? L(`转化 ${Math.round(r.stats.ordered / r.stats.invited * 100)}%`, `${Math.round(r.stats.ordered / r.stats.invited * 100)}% converted`) : L('还没有好友下单', 'No friend has ordered yet')}</span>} />
      <Kpi label={L('累计返利', 'Earned')} icon={HandCoins} tone="seal" money value={r.stats.earned} foot={<span>{r.rule.settleDays ? L('已到账，可直接使用', 'Credited and ready to use') : L('好友下单即到账，可直接使用', 'Credited instantly, ready to use')}</span>} />
      {(r.rule.settleDays > 0 || r.stats.pending > 0) && <Kpi label={L('待到账', 'Pending')} icon={Gift} tone="info" money value={r.stats.pending} foot={<span>{r.rule.settleDays ? L(`消费 ${r.rule.settleDays} 天后到账`, `Credited ${r.rule.settleDays} days after purchase`) : L('消费成功后到账', 'Credited after purchase')}</span>} />}
    </div>
    <div className="oc-grid">
      <Panel span={7} title={L('我的邀请码', 'My invite code')} desc={L('发给朋友，对方注册时自动绑定，不需要手动填写', 'Share it — friends are linked automatically when they sign up')}>{r.code ? <ShareCard code={r.code} rate={r.rule.ratePercent} name={brand.isShop ? brand.name : BRAND.nameZh} title={brand.isShop ? brand.title : BRAND.title} /> : <Empty icon={Gift} title={L('邀请码生成中', 'Generating your code')} desc={L('稍后刷新页面即可看到。', 'Refresh in a moment to see it.')} />}</Panel>
      <Panel span={5} title={L('能拿多少', 'How much can I earn')} desc={L('拖动看看好友消费后你的返利', 'Drag to see what you\'d earn')}><Calculator rule={r.rule} /></Panel>
    </div>
    <div className="oc-grid">
      <Panel span={7} title={L('我邀请的好友', 'My friends')} desc={L('名字已做脱敏处理', 'Names are masked')} pad={false}><Friends /></Panel>
      <Panel span={5} title={L('返利记录', 'Rewards')} desc={L('好友的每一笔消费返利', 'A reward for each friend purchase')}><Rewards /></Panel>
    </div>
    <Rules rule={r.rule} />
  </>;
}

function ShareCard({ code, rate, name, title }: { code: string; rate: number; name: string; title: string }) {
  const { done, copy } = useCopy();
  const copyInvite = (value: string) => { copy(value); track('invite_share', {}); };
  const link = inviteLink(code);
  const text = L(`我在用${name}收验证码，美国号码租期内只属于自己，只收不发很安心。用我的链接注册：${link}`, `I use ${name} to receive verification codes — a US number that's mine alone for the whole rental, receive-only. Sign up with my link: ${link}`);
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  return <div className="ob-invite">
    <div className="ob-invite-code">
      <button type="button" className="ob-code" onClick={() => copyInvite(code)} aria-label={L(`复制邀请码 ${code}`, `Copy invite code ${code}`)}>
        {[...code].map((ch, i) => <span key={i} style={{ '--i': i } as CSSProperties}>{ch}</span>)}
        <em>{done === code ? <><Check size={16} aria-hidden="true" />{L('已复制', 'Copied')}</> : <><Copy size={16} aria-hidden="true" />{L('复制', 'Copy')}</>}</em>
      </button>
      <Seal chars="返利" size={62} className="ob-invite-seal" />
    </div>
    <div className="ol-input-group ob-invite-link"><span><Link2 size={15} aria-hidden="true" /></span><input className="ol-input" readOnly value={link} aria-label={L('邀请链接', 'Invite link')} onFocus={e => e.currentTarget.select()} />
      <button type="button" onClick={() => copyInvite(link)}>{done === link ? L('已复制', 'Copied') : L('复制链接', 'Copy link')}</button></div>
    <div className="ob-invite-text"><p>{text}</p>
      <div className="ol-row"><Button size="sm" variant="ghost" onClick={() => copyInvite(text)}>{done === text ? <><Check size={14} aria-hidden="true" />{L('已复制文案', 'Copied')}</> : <><Copy size={14} aria-hidden="true" />{L('复制分享文案', 'Copy message')}</>}</Button>
        {canShare && <Button size="sm" onClick={() => { track('invite_share', {}); void navigator.share({ title, text, url: link }).catch(() => undefined); }}><Share2 size={14} aria-hidden="true" />{L('分享给朋友', 'Share')}</Button>}</div></div>
    <p className="ob-small">{L('好友每次消费成功，你得到消费额', 'Each time a friend\'s purchase succeeds, you get')} {rate}{L('% 的返利。自己邀请自己、退款订单都不计返利。', '% of it back. Self-invites and refunded orders don\'t count.')}</p>
  </div>;
}

function Calculator({ rule }: { rule: { ratePercent: number; capPerFriend: number | null; rewardDays: number | null } }) {
  const [friends, setFriends] = useState(3);
  const [spend, setSpend] = useState(699);
  const per = Math.floor(spend * rule.ratePercent / 100);
  const monthly = per * friends;
  return <div className="ob-calc">
    <label><span>{L(<>邀请好友 <b className="oc-num">{friends}</b> 人</>, <>Invite <b className="oc-num">{friends}</b> friends</>)}</span><input type="range" min={1} max={20} value={friends} onChange={e => setFriends(Number(e.target.value))} /></label>
    <label><span>{L(<>每人每月消费 <b className="oc-num">{usd(spend)}</b></>, <>Each spends <b className="oc-num">{usd(spend)}</b> / month</>)}</span><input type="range" min={499} max={6599} step={100} value={spend} onChange={e => setSpend(Number(e.target.value))} /></label>
    <div className="ob-calc-out"><small>{L('你每月大约可得', 'You\'d earn about')}</small><b key={monthly}>{usd(monthly)}</b><span>{L('赠送金', 'bonus')}</span></div>
    <p className="ob-small">{L(<>{usd(per)} / 人 / 月 · 返利比例 {rule.ratePercent}%{rule.capPerFriend ? ` · 每位好友最多返 ${usd(rule.capPerFriend)}` : ''}{rule.rewardDays ? ` · 好友注册后 ${rule.rewardDays} 天内有效` : ''}。仅为估算。</>, <>{usd(per)} / friend / month · {rule.ratePercent}% rate{rule.capPerFriend ? ` · up to ${usd(rule.capPerFriend)} per friend` : ''}{rule.rewardDays ? ` · valid for ${rule.rewardDays} days after sign-up` : ''}. Estimate only.</>)}</p>
  </div>;
}

function Friends() {
  const first = useLoad(signal => api.referralFriends(null, signal));
  const list = useCursorPages(first.data, (cursor, signal) => api.referralFriends(cursor, signal));
  const items = list.items;
  const ago = useAgo();
  if (first.error && !first.data) return <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div>;
  if (!first.data) return <div className="oc-panel-body"><SkeletonRows /></div>;
  if (!items.length) return <Empty icon={UserPlus} title={L('还没有邀请到好友', 'No friends invited yet')} desc={L('把邀请链接发到群里或朋友圈，好友注册后会出现在这里。', 'Share your link in group chats or on social media — friends appear here once they sign up.')} />;
  return <>
    <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>{L('好友', 'Friend')}</th><th>{L('注册', 'Joined')}</th><th>{L('状态', 'Status')}</th><th>{L('好友消费', 'Friend\'s spending')}</th><th>{L('你的返利', 'Your reward')}</th></tr></thead>
      <tbody>{items.map(f => <tr key={f.id}>
        <td><span className="ob-friend"><i aria-hidden="true">{f.name.slice(0, 1)}</i>{f.name}</span></td>
        <td title={formatTime(f.joinedAt)}>{ago(f.joinedAt)}</td>
        <td>{f.firstOrderAt ? (f.rewardUntil && new Date(f.rewardUntil).getTime() < Date.now() ? <Pill>{L('返利期已过', 'Reward period ended')}</Pill> : <Pill tone="ok">{L('已消费', 'Purchased')}</Pill>) : <Pill tone="info">{L('未下单', 'No orders')}</Pill>}</td>
        <td className="oc-num">{usd(f.spentPoints)}</td><td className="oc-num" style={{ color: 'var(--ol-seal)' }}>{usd(f.earnedPoints, { sign: true })}</td></tr>)}</tbody></table></div>
    {list.moreError !== undefined && <div className="oc-panel-body"><ErrorBox error={list.moreError} onRetry={() => void list.loadMore()} /></div>}
    {list.hasMore && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={list.loadingMore} onClick={() => void list.loadMore()}>{list.loadingMore ? L('正在读取…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
  </>;
}

function Rewards() {
  const first = useLoad(signal => api.referralRewards(null, signal));
  const list = useCursorPages(first.data, (cursor, signal) => api.referralRewards(cursor, signal));
  const ago = useAgo();
  if (first.error && !first.data) return <ErrorBox error={first.error} onRetry={first.reload} />;
  if (!first.data) return <SkeletonRows />;
  if (!list.items.length) return <Empty icon={HandCoins} title={L('还没有返利', 'No rewards yet')} desc={L('好友消费成功后，返利会一笔一笔记在这里。', 'Each reward is listed here after a friend\'s purchase succeeds.')} />;
  return <>
    <ol className="ob-timeline">{list.items.map(x => <li key={x.id} data-tone={REWARD[x.status].tone}>
      <span><b>{x.friend} {L('消费', 'spent')} {usd(x.orderPoints)}</b><small>{x.orderNo} · {ago(x.createdAt)}</small></span>
      <span className="ob-tl-amt"><b>{x.status === 'REVOKED' ? usd(0) : usd(x.points, { sign: true })}</b><Pill tone={REWARD[x.status].tone}>{REWARD[x.status].label}</Pill></span></li>)}</ol>
    {list.moreError !== undefined && <div style={{ marginTop: 10 }}><ErrorBox error={list.moreError} onRetry={() => void list.loadMore()} /></div>}
    {list.hasMore && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={list.loadingMore} onClick={() => void list.loadMore()}>{list.loadingMore ? L('正在读取…', 'Loading…') : L('加载更多', 'Load more')}</Button></div>}
  </>;
}

function Rules({ rule }: { rule?: { ratePercent: number; settleDays: number; rewardDays: number | null; capPerFriend: number | null } }) {
  return <Panel title={L('规则说明', 'Rules')}>
    <ol className="ob-steps">
      <li><Seal chars="一" size={44} /><b>{L('发出链接', 'Share your link')}</b><p>{L('把你的邀请链接或邀请码发给朋友。朋友打开链接后 30 天内注册，都会算作你邀请的。', 'Send your link or code to friends. Anyone who signs up within 30 days of opening it counts as yours.')}</p></li>
      <li><Seal chars="二" size={44} tone="hollow" /><b>{L('好友消费', 'Friend\'s spending')}</b><p>{L('好友租号、续费或保号，每笔成功的订单都计入返利；好友用赠送金支付的部分不计。', 'Friends rent, renew or hold numbers — every successful order counts, except the part they pay with bonus balance.')}</p></li>
      <li><Seal chars="三" size={44} tone="hollow" /><b>{L('返利到账', 'Reward credited')}</b><p>{rule ? L(`你得到实付金额 ${rule.ratePercent}% 的赠送金，${rule.settleDays ? `订单完成 ${rule.settleDays} 天后自动到账` : '订单完成后立即到账'}。`, `You get ${rule.ratePercent}% of what they paid as bonus balance, credited ${rule.settleDays ? `${rule.settleDays} days after the order completes` : 'as soon as the order completes'}.`) : L('你按比例得到赠送金，订单完成后自动到账。', 'You get a share as bonus balance, credited after the order completes.')}</p></li>
    </ol>
    <ul className="ob-fine">
      <li>{L('不能邀请自己；只返一级，好友再邀请的人不算你的；已经下过单的老账号不能再绑定。', 'You can\'t invite yourself. One level only — people your friends invite don\'t count for you. Accounts that have already ordered can\'t be linked.')}</li>
      <li>{L('订单失败或退回时，对应的返利会撤销；已到账的返利计入赠送金，下单时先扣赠送金。', 'If an order fails or is refunded, its reward is revoked. Credited rewards are bonus balance and are spent first.')}</li>
      {rule?.rewardDays ? <li>{L('每位好友注册后', 'Spending within')} {rule.rewardDays} {L('天内的消费计入返利。', 'days of each friend\'s sign-up counts.')}</li> : null}
      {rule?.capPerFriend ? <li>{L('每位好友最多为你带来', 'Each friend can earn you up to')} {usd(rule.capPerFriend)}{L(' 返利。', '.')}</li> : null}
      <li>{L('返利只能在本站消费，不能提现；规则如有调整以页面说明为准。', 'Rewards can only be spent here and can\'t be withdrawn. If the rules change, this page is authoritative.')}</li>
    </ul>
  </Panel>;
}

function ComingSoon() {
  return <>
    <div className="oc-grid">
      <Panel span={12}>
        <div className="ob-soon">
          <Seal chars="候" size={84} tone="hollow" />
          <div><b>{L('邀请返利即将开放', 'Referral rewards are coming soon')}</b><p>{L('开放后，这里会显示你的专属邀请码和邀请链接。好友通过链接注册并消费后，你会按比例拿到返利，好友、返利明细都能在这里查到。', 'Once it opens, your invite code and link will appear here. When friends sign up through your link and buy, you earn a share — with friends and rewards listed here.')}</p></div>
        </div>
      </Panel>
    </div>
    <Rules />
  </>;
}
