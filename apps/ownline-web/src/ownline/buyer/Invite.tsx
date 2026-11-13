import { useEffect, useState, type CSSProperties } from 'react';
import { Check, Copy, Gift, HandCoins, Link2, Share2, UserPlus, Users } from 'lucide-react';
import { api, OwnlineApiError, type ReferralFriend, type ReferralReward } from '../api';
import { BRAND } from '../brand';
import { inviteLink } from '../invite';
import { Button, ErrorBox, formatTime, useLoad, useTitle } from '../ui';
import { Seal } from '../ink';
import { Empty, Kpi, PageHead, Panel, Pill, SkeletonRows, useAgo, type Tone } from '../console/kit';
import type { BuyerCtx } from './BuyerShell';
import { useCopy } from './parts';

const REWARD: Record<ReferralReward['status'], { label: string; tone: Tone }> = {
  PENDING: { label: '待到账', tone: 'info' }, GRANTED: { label: '已到账', tone: 'ok' }, REVOKED: { label: '已撤销', tone: 'mute' },
};
/** The referral API is not deployed yet when it answers 404; show the "coming soon" page instead of an error. */
const notReady = (error: unknown) => error instanceof OwnlineApiError && (error.status === 404 || error.code === 'NOT_FOUND' || error.code === 'REFERRAL_DISABLED');

export function InvitePage(_: BuyerCtx) {
  useTitle('邀请好友');
  const referral = useLoad(signal => api.referral(signal), [], 60000);
  const r = referral.data;
  const off = notReady(referral.error) || (r && !r.enabled);
  const head = <PageHead eyebrow="邀请" title={<>邀请好友，<em>消费返积分</em></>}
    lead={r?.enabled ? `好友用你的链接注册后，每次消费成功，你都能拿到消费额 ${r.rule.ratePercent}% 的积分。` : '好友用你的链接注册后，每次消费成功，你都能按比例拿到积分返利。'} />;

  if (referral.error && !off) return <>{head}<ErrorBox error={referral.error} onRetry={referral.reload} /></>;
  if (off) return <>{head}<ComingSoon /></>;
  if (!r) return <>{head}<div className="oc-kpis">{[0, 1, 2, 3].map(i => <Kpi key={i} label="…" icon={Users} value={undefined} />)}</div><SkeletonRows rows={6} /></>;

  return <>
    {head}
    <div className="oc-kpis">
      <Kpi label="已邀请" icon={UserPlus} tone="seal" value={r.stats.invited} foot={<span>通过你的链接注册</span>} />
      <Kpi label="已消费的好友" icon={Users} tone="ok" value={r.stats.ordered} foot={<span>{r.stats.invited ? `转化 ${Math.round(r.stats.ordered / r.stats.invited * 100)}%` : '还没有好友下单'}</span>} />
      <Kpi label="累计返利" icon={HandCoins} tone="seal" value={r.stats.earned} suffix="积分" foot={<span>已到账，可直接使用</span>} />
      <Kpi label="待到账" icon={Gift} tone="info" value={r.stats.pending} suffix="积分" foot={<span>{r.rule.settleDays ? `消费 ${r.rule.settleDays} 天后到账` : '消费成功后到账'}</span>} />
    </div>
    <div className="oc-grid">
      <Panel span={7} title="我的邀请码" desc="发给朋友，对方注册时自动绑定，不需要手动填写">{r.code ? <ShareCard code={r.code} rate={r.rule.ratePercent} /> : <Empty icon={Gift} title="邀请码生成中" desc="稍后刷新页面即可看到。" />}</Panel>
      <Panel span={5} title="能拿多少" desc="拖动看看好友消费后你的返利"><Calculator rule={r.rule} /></Panel>
    </div>
    <div className="oc-grid">
      <Panel span={7} title="我邀请的好友" desc="名字已做脱敏处理" pad={false}><Friends /></Panel>
      <Panel span={5} title="返利记录" desc="好友的每一笔消费返利"><Rewards /></Panel>
    </div>
    <Rules rule={r.rule} />
  </>;
}

function ShareCard({ code, rate }: { code: string; rate: number }) {
  const { done, copy } = useCopy();
  const link = inviteLink(code);
  const text = `我在用${BRAND.nameZh}收验证码，美国号码租期内只属于自己，只收不发很安心。用我的链接注册：${link}`;
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  return <div className="ob-invite">
    <div className="ob-invite-code">
      <button type="button" className="ob-code" onClick={() => copy(code)} aria-label={`复制邀请码 ${code}`}>
        {[...code].map((ch, i) => <span key={i} style={{ '--i': i } as CSSProperties}>{ch}</span>)}
        <em>{done === code ? <><Check size={16} aria-hidden="true" />已复制</> : <><Copy size={16} aria-hidden="true" />复制</>}</em>
      </button>
      <Seal chars="返利" size={62} className="ob-invite-seal" />
    </div>
    <div className="ol-input-group ob-invite-link"><span><Link2 size={15} aria-hidden="true" /></span><input className="ol-input" readOnly value={link} aria-label="邀请链接" onFocus={e => e.currentTarget.select()} />
      <button type="button" onClick={() => copy(link)}>{done === link ? '已复制' : '复制链接'}</button></div>
    <div className="ob-invite-text"><p>{text}</p>
      <div className="ol-row"><Button size="sm" variant="ghost" onClick={() => copy(text)}>{done === text ? <><Check size={14} aria-hidden="true" />已复制文案</> : <><Copy size={14} aria-hidden="true" />复制分享文案</>}</Button>
        {canShare && <Button size="sm" onClick={() => void navigator.share({ title: BRAND.title, text, url: link }).catch(() => undefined)}><Share2 size={14} aria-hidden="true" />分享给朋友</Button>}</div></div>
    <p className="ob-small">好友每次消费成功，你得到消费额 {rate}% 的积分。自己邀请自己、退款订单都不计返利。</p>
  </div>;
}

function Calculator({ rule }: { rule: { ratePercent: number; capPerFriend: number | null; rewardDays: number | null } }) {
  const [friends, setFriends] = useState(3);
  const [spend, setSpend] = useState(300);
  const per = Math.floor(spend * rule.ratePercent / 100);
  const monthly = per * friends;
  return <div className="ob-calc">
    <label><span>邀请好友 <b className="oc-num">{friends}</b> 人</span><input type="range" min={1} max={20} value={friends} onChange={e => setFriends(Number(e.target.value))} /></label>
    <label><span>每人每月消费 <b className="oc-num">{spend}</b> 积分</span><input type="range" min={90} max={1500} step={30} value={spend} onChange={e => setSpend(Number(e.target.value))} /></label>
    <div className="ob-calc-out"><small>你每月大约可得</small><b key={monthly}>{monthly}</b><span>积分</span></div>
    <p className="ob-small">{per} 积分 / 人 / 月 · 返利比例 {rule.ratePercent}%{rule.capPerFriend ? ` · 每位好友最多返 ${rule.capPerFriend} 积分` : ''}{rule.rewardDays ? ` · 好友注册后 ${rule.rewardDays} 天内有效` : ''}。仅为估算。</p>
  </div>;
}

function Friends() {
  const [items, setItems] = useState<ReferralFriend[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const first = useLoad(signal => api.referralFriends(null, signal));
  const ago = useAgo();
  useEffect(() => { if (first.data) { setItems(first.data.items); setCursor(first.data.nextCursor); } }, [first.data]);
  const more = async () => { if (!cursor) return; const next = await api.referralFriends(cursor); setItems(c => [...c, ...next.items]); setCursor(next.nextCursor); };
  if (first.error && !first.data) return <div className="oc-panel-body"><ErrorBox error={first.error} onRetry={first.reload} /></div>;
  if (!first.data) return <div className="oc-panel-body"><SkeletonRows /></div>;
  if (!items.length) return <Empty icon={UserPlus} title="还没有邀请到好友" desc="把邀请链接发到群里或朋友圈，好友注册后会出现在这里。" />;
  return <>
    <div className="oc-table-wrap"><table className="ol-table"><thead><tr><th>好友</th><th>注册</th><th>状态</th><th>好友消费</th><th>你的返利</th></tr></thead>
      <tbody>{items.map(f => <tr key={f.id}>
        <td><span className="ob-friend"><i aria-hidden="true">{f.name.slice(0, 1)}</i>{f.name}</span></td>
        <td title={formatTime(f.joinedAt)}>{ago(f.joinedAt)}</td>
        <td>{f.firstOrderAt ? (f.rewardUntil && new Date(f.rewardUntil).getTime() < Date.now() ? <Pill>返利期已过</Pill> : <Pill tone="ok">已消费</Pill>) : <Pill tone="info">未下单</Pill>}</td>
        <td className="oc-num">{f.spentPoints}</td><td className="oc-num" style={{ color: 'var(--ol-seal)' }}>+{f.earnedPoints}</td></tr>)}</tbody></table></div>
    {cursor && <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" onClick={() => void more()}>加载更多</Button></div>}
  </>;
}

function Rewards() {
  const first = useLoad(signal => api.referralRewards(null, signal));
  const ago = useAgo();
  if (first.error && !first.data) return <ErrorBox error={first.error} onRetry={first.reload} />;
  if (!first.data) return <SkeletonRows />;
  if (!first.data.items.length) return <Empty icon={HandCoins} title="还没有返利" desc="好友消费成功后，返利会一笔一笔记在这里。" />;
  return <ol className="ob-timeline">{first.data.items.slice(0, 12).map(x => <li key={x.id} data-tone={REWARD[x.status].tone}>
    <span><b>{x.friend} 消费 {x.orderPoints} 积分</b><small>{x.orderNo} · {ago(x.createdAt)}</small></span>
    <span className="ob-tl-amt"><b>{x.status === 'REVOKED' ? '0' : `+${x.points}`}</b><Pill tone={REWARD[x.status].tone}>{REWARD[x.status].label}</Pill></span></li>)}</ol>;
}

function Rules({ rule }: { rule?: { ratePercent: number; settleDays: number; rewardDays: number | null; capPerFriend: number | null } }) {
  return <Panel title="规则说明">
    <ol className="ob-steps">
      <li><Seal chars="一" size={44} /><b>发出链接</b><p>把你的邀请链接或邀请码发给朋友。朋友打开链接后 30 天内注册，都会算作你邀请的。</p></li>
      <li><Seal chars="二" size={44} tone="hollow" /><b>好友消费</b><p>好友用积分租号、续费或买叠加包，每笔成功的订单都计入返利。</p></li>
      <li><Seal chars="三" size={44} tone="hollow" /><b>积分到账</b><p>{rule ? `你得到消费额 ${rule.ratePercent}% 的积分，${rule.settleDays ? `订单完成 ${rule.settleDays} 天后` : '订单完成后'}自动到账。` : '你按比例得到积分，订单完成后自动到账。'}</p></li>
    </ol>
    <ul className="ob-fine">
      <li>不能邀请自己；同一设备或同一人重复注册的账号不计返利。</li>
      <li>订单失败或积分退回时，对应的返利会撤销；已到账的返利可以直接用来租号。</li>
      {rule?.rewardDays ? <li>每位好友注册后 {rule.rewardDays} 天内的消费计入返利。</li> : null}
      {rule?.capPerFriend ? <li>每位好友最多为你带来 {rule.capPerFriend} 积分返利。</li> : null}
      <li>返利以积分形式发放，不能提现；规则如有调整以页面说明为准。</li>
    </ul>
  </Panel>;
}

function ComingSoon() {
  return <>
    <div className="oc-grid">
      <Panel span={12}>
        <div className="ob-soon">
          <Seal chars="候" size={84} tone="hollow" />
          <div><b>邀请返利即将开放</b><p>开放后，这里会显示你的专属邀请码和邀请链接。好友通过链接注册并消费后，你会按比例拿到积分返利，好友、返利明细都能在这里查到。</p></div>
        </div>
      </Panel>
    </div>
    <Rules />
  </>;
}
