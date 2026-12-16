import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight, Ban, CheckCircle2, Coins, KeyRound, Layers, RefreshCw, Send, Shuffle, Smartphone, UserPlus, Users, Wallet, XCircle,
} from 'lucide-react';
import type {
  DuplexCapabilityCode,
  DuplexTeamEntitlementQuote,
  DuplexTeamMember,
} from '@linepool/contracts/ownline';
import { api, errorText, idempotencyKey } from '../api';
import { L } from '../i18n';
import { usd } from '../money';
import { Button, CopyButton, ErrorBox, Field, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Dot, Empty, Kpi, PageHead, Panel, Pill, SkeletonRows, type Tone } from '../console/kit';
import { RechargePanel } from '../payment/RechargePanel';

export const TEAM_TIER_META: Record<DuplexCapabilityCode, { label: string; desc: string; tone: Tone }> = {
  RECEIVE: { label: L('收件档', 'Inbox'), desc: L('云端消息接收与转发', 'Inbound SMS & forwarding'), tone: 'mute' },
  SEND: { label: L('双向群发', 'Two-way SMS'), desc: L('收发短信 + 云端群发队列', 'Two-way SMS + cloud broadcast'), tone: 'seal' },
  MMS: { label: L('彩信图文', 'MMS'), desc: L('含双向短信 + 彩信图文（需 PC 支持彩信）', 'Includes SEND + picture MMS (requires PC MMS)'), tone: 'info' },
  MMS_VOICE: { label: L('彩信+语音消息', 'MMS + Audio'), desc: L('含彩信 + 录音/视频彩信（需 PC 支持彩信）', 'Includes MMS + audio/video (requires PC MMS)'), tone: 'info' },
  VOICE: { label: L('全能含通话', 'Full + Voice'), desc: L('含以上全部 + SIP 语音通话（需 PC 支持语音）', 'All features + SIP voice (requires PC Voice)'), tone: 'ok' },
};

const TIER_ORDER: DuplexCapabilityCode[] = ['RECEIVE', 'SEND', 'MMS', 'MMS_VOICE', 'VOICE'];

function randomPassword(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => chars[b % chars.length]).join('');
}

// ---------------------------------------------------------------- /agent/team 团队员工与快捷派号
export function AgentTeamMembersPage() {
  useTitle(L('团队员工', 'Team members'));
  const overview = useLoad(signal => api.duplexTeamOverview(signal), [], 30000);
  const membersLoad = useLoad(signal => api.duplexTeamMembers(signal), [], 20000);
  const [creating, setCreating] = useState<{ presetSelf?: boolean } | null>(null);
  const [createdBanner, setCreatedBanner] = useState<{ loginId: string; password: string; displayName: string } | null>(null);
  const [editing, setEditing] = useState<DuplexTeamMember | null>(null);
  const [randomAssignFor, setRandomAssignFor] = useState<DuplexTeamMember | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reloadAll = () => { overview.reload(); membersLoad.reload(); };
  const o = overview.data;
  const members = membersLoad.data ?? [];

  return <>
    <PageHead
      eyebrow={L('团队与权限', 'Team & workspace')}
      title={L('员工与工号', 'Staff accounts')}
      lead={L('为团队成员创建 NoonPing App 登录工号，成员下载官方 App 即可直接登录并使用分配到的号码收发与群发（员工端无商城与充值入口）。', 'Create NoonPing App login IDs for your staff. Staff sign in directly on the official NoonPing App to use assigned lines — no store or billing shown.')}
      actions={<>
        <Button variant="ghost" onClick={reloadAll}><RefreshCw size={15} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>
        <Button variant="ghost" disabled={o?.enabled === false} onClick={() => setCreating({ presetSelf: true })}>
          <Smartphone size={15} aria-hidden="true" />{L('建我的自用 App 号', 'Create self-use App account')}
        </Button>
        <Button disabled={o?.enabled === false} onClick={() => setCreating({})}>
          <UserPlus size={15} aria-hidden="true" />{L('新建员工账号', 'New staff account')}
        </Button>
      </>}
    />

    {o && !o.enabled && (
      <Notice tone="bad">{L('当前团队工作区已被平台暂停，所有员工账号无法登录或群发，请联系平台管理员恢复。', 'Your team workspace is currently suspended by platform administration.')}</Notice>
    )}
    {createdBanner && (
      <Notice tone="good">
        <div className="ol-row" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
          <span>
            {L('员工账号已创建，请复制发给员工在 NoonPing App 登录：', 'Staff account created — share these credentials for NoonPing App sign-in: ')}
            <b className="oc-mono">{createdBanner.loginId}</b> / <b className="oc-mono">{createdBanner.password}</b>
          </span>
          <div className="ol-row" style={{ gap: 6 }}>
            <CopyButton
              text={`NoonPing App 下载：${typeof window !== 'undefined' ? window.location.origin : 'https://noonping.com'}/get\n登录账号：${createdBanner.loginId}\n初始密码：${createdBanner.password}`}
              label={L('复制下载链接与账号密码', 'Copy app link & credentials')}
            />
            <Button size="sm" variant="quiet" onClick={() => setCreatedBanner(null)}>{L('知道了', 'Dismiss')}</Button>
          </div>
        </div>
      </Notice>
    )}
    {notice && <Notice tone="good">{notice}</Notice>}

    <div className="oc-kpis">
      <Kpi label={L('启用中员工', 'Active staff')} icon={Users} tone="seal"
        value={o?.activeMemberCount}
        foot={o ? <span>{L(`总 ${o.memberCount} 人 · 上限 ${o.maxMembers}`, `${o.memberCount} total · limit ${o.maxMembers}`)}</span> : undefined} />
      <Kpi label={L('已派发号码', 'Assigned numbers')} icon={Smartphone} tone="ok"
        value={o?.assignedNumbers}
        href="/agent/inventory"
        foot={o ? <span>{L(`总池 ${o.totalNumbers} · 未派 ${o.unassignedNumbers} · 限 ${o.maxAssignedNumbers}`, `Pool ${o.totalNumbers} · free ${o.unassignedNumbers}`)}</span> : undefined} />
      <Kpi label={L('已购发信权限号码', 'Numbers with paid tier')} icon={Layers} tone="info"
        value={o?.entitledNumbers}
        href="/agent/inventory"
        foot={<span>{L('权限跟号走，换员工不浪费', 'Follows number across reassignments')}</span>} />
      <Kpi label={L('团队结算账户', 'Team billing')} icon={Wallet} tone="warn" money
        value={o?.walletPoints}
        href="/agent/wallet"
        foot={<span>{L('用于批量购买号码功能档位', 'Used for batch capability purchases')}</span>} />
    </div>

    <Panel
      title={L('员工列表', 'Staff accounts')}
      desc={L('员工停用后立刻踢下线并暂停运行中的群发任务；号码收回后已购功能档位保留在号码上，可立刻改派给他人。', 'Disabling a member immediately ends sessions and pauses running batch jobs; revoked numbers retain their paid capability tier.')}
      action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/agent/inventory">{L('前往号池勾选派号', 'Assign from inventory')}</a>}
    >
      {membersLoad.error ? <ErrorBox error={membersLoad.error} onRetry={membersLoad.reload} />
        : !membersLoad.data ? <SkeletonRows rows={4} />
          : !members.length ? <Empty icon={Users} title={L('还没有员工账号', 'No staff accounts yet')}
            desc={L('先创建一个员工账号，再把 PinClode 号码分给 TA，员工装上 NoonPing App 登录就能直接群发。', 'Create a staff account first, assign PinClode numbers, and they can broadcast immediately in the NoonPing App.')}
            action={<Button size="sm" disabled={o?.enabled === false} onClick={() => setCreating({})}><UserPlus size={14} aria-hidden="true" />{L('新建第一个员工', 'Create first member')}</Button>} />
            : <div className="oc-table-wrap"><table className="ol-table">
              <thead><tr>
                <th>{L('员工姓名 / 备注', 'Name / Label')}</th>
                <th>{L('App 登录账号', 'App login ID')}</th>
                <th>{L('状态', 'Status')}</th>
                <th>{L('已分配号码', 'Assigned numbers')}</th>
                <th>{L('今日发信', 'Sent today')}</th>
                <th>{L('创建时间', 'Created')}</th>
                <th />
              </tr></thead>
              <tbody>{members.map(m => (
                <tr key={m.userId}>
                  <td>
                    <span className="oc-cell-main">{m.displayName}</span>
                    {m.label && <span className="oc-cell-sub">{m.label}</span>}
                  </td>
                  <td className="oc-mono">
                    <div className="ol-row" style={{ gap: 6 }}>
                      <span>{m.email}</span>
                      <CopyButton text={m.email} label={L('复制', 'Copy')} />
                    </div>
                  </td>
                  <td><Dot tone={m.status === 'ACTIVE' ? 'ok' : 'bad'}>{m.status === 'ACTIVE' ? L('启用中', 'Active') : L('已停用', 'Disabled')}</Dot></td>
                  <td className="oc-mono">
                    <a href={`/agent/inventory?memberUserId=${m.userId}`}><b>{m.assignedCount}</b> {L('个', '')}</a>
                  </td>
                  <td className="oc-mono">
                    <a href={`/agent/messages?tab=outbound&memberUserId=${m.userId}`}>{m.outboundToday} {L('条', '')}</a>
                  </td>
                  <td className="ol-muted" style={{ whiteSpace: 'nowrap' }}>{formatTime(m.createdAt).slice(0, 16)}</td>
                  <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div className="ol-row" style={{ justifyContent: 'flex-end', gap: 6 }}>
                      <Button size="sm" variant="ghost" disabled={m.status !== 'ACTIVE' || o?.enabled === false} onClick={() => setRandomAssignFor(m)}>
                        <Shuffle size={13} aria-hidden="true" />{L('随机派号', 'Assign')}
                      </Button>
                      <Button size="sm" variant="quiet" onClick={() => setEditing(m)}>{L('管理', 'Manage')}</Button>
                    </div>
                  </td>
                </tr>
              ))}</tbody>
            </table></div>}
    </Panel>

    {creating && (
      <CreateMemberModal
        presetSelf={creating.presetSelf}
        onClose={() => setCreating(null)}
        onCreated={(member, password) => {
          setCreating(null);
          setCreatedBanner({ loginId: member.email, password, displayName: member.displayName });
          reloadAll();
        }}
      />
    )}

    {editing && (
      <EditMemberModal
        member={editing}
        onClose={() => setEditing(null)}
        onSaved={msg => { setEditing(null); setNotice(msg); reloadAll(); }}
      />
    )}

    {randomAssignFor && (
      <RandomAssignModal
        member={randomAssignFor}
        onClose={() => setRandomAssignFor(null)}
        onDone={msg => { setRandomAssignFor(null); setNotice(msg); reloadAll(); }}
      />
    )}
  </>;
}

function CreateMemberModal({ presetSelf, onClose, onCreated }: {
  presetSelf?: boolean;
  onClose: () => void;
  onCreated: (member: DuplexTeamMember, rawPassword: string) => void;
}) {
  const [loginId, setLoginId] = useState(presetSelf ? `boss_${Math.floor(1000 + Math.random() * 9000)}` : '');
  const [displayName, setDisplayName] = useState(presetSelf ? L('老板自用', 'Owner self-use') : '');
  const [label, setLabel] = useState(presetSelf ? L('管理员自用工作号', 'Owner App account') : '');
  const [password, setPassword] = useState(randomPassword);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const created = await api.duplexCreateTeamMember({
        loginId: loginId.trim().toLowerCase(),
        displayName: displayName.trim(),
        password,
        label: label.trim() || undefined,
      });
      onCreated(created, password);
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={presetSelf ? L('创建老板自用 App 账号', 'Create owner self-use App account') : L('新建员工账号', 'Create staff account')}
      desc={L('支持普通工号（如 sales01）或邮箱格式；员工直接在官方 NoonPing App 输入即可登录。', 'Supports plain usernames (e.g. sales01) or emails for direct NoonPing App sign-in.')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || loginId.trim().length < 3 || !displayName.trim() || password.length < 8} onClick={() => void submit()}>
          {busy ? L('创建中…', 'Creating…') : L('确认创建', 'Create')}
        </Button>
      </>}
    >
      <div className="ol-stack">
        {Boolean(error) && <ErrorBox error={error} />}
        <Field label={L('登录账号（用户名或邮箱）', 'Login ID (username or email)')}>
          <input className="ol-input" value={loginId} onChange={e => setLoginId(e.target.value)} placeholder="sales01" autoFocus />
        </Field>
        <Field label={L('员工姓名 / 显示名', 'Display name')}>
          <input className="ol-input" value={displayName} onChange={e => setDisplayName(e.target.value)} placeholder={L('例如：张三', 'e.g. Alex')} />
        </Field>
        <Field label={L('初始密码（至少 8 位）', 'Initial password (8+ chars)')}>
          <div className="ol-row" style={{ gap: 8 }}>
            <input className="ol-input oc-mono" style={{ flex: 1 }} value={password} onChange={e => setPassword(e.target.value)} />
            <Button size="sm" variant="ghost" onClick={() => setPassword(randomPassword())}>{L('随机生成', 'Generate')}</Button>
          </div>
        </Field>
        <Field label={L('备注 / 分组（选填）', 'Label / group (optional)')}>
          <input className="ol-input" value={label} onChange={e => setLabel(e.target.value)} placeholder={L('例如：美西营销一组', 'e.g. West Coast group')} />
        </Field>
      </div>
    </Modal>
  );
}

function EditMemberModal({ member, onClose, onSaved }: {
  member: DuplexTeamMember;
  onClose: () => void;
  onSaved: (notice: string) => void;
}) {
  const [displayName, setDisplayName] = useState(member.displayName);
  const [label, setLabel] = useState(member.label ?? '');
  const [password, setPassword] = useState('');
  const [status, setStatus] = useState<'ACTIVE' | 'DISABLED'>(member.status);
  const [revokeNumbers, setRevokeNumbers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      await api.duplexUpdateTeamMember(member.userId, {
        displayName: displayName.trim(),
        label: label.trim() || null,
        status,
        ...(password ? { password } : {}),
        ...(status === 'DISABLED' && revokeNumbers ? { revokeNumbers: true } : {}),
      });
      onSaved(status === 'DISABLED' && revokeNumbers
        ? L(`已停用 ${displayName} 并收回其名下号码。`, `Disabled ${displayName} and revoked numbers.`)
        : L(`已保存 ${displayName} 的账号设置。`, `Updated ${displayName}.`));
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={L(`管理员工 · ${member.displayName}`, `Manage · ${member.displayName}`)}
      desc={`${member.email} · ${member.publicNo}`}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || !displayName.trim() || (Boolean(password) && password.length < 8)} onClick={() => void submit()}>
          {busy ? L('保存中…', 'Saving…') : L('保存修改', 'Save')}
        </Button>
      </>}
    >
      <div className="ol-stack">
        {Boolean(error) && <ErrorBox error={error} />}
        <Field label={L('显示名', 'Display name')}>
          <input className="ol-input" value={displayName} onChange={e => setDisplayName(e.target.value)} />
        </Field>
        <Field label={L('备注 / 分组', 'Label')}>
          <input className="ol-input" value={label} onChange={e => setLabel(e.target.value)} />
        </Field>
        <Field label={L('重置密码（留空则不改，改密会强制踢下线）', 'Reset password (optional, signs out active sessions)')}>
          <div className="ol-row" style={{ gap: 8 }}>
            <input className="ol-input oc-mono" style={{ flex: 1 }} value={password} onChange={e => setPassword(e.target.value)} placeholder={L('输入新密码（至少 8 位）', 'New password (8+ chars)')} />
            <Button size="sm" variant="ghost" onClick={() => setPassword(randomPassword())}><KeyRound size={13} aria-hidden="true" />{L('随机', 'Random')}</Button>
          </div>
        </Field>
        <Field label={L('账号状态', 'Status')}>
          <select className="ol-input" value={status} onChange={e => setStatus(e.target.value as 'ACTIVE' | 'DISABLED')}>
            <option value="ACTIVE">{L('启用（允许登录 App 群发）', 'Active (can sign in & send)')}</option>
            <option value="DISABLED">{L('停用（立刻踢下线并暂停群发）', 'Disabled (kick out & pause jobs)')}</option>
          </select>
        </Field>
        {status === 'DISABLED' && member.assignedCount > 0 && (
          <label className="ol-row" style={{ gap: 8, cursor: 'pointer', fontSize: 13 }}>
            <input type="checkbox" checked={revokeNumbers} onChange={e => setRevokeNumbers(e.target.checked)} />
            <span>{L(`同时收回 TA 名下的 ${member.assignedCount} 个号码（已购功能档位保留在号码上）`, `Also revoke all ${member.assignedCount} assigned numbers (paid tiers stay on the numbers)`)}</span>
          </label>
        )}
      </div>
    </Modal>
  );
}

export function RandomAssignModal({ member, members, onClose, onDone }: {
  member?: DuplexTeamMember;
  members?: DuplexTeamMember[];
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const activeMembers = (members ?? (member ? [member] : [])).filter(m => m.status === 'ACTIVE');
  const [targetUserId, setTargetUserId] = useState(member?.userId ?? activeMembers[0]?.userId ?? '');
  const [count, setCount] = useState(50);
  const [area, setArea] = useState('');
  const [minCapability, setMinCapability] = useState<DuplexCapabilityCode | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    setBusy(true); setError(null);
    try {
      const res = await api.duplexAssignNumbers({
        memberUserId: targetUserId,
        randomCount: Math.max(1, Math.min(1000, count)),
        ...(area.trim() ? { area: area.trim() } : {}),
        ...(minCapability ? { minCapability } : {}),
      });
      onDone(L(`已自动分配 ${res.processed} 个号码${res.skipped.length ? `（跳过 ${res.skipped.length} 个）` : ''}。`, `Assigned ${res.processed} numbers.`));
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={member ? L(`给 ${member.displayName} 随机批量派号`, `Quick-assign to ${member.displayName}`) : L('按数量随机批量派号', 'Quick-assign numbers by count')}
      desc={L('自动从未分配且在线的 PinClode 号池中优先挑选已购高阶档位的号码派发给员工。', 'Automatically picks unassigned online numbers (prioritizing numbers with paid capability tiers).')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || !targetUserId || count < 1} onClick={() => void submit()}>
          {busy ? L('派发中…', 'Assigning…') : L(`确认派发 ${count} 个`, `Assign ${count}`)}
        </Button>
      </>}
    >
      <div className="ol-stack">
        {Boolean(error) && <ErrorBox error={error} />}
        {!member && (
          <Field label={L('接收员工', 'Staff member')}>
            <select className="ol-input" value={targetUserId} onChange={e => setTargetUserId(e.target.value)}>
              {activeMembers.map(m => <option key={m.userId} value={m.userId}>{m.displayName} ({m.email}) · 当前 {m.assignedCount} 号</option>)}
            </select>
          </Field>
        )}
        <Field label={L('派发数量（1 ~ 1000）', 'Quantity (1–1000)')}>
          <div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <input className="ol-input oc-mono" type="number" min={1} max={1000} style={{ width: 120 }} value={count} onChange={e => setCount(Number(e.target.value) || 1)} />
            {[10, 50, 100, 200].map(n => <Button key={n} size="sm" variant="ghost" onClick={() => setCount(n)}>{n} {L('个', '')}</Button>)}
          </div>
        </Field>
        <Field label={L('限定区号（选填，例如 213）', 'Filter area code (optional)')}>
          <input className="ol-input oc-mono" maxLength={3} value={area} onChange={e => setArea(e.target.value.replace(/\D/g, '').slice(0, 3))} placeholder={L('留空不限区号', 'Any area code')} />
        </Field>
        <Field label={L('最低已购能力档（选填）', 'Minimum paid tier (optional)')}>
          <select className="ol-input" value={minCapability} onChange={e => setMinCapability(e.target.value as DuplexCapabilityCode | '')}>
            <option value="">{L('不限（含未购档只收码号码）', 'Any (including receive-only)')}</option>
            {TIER_ORDER.filter(t => t !== 'RECEIVE').map(t => <option key={t} value={t}>{TEAM_TIER_META[t].label}</option>)}
          </select>
        </Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- 批量按权购档弹窗（供 /agent/inventory 调用）
export function BatchEntitlementModal({ numberIds, onClose, onPurchased }: {
  numberIds: string[];
  onClose: () => void;
  onPurchased: (msg: string) => void;
}) {
  const [capability, setCapability] = useState<DuplexCapabilityCode>('SEND');
  const [days, setDays] = useState(30);
  const [skipIneligible, setSkipIneligible] = useState(true);
  const [quote, setQuote] = useState<DuplexTeamEntitlementQuote | null>(null);
  const [quoting, setQuoting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const keyRef = useRef<string>(idempotencyKey());

  useEffect(() => {
    keyRef.current = idempotencyKey();
    let alive = true;
    setQuoting(true); setError(null);
    api.duplexQuoteEntitlements({ numberIds, capability, days })
      .then(res => { if (alive) setQuote(res); })
      .catch(e => { if (alive) { setQuote(null); setError(e); } })
      .finally(() => { if (alive) setQuoting(false); });
    return () => { alive = false; };
  }, [numberIds, capability, days]);

  const submit = async () => {
    if (!quote || quote.eligibleCount === 0) return;
    setBusy(true); setError(null);
    try {
      const order = await api.duplexPurchaseEntitlements({
        numberIds,
        capability,
        days,
        expectedTotalPoints: quote.totalPoints,
        skipIneligible,
      }, keyRef.current);
      onPurchased(L(`已为 ${order.numberCount} 个号码开通「${TEAM_TIER_META[order.capability].label}」（${order.days} 天），合计 ${usd(order.totalPoints)}。`, `Activated ${order.capability} for ${order.numberCount} numbers (${order.days}d), total ${usd(order.totalPoints)}.`));
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={L(`批量购买功能档位（已选 ${numberIds.length} 个号）`, `Buy capability tier (${numberIds.length} selected)`)}
      desc={L('系统会自动校验每个号码在 PinClode 上游是否支持所选能力；权益绑在号码上，中途换员工不浪费。', 'Automatically verifies upstream PinClode support per number. Paid duration stays on the number when reassigning staff.')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || quoting || !quote || quote.eligibleCount === 0 || !quote.canAfford || (quote.ineligible.length > 0 && !skipIneligible)} onClick={() => void submit()}>
          {busy ? L('扣费开通中…', 'Purchasing…') : quote ? L(`确认支付 ${usd(quote.totalPoints)}`, `Pay ${usd(quote.totalPoints)}`) : L('正在计价…', 'Quoting…')}
        </Button>
      </>}
    >
      <div className="ol-stack">
        {Boolean(error) && <ErrorBox error={error} />}
        <Field label={L('选择要开通的功能档位', 'Capability tier')}>
          <div style={{ display: 'grid', gap: 6 }}>
            {TIER_ORDER.map(code => (
              <label key={code} className="ol-row" style={{ justifyContent: 'space-between', padding: '8px 10px', borderRadius: 8, border: capability === code ? '1.5px solid var(--ol-ink)' : '1px solid var(--ol-line)', cursor: 'pointer' }}>
                <span className="ol-row" style={{ gap: 8 }}>
                  <input type="radio" name="cap" checked={capability === code} onChange={() => setCapability(code)} />
                  <span>
                    <b>{TEAM_TIER_META[code].label}</b>
                    <span className="oc-cell-sub">{TEAM_TIER_META[code].desc}</span>
                  </span>
                </span>
                <Pill tone={TEAM_TIER_META[code].tone}>{code}</Pill>
              </label>
            ))}
          </div>
        </Field>

        <Field label={L('购买时长', 'Duration')}>
          <div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
            {[7, 30, 90, 365].map(d => (
              <Button key={d} size="sm" variant={days === d ? 'primary' : 'ghost'} onClick={() => setDays(d)}>
                {d} {L('天', 'd')}
              </Button>
            ))}
          </div>
        </Field>

        {quoting ? <SkeletonRows rows={2} /> : quote && (
          <div style={{ padding: 12, borderRadius: 10, border: '1px solid var(--ol-line)', display: 'grid', gap: 6, fontSize: 13 }}>
            <div className="ol-row" style={{ justifyContent: 'space-between' }}>
              <span className="ol-muted">{L('符合条件号码数', 'Eligible numbers')}</span>
              <b className="oc-mono">{quote.eligibleCount} / {numberIds.length}</b>
            </div>
            <div className="ol-row" style={{ justifyContent: 'space-between' }}>
              <span className="ol-muted">{L(`单价（${quote.days} 天 / 号）`, `Unit (${quote.days}d / line)`)}</span>
              <span className="oc-mono">{usd(quote.unitPoints)}</span>
            </div>
            <div className="ol-row" style={{ justifyContent: 'space-between' }}>
              <span className="ol-muted">{L('合计应付', 'Total')}</span>
              <b className="oc-mono" style={{ fontSize: 16 }}>{usd(quote.totalPoints)}</b>
            </div>
            <div className="ol-row" style={{ justifyContent: 'space-between' }}>
              <span className="ol-muted">{L('团队结算账户', 'Team billing')}</span>
              <span className="oc-mono" style={{ color: quote.canAfford ? 'var(--ol-ok)' : 'var(--ol-bad)' }}>
                {usd(quote.walletPoints)} {!quote.canAfford && <a href="/agent/wallet" style={{ marginLeft: 8 }}>{L('前往结算', 'Billing')}</a>}
              </span>
            </div>
          </div>
        )}

        {quote && quote.ineligible.length > 0 && (
          <Notice tone="warn">
            <div className="ol-stack" style={{ gap: 6 }}>
              <b>{L(`有 ${quote.ineligible.length} 个号码不支持当前档位或不可用：`, `${quote.ineligible.length} numbers are ineligible:`)}</b>
              <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12, maxHeight: 110, overflowY: 'auto' }}>
                {quote.ineligible.slice(0, 12).map(it => <li key={it.numberId}><span className="oc-mono">{formatPhone(it.phoneNumber)}</span> — {it.reason}</li>)}
                {quote.ineligible.length > 12 && <li>{L(`…另外还有 ${quote.ineligible.length - 12} 个`, `…and ${quote.ineligible.length - 12} more`)}</li>}
              </ul>
              <label className="ol-row" style={{ gap: 8, cursor: 'pointer', fontSize: 12.5 }}>
                <input type="checkbox" checked={skipIneligible} onChange={e => setSkipIneligible(e.target.checked)} />
                <span>{L(`自动跳过不支持的号码，仅给符合条件的 ${quote.eligibleCount} 个号开通`, `Skip ineligible numbers and activate ${quote.eligibleCount} eligible numbers`)}</span>
              </label>
            </div>
          </Notice>
        )}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- 批量派号 / 改派弹窗（供 /agent/inventory 调用）
export function BatchAssignModal({ mode, numberIds, members, onClose, onDone }: {
  mode: 'assign' | 'reassign';
  numberIds: string[];
  members: DuplexTeamMember[];
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const active = members.filter(m => m.status === 'ACTIVE');
  const [targetUserId, setTargetUserId] = useState(active[0]?.userId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const submit = async () => {
    if (!targetUserId) return;
    setBusy(true); setError(null);
    try {
      const res = mode === 'reassign'
        ? await api.duplexReassignNumbers({ numberIds, toMemberUserId: targetUserId })
        : await api.duplexAssignNumbers({ numberIds, memberUserId: targetUserId });
      const who = active.find(m => m.userId === targetUserId)?.displayName ?? '';
      onDone(mode === 'reassign'
        ? L(`已改派 ${res.processed} 个号码给 ${who}${res.skipped.length ? `（跳过 ${res.skipped.length} 个）` : ''}。`, `Reassigned ${res.processed} numbers to ${who}.`)
        : L(`已分配 ${res.processed} 个号码给 ${who}${res.skipped.length ? `（跳过 ${res.skipped.length} 个）` : ''}。`, `Assigned ${res.processed} numbers to ${who}.`));
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  };

  return (
    <Modal
      title={mode === 'reassign'
        ? L(`批量改派给新员工（已选 ${numberIds.length} 个）`, `Reassign ${numberIds.length} numbers`)
        : L(`批量派号给员工（已选 ${numberIds.length} 个）`, `Assign ${numberIds.length} numbers`)}
      desc={mode === 'reassign'
        ? L('会先从原员工收回并中止其未完成的群发队列，再立刻派给新员工；已购功能档位与剩余时长无缝继承。', 'Revokes from previous staff and assigns to the new member immediately; paid capability duration carries over.')
        : L('所选未分配号码会立刻出现在该员工的 NoonPing App 中，按号码已购档位开放对应功能。', 'Selected unassigned numbers appear immediately in the staff member\'s NoonPing App with each number\'s paid capability tier.')}
      onClose={onClose}
      footer={<>
        <Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={busy || !targetUserId} onClick={() => void submit()}>
          {busy ? L('处理中…', 'Working…') : mode === 'reassign' ? L('确认改派', 'Confirm reassign') : L('确认派发', 'Confirm assign')}
        </Button>
      </>}
    >
      <div className="ol-stack">
        {Boolean(error) && <ErrorBox error={error} />}
        {!active.length
          ? <Notice tone="warn">{L('还没有启用中的员工账号，请先前往', 'No active staff accounts yet — go to ')} <a href="/agent/team">{L('团队员工', 'Team members')}</a> {L('新建员工。', 'to create one.')}</Notice>
          : <Field label={L('选择目标员工', 'Target staff member')}>
            <select className="ol-input" value={targetUserId} onChange={e => setTargetUserId(e.target.value)}>
              {active.map(m => <option key={m.userId} value={m.userId}>{m.displayName} ({m.email}) · 当前 {m.assignedCount} 号</option>)}
            </select>
          </Field>}
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- /agent/wallet 团队结算与套餐记录
export function AgentTeamWalletPage() {
  useTitle(L('团队结算与套餐', 'Team billing & plans'));
  const overview = useLoad(signal => api.duplexTeamOverview(signal), [], 30000);
  const ordersLoad = useLoad(signal => api.duplexEntitlementOrders(signal), [], 30000);
  const o = overview.data;

  const refreshAll = () => { overview.reload(); ordersLoad.reload(); };

  return <>
    <PageHead
      eyebrow={L('团队与权限', 'Team & workspace')}
      title={L('团队账单与功能档', 'Team billing & capabilities')}
      lead={L('完成团队订阅结算后，在号码库存中勾选号码按需开通双向短信 / 彩信 / 语音通话档位；如需企业对公银行转账续费请联系 support@noonping.com。', 'Settle team subscription orders here, then activate SMS / MMS / Voice capability tiers on your lines in Inventory. For bank transfer billing email support@noonping.com.')}
      actions={<a className="ol-btn ol-btn-primary ol-btn-md" href="/agent/inventory"><Layers size={15} aria-hidden="true" />{L('前往库存批量购档', 'Buy tiers in inventory')}</a>}
    />

    <div className="oc-kpis">
      <Kpi label={L('可用待结款项', 'Available credit')} icon={Wallet} tone="ok" money value={o?.walletPoints} />
      <Kpi label={L('已购高阶档号码', 'Numbers with paid tier')} icon={Layers} tone="seal" value={o?.entitledNumbers} foot={o ? <span>{L(`总号池 ${o.totalNumbers} 个`, `${o.totalNumbers} total lines`)}</span> : undefined} />
      <Kpi label={L('历史购档订单', 'Capability orders')} icon={Coins} tone="info" value={ordersLoad.data?.length} />
    </div>

    <div className="oc-grid" style={{ gridTemplateColumns: 'minmax(0, 1.15fr) minmax(0, 0.85fr)' }}>
      <RechargePanel
        isOfficialStore
        getOverview={signal => api.rechargeOverview(signal)}
        createOrder={input => api.createRecharge(input)}
        getOrder={id => api.rechargeOrder(id)}
        refreshOrder={id => api.refreshRechargeOrder(id)}
        onBalanceRefresh={refreshAll}
      />

      <Panel title={L('当前 5 档参考单价（每 30 天 / 号）', 'Capability tier rates (per 30d / line)')} desc={L('实际购买时系统按所选天数折算，并自动拦截 PC 上游不支持的档位。', 'Prorated by selected days; tiers unsupported by PinClode on a number are automatically blocked.')}>
        {!o ? <SkeletonRows rows={5} /> : <div className="oc-rows">
          {o.tiers.map(t => (
            <div key={t.code} className="ol-row" style={{ justifyContent: 'space-between', padding: '6px 0' }}>
              <div>
                <Pill tone={TEAM_TIER_META[t.code].tone}>{TEAM_TIER_META[t.code].label}</Pill>
                <span className="oc-cell-sub">{TEAM_TIER_META[t.code].desc}</span>
              </div>
              <div style={{ textAlign: 'right' }}>
                <b className="oc-mono">{usd(t.surchargePer30d)}</b>
                <span className="oc-cell-sub">{t.purchasable ? L('可购', 'Open') : L('未开放', 'Closed')}</span>
              </div>
            </div>
          ))}
        </div>}
      </Panel>
    </div>

    <Panel title={L('批量购档消费记录', 'Batch capability orders')} desc={L('最近 50 笔功能档位开通记录。', 'Latest 50 batch capability activations.')}>
      {ordersLoad.error ? <ErrorBox error={ordersLoad.error} onRetry={ordersLoad.reload} />
        : !ordersLoad.data ? <SkeletonRows rows={4} />
          : !ordersLoad.data.length ? <Empty icon={Coins} title={L('还没有购档记录', 'No capability purchases yet')} desc={L('前往「号码库存与派号」勾选号码即可批量开通发信或彩信档位。', 'Select numbers in Inventory to purchase SEND, MMS or VOICE tiers.')} />
            : <div className="oc-table-wrap"><table className="ol-table">
              <thead><tr>
                <th>{L('订单号', 'Order no.')}</th>
                <th>{L('开通档位', 'Tier')}</th>
                <th>{L('号码数', 'Numbers')}</th>
                <th>{L('时长', 'Duration')}</th>
                <th>{L('单价 / 合计', 'Unit / Total')}</th>
                <th>{L('时间', 'Time')}</th>
              </tr></thead>
              <tbody>{ordersLoad.data.map(row => (
                <tr key={row.id}>
                  <td className="oc-mono">{row.orderNo}</td>
                  <td><Pill tone={TEAM_TIER_META[row.capability].tone}>{TEAM_TIER_META[row.capability].label}</Pill></td>
                  <td className="oc-mono"><b>{row.numberCount}</b></td>
                  <td className="oc-mono">{row.days} {L('天', 'd')}</td>
                  <td className="oc-mono">{usd(row.unitPoints)} / <b>{usd(row.totalPoints)}</b></td>
                  <td className="ol-muted">{formatTime(row.createdAt)}</td>
                </tr>
              ))}</tbody>
            </table></div>}
    </Panel>
  </>;
}
