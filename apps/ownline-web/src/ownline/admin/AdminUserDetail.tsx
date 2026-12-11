import { useEffect, useState } from 'react';
import { Ban, Calendar, CheckCircle2, Coins, KeyRound, MessageSquareText, Phone, Send, Smartphone, X } from 'lucide-react';
import type { AnalyticsTz, OwnlineAdminUserDetail } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { IS_DUPLEX } from '../brand';
import { Button, formatPhone, formatTime, useLoad } from '../ui';
import { Empty, Kpi, Panel, Pill, SkeletonRows, Track, type Tone } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';
import { VoiceNumberModal } from './DuplexAdmin';

export const ANALYTICS_EVENT_LABEL: Record<string, [string, string]> = {
  page_view: ['浏览', 'Viewed'], cta_click: ['点击', 'Clicked'], area_select: ['选区号', 'Picked area'],
  number_view: ['查看号码', 'Viewed number'], number_hold: ['预留号码', 'Held number'], checkout_view: ['进入结账', 'Checkout'],
  signup: ['注册', 'Signed up'], login: ['登录', 'Signed in'], auth_fail: ['登录失败', 'Sign-in failed'],
  auth_submit: ['提交登录', 'Auth submit'], recharge_create: ['发起充值', 'Top-up started'], recharge_paid: ['充值到账', 'Top-up paid'],
  recharge_cancel: ['充值取消', 'Top-up cancelled'], rent_success: ['租号成功', 'Rented'], rent_fail: ['租号失败', 'Rental failed'],
  first_sms: ['收到第一条短信', 'First SMS'], renew: ['续费', 'Renewed'], code_copy: ['复制验证码', 'Copied code'],
  number_copy: ['复制号码', 'Copied number'], invite_share: ['分享邀请', 'Shared invite'], trial_claim: ['领取体验号', 'Claimed trial'],
  gift_redeem: ['兑换码', 'Redeemed gift'], pack_buy: ['买叠加包', 'Bought pack'], forward_setup: ['配置转发', 'Forward setup'],
  app_install: ['安装 App', 'Installed'], app_open: ['打开 App', 'Opened app'], app_background: ['切到后台', 'Backgrounded'],
  screen_view: ['进入页面', 'Screen'], app_error: ['App 异常', 'App error'],
  pack_swipe: ['滑动卡包', 'Swiped pack'], pack_open: ['开出号码', 'Opened pack'], pack_fail: ['开卡失败', 'Pack failed'],
  pick_hold: ['自选锁号', 'Pick hold'], pick_area_filter: ['筛选区号', 'Filter area'], topup_prompt: ['引导充值', 'Top-up prompt'],
  topup_method_select: ['切换支付方式', 'Switch method'], topup_min_blocked: ['起充门槛拦截', 'Min blocked'],
  topup_submit: ['提交充值', 'Top-up submit'], topup_external_open: ['跳转外部支付', 'Open checkout'],
  topup_resume_check: ['切回查单', 'Resume check'], topup_fail: ['充值失败', 'Top-up failed'], topup_cancel: ['取消充值', 'Top-up cancelled'],
  renew_submit: ['提交续费', 'Renew submit'], renew_fail: ['续费失败', 'Renew failed'], quota_refresh: ['查询额度', 'Refresh quota'],
  wait_start: ['开始等码', 'Wait code'], code_arrive: ['验证码到达', 'Code arrived'], number_detail_open: ['查看号码详情', 'Number detail'],
  notify_shown: ['通知已受理', 'Notify posted'], notify_missed: ['通知未受理', 'Notify missed'], permission_prompt: ['权限弹窗', 'Permission prompt'],
  face_set: ['更换卡面', 'Face set'], theme_set: ['切换深浅色', 'Theme set'], lang_set: ['切换语言', 'Language set'],
  feedback_send: ['提交反馈', 'Feedback sent'], update_prompt: ['提示更新', 'Update prompt'],
  update_start: ['开始更新', 'Update start'], update_fail: ['更新失败', 'Update failed'],
};

const MONEY_KEYS = new Set(['price', 'amount', 'cash_spend', 'bonus', 'min']);
export function formatEventProps(props: Record<string, unknown>) {
  return Object.entries(props)
    .filter(([key, value]) => value !== null && value !== '' && key !== 'batch_id')
    .map(([key, value]) => `${key}=${MONEY_KEYS.has(key) && typeof value === 'number' ? usd(value) : String(value)}`)
    .join('  ');
}

export function foldDuplicateEvents<T extends { event: string; page: string | null }>(events: T[]): Array<T & { repeat: number }> {
  const out: Array<T & { repeat: number }> = [];
  for (const item of events) {
    const prev = out[out.length - 1];
    if (prev && prev.event === 'page_view' && item.event === 'page_view' && prev.page === item.page) {
      prev.repeat += 1;
    } else {
      out.push({ ...item, repeat: 1 });
    }
  }
  return out;
}

const LEASE_HEALTH: Record<OwnlineAdminUserDetail['leases'][number]['health'], { label: string; tone: Tone }> = {
  active: { label: L('活跃使用中', 'Active'), tone: 'ok' },
  low: { label: L('近 7 天无短信', 'Quiet 7d'), tone: 'info' },
  zero_sms: { label: L('租后 0 短信', '0 SMS'), tone: 'warn' },
  quota_low: { label: L('额度不足 20%', 'Low quota'), tone: 'bad' },
  ended: { label: L('已到期/释放', 'Ended'), tone: 'mute' },
};

const LEASE_STATUS: Record<string, { label: string; tone: Tone }> = {
  ACTIVE: { label: L('在租', 'Active'), tone: 'ok' },
  HELD: { label: L('保留期', 'Grace'), tone: 'warn' },
  RELEASED: { label: L('已释放', 'Released'), tone: 'mute' },
};

const ago = (iso: string | null) => {
  if (!iso) return '—';
  const minutes = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (minutes < 60) return L(`${Math.max(minutes, 0)} 分钟前`, `${Math.max(minutes, 0)}m ago`);
  if (minutes < 1440) return L(`${Math.round(minutes / 60)} 小时前`, `${Math.round(minutes / 60)}h ago`);
  return L(`${Math.round(minutes / 1440)} 天前`, `${Math.round(minutes / 1440)}d ago`);
};

/** Slide-over 360° drawer for a single user: balances, leased numbers, inbound/outbound SMS stats, and unified timeline. */
export function AdminUserDetailDrawer({ userId, tz = 'Asia/Shanghai', refreshKey = 0, onClose, onGrant, onToggleStatus, onChanged }: {
  userId: string;
  tz?: AnalyticsTz;
  refreshKey?: number;
  onClose: () => void;
  onGrant?: (target: { id: string; label: string; balance: number; disabled?: boolean }) => void;
  onToggleStatus?: (target: { id: string; label: string; status: string }) => void;
  onChanged?: () => void;
}) {
  const detail = useLoad(signal => api.adminUserDetail(userId, tz, signal), [userId, tz, refreshKey]);
  const [voiceTarget, setVoiceTarget] = useState<{ numberId: string; phoneNumber: string; leaseId: string } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const d = detail.data;
  const u = d?.user;
  const out = d?.outboundSummary;
  const foldedTimeline = d ? foldDuplicateEvents(d.timeline) : [];

  return <div className="oa-drawer-mask" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <aside className="oa-drawer" role="dialog" aria-modal="true" aria-label={L('用户 360° 洞察', 'User 360° insights')}>
      <div className="oa-drawer-head">
        <div>
          <div className="ol-row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 20 }}>{u ? `${u.displayName} (${u.publicNo})` : L('加载用户洞察…', 'Loading user…')}</h2>
            {IS_DUPLEX && u && (u.isTeamMember
              ? <Pill tone="seal">{u.teamName ? L(`B2B 员工 (${u.teamName})`, `B2B Member (${u.teamName})`) : L('B2B 员工', 'B2B Member')}</Pill>
              : <Pill tone="mute">{L('零售买家', 'Retail')}</Pill>)}
            {u?.internal ? <Pill tone="warn">{L('内部/测试', 'Internal')}</Pill> : null}
            {u?.status === 'DISABLED' ? <Pill tone="bad">{L('已禁用', 'Disabled')}</Pill> : null}
            {u?.channels === 'both' ? <Pill tone="ok">{L('Web + App 双端', 'Web + App')}</Pill>
              : u?.channels === 'app' ? <Pill tone="info">App</Pill>
                : u?.channels === 'web' ? <Pill tone="mute">Web</Pill> : null}
          </div>
          {u ? <div className="ol-muted oc-mono" style={{ fontSize: 12, marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: '4px 12px' }}>
            <span>{u.email}</span>
            <span>{L('注册', 'Joined')} {formatTime(u.createdAt)}</span>
            {u.source ? <span>{L('来源', 'Source')} {u.source}</span> : null}
            {u.appVersion ? <span>App {u.appVersion}{u.appMaker ? ` · ${u.appMaker}` : ''}</span> : null}
            {u.lastIp ? <span>IP {u.lastIp}{u.lastGeo?.city || u.lastCountry ? ` (${[u.lastGeo?.country ?? u.lastCountry, u.lastGeo?.city].filter(Boolean).join(' · ')})` : ''}</span> : null}
          </div> : null}
        </div>
        <div className="ol-row" style={{ gap: 8, flex: 'none' }}>
          {u && onToggleStatus && (
            <Button size="sm" variant={u.status === 'DISABLED' ? 'primary' : 'danger'} onClick={() => onToggleStatus({ id: u.id, label: `${u.publicNo} ${u.displayName}`, status: u.status })}>
              {u.status === 'DISABLED' ? <><CheckCircle2 size={13} aria-hidden="true" />{L('解封账号', 'Enable')}</> : <><Ban size={13} aria-hidden="true" />{L('禁用账号', 'Disable')}</>}
            </Button>
          )}
          {u && onGrant && u.shopId === null ? <Button size="sm" variant="ghost" disabled={u.status === 'DISABLED'} title={u.status === 'DISABLED' ? L('已禁用账号不能操作余额', 'Cannot adjust balance on disabled user') : undefined} onClick={() => onGrant({ id: u.id, label: `${u.publicNo} ${u.displayName}`, balance: u.balance, disabled: u.status === 'DISABLED' })}><Coins size={13} aria-hidden="true" />{L('余额调整', 'Adjust balance')}</Button> : null}
          <Button size="sm" variant="ghost" onClick={onClose} aria-label={L('关闭', 'Close')}><X size={15} aria-hidden="true" /></Button>
        </div>
      </div>

      {detail.error ? <div className="ol-error"><p>{errorText(detail.error)}</p><Button size="sm" variant="ghost" onClick={detail.reload}>{L('重试', 'Retry')}</Button></div>
        : !d || !u ? <SkeletonRows rows={8} />
          : <>
            <div className="oc-kpis" style={{ marginTop: 0 }}>
              <Kpi label={L('余额（现金 / 赠送）', 'Balance (Cash / Bonus)')} value={u.balance} money icon={Coins} tone="warn"
                foot={L(`现金 ${usd(Math.max(0, u.balance - u.bonusBalance))} · 赠送 ${usd(u.bonusBalance)} · 累计实充 ${usd(u.cashRecharged)}`, `Cash ${usd(Math.max(0, u.balance - u.bonusBalance))} · Bonus ${usd(u.bonusBalance)} · Top-up ${usd(u.cashRecharged)}`)} />
              <Kpi label={L('在租 / 累计号码', 'Active / Total leases')} value={u.activeLeases} icon={Smartphone} tone="seal"
                foot={L(`累计 ${u.totalLeases} 号 · 有短信 ${u.usedLeases} 号 · 续费 ${u.renewals} 次`, `${u.totalLeases} total · ${u.usedLeases} active SMS · ${u.renewals} renewals`)} />
              <Kpi label={L('入站收短信', 'Inbound SMS')} value={u.smsTotal} icon={MessageSquareText} tone="ok"
                foot={L(`含验证码 ${u.codeTotal} 条 · 近 30 天活跃 ${u.activeDays30d} 天`, `${u.codeTotal} codes · ${u.activeDays30d} active days (30d)`)} />
              {IS_DUPLEX ? (
                <Kpi label={L('出站发短信', 'Outbound SMS')} value={out?.total ?? u.outboundTotal ?? 0} icon={Send}
                  tone={(out?.failed ?? u.outboundFailed ?? 0) > 0 ? 'bad' : 'info'}
                  foot={L(`送达 ${out?.delivered ?? 0} · 失败 ${out?.failed ?? u.outboundFailed ?? 0} · 未知 ${out?.uncertain ?? 0}`, `Delivered ${out?.delivered ?? 0} · Failed ${out?.failed ?? u.outboundFailed ?? 0} · Unknown ${out?.uncertain ?? 0}`)} />
              ) : (
                <Kpi label={L('近 30 天活跃天数', 'Active days (30d)')} value={u.activeDays30d} icon={Calendar} tone="info"
                  foot={L(`近 7 天 ${u.activeDays7d} 天 · 最近 ${ago(u.lastActiveAt)}`, `${u.activeDays7d}d in 7d · last ${ago(u.lastActiveAt)}`)} />
              )}
            </div>

            {IS_DUPLEX && out && (
              <Panel title={L('双向发信汇总', 'Outbound SMS summary')}
                action={<a className="ol-btn ol-btn-quiet ol-btn-sm" href={`/admin/sms?search=${encodeURIComponent(u.publicNo)}`}>{L('查看发信记录', 'View send log')}</a>}>
                <div className="oc-chart-stats">
                  <div><b>{out.total}</b><span>{L('累计发出', 'Total')}</span></div>
                  <div><b>{out.delivered}</b><span>{L('已送达', 'Delivered')}</span></div>
                  <div><b>{out.sent}</b><span>{L('已发出', 'Sent')}</span></div>
                  <div><b>{out.inFlight}</b><span>{L('发送中', 'In flight')}</span></div>
                  <div><b style={out.failed ? { color: 'var(--ol-bad)' } : undefined}>{out.failed}</b><span>{L('失败', 'Failed')}</span></div>
                  <div><b style={out.uncertain ? { color: 'var(--ol-warn)' } : undefined}>{out.uncertain}</b><span>{L('结果未知', 'Unknown')}</span></div>
                </div>
              </Panel>
            )}

            <Panel title={L('近 30 天留存与活跃日历', '30-day retention & activity calendar')}
              desc={L('按天标记打开 Web/App、收到短信和消费下单。悬停查看明细。', 'Daily Web/App visits, SMS received, and completed orders. Hover for details.')}>
              <div className="oa-cal">
                {d.dailyActivity.map(day => {
                  const lv = day.orders > 0 ? 3 : day.sms > 0 ? 2 : (day.web || day.app) ? 1 : 0;
                  const tags = [day.web && 'Web', day.app && 'App', day.sms > 0 && `${day.sms} SMS`, day.orders > 0 && `${day.orders} 单`].filter(Boolean);
                  const tip = `${day.day}: ${tags.length ? tags.join(' · ') : L('无活动', 'Inactive')}`;
                  return <div key={day.day} className="oa-cal-day" data-lv={lv} title={tip}>
                    <span>{day.day.slice(5)}</span>
                    <span className="oa-cal-sub">{day.orders > 0 ? L(`${day.orders} 单`, `${day.orders} ord`) : day.sms > 0 ? `${day.sms}m` : day.app && day.web ? 'W+A' : day.app ? 'A' : day.web ? 'W' : '·'}</span>
                  </div>;
                })}
              </div>
            </Panel>

            <Panel title={L(`名下号码使用明细（共 ${d.leases.length} 个）`, `Number usage (${d.leases.length})`)}
              desc={L('按在租优先排序，展示每个号码的收码量、额度消耗与健康度。', 'Active numbers first: SMS/codes received, quota burn and health.')} pad={false}>
              {!d.leases.length ? <Empty icon={Smartphone} title={L('还没有租过号码', 'No leased numbers yet')} />
                : <div className="oc-table-wrap"><table className="ol-table"><thead><tr>
                  <th>{L('号码', 'Number')}</th><th>{L('状态 / 档位 / SIP', 'Status / Tier / SIP')}</th>
                  <th style={{ textAlign: 'right' }}>{L('收信 / 验证码', 'SMS / Codes')}</th>
                  <th>{L('额度消耗', 'Quota')}</th><th>{L('服务分布', 'Services')}</th>
                  <th>{L('最后收码', 'Last SMS')}</th>
                  {IS_DUPLEX && <th />}
                </tr></thead><tbody>{d.leases.map(l => {
                  const st = LEASE_STATUS[l.status] ?? { label: l.status, tone: 'mute' as Tone };
                  const hl = LEASE_HEALTH[l.health];
                  const pct = l.quotaTotal && l.quotaUsed !== null ? Math.min(100, Math.round(l.quotaUsed / l.quotaTotal * 100)) : null;
                  const upstreamBad = Boolean(l.sourceMissing || (l.resourceStatus && l.resourceStatus !== 'ONLINE' && l.resourceStatus !== 'LOCAL'));
                  return <tr key={l.id}>
                    <td>
                      <span className="oc-num">{formatPhone(l.number)}</span>
                      <span className="oc-cell-sub">{L('到期', 'Exp')} {l.expiresAt.slice(0, 10)} · {L(`续费 ${l.renewals}`, `ren ${l.renewals}`)}</span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        <Pill tone={st.tone}>{st.label}</Pill>
                        {IS_DUPLEX && (
                          <Pill tone={l.leaseSource === 'TEAM_ASSIGN' ? 'seal' : 'mute'}>
                            {l.leaseSource === 'TEAM_ASSIGN' ? L('团队派号', 'Team assign') : L('零售租约', 'Retail lease')}
                          </Pill>
                        )}
                        <Pill tone={hl.tone}>{hl.label}</Pill>
                        {IS_DUPLEX && l.capabilityTier && <Pill tone={l.capabilityTier === 'VOICE' ? 'ok' : 'seal'}>{l.capabilityTier}</Pill>}
                        {upstreamBad && <Pill tone="bad">{l.sourceMissing ? L('上游已移除', 'Missing') : L(`上游 ${l.resourceStatus}`, `${l.resourceStatus}`)}</Pill>}
                        {IS_DUPLEX && l.sipRevokePending && <Pill tone="warn">{L('SIP 待吊销', 'SIP pending')}</Pill>}
                        {IS_DUPLEX && !l.sipRevokePending && l.sipRevokedAt && <Pill tone="mute">{L('SIP 已吊销', 'SIP revoked')}</Pill>}
                        {IS_DUPLEX && !l.sipRevokePending && !l.sipRevokedAt && l.capabilityTier === 'VOICE' && l.status === 'ACTIVE' && <Pill tone="ok">{L('SIP 可用', 'SIP active')}</Pill>}
                      </div>
                    </td>
                    <td className="oc-mono" style={{ textAlign: 'right' }}>
                      <b>{l.smsCount}</b> / {l.codeCount}
                      <span className="oc-cell-sub">{L(`近 7 天 ${l.sms7d}`, `${l.sms7d} in 7d`)}</span>
                    </td>
                    <td style={{ minWidth: 110 }}>
                      {l.quotaTotal && l.quotaUsed !== null ? <>
                        <span className="oc-mono" style={{ fontSize: 12 }}>{l.quotaUsed}/{l.quotaTotal} ({pct}%)</span>
                        <Track value={pct ?? 0} tone={(pct ?? 0) >= 80 ? 'bad' : (pct ?? 0) >= 50 ? 'warn' : 'ok'} />
                      </> : <span className="ol-muted">—</span>}
                    </td>
                    <td style={{ fontSize: 12 }}>
                      {l.topServices.length ? l.topServices.map(s => `${s.service}×${s.count}`).join(' · ') : <span className="ol-muted">—</span>}
                    </td>
                    <td title={l.lastSmsAt ? formatTime(l.lastSmsAt) : undefined}>{ago(l.lastSmsAt)}</td>
                    {IS_DUPLEX && <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      {l.numberId && (l.capabilityTier === 'VOICE' || l.sipRevokePending || l.sipRevokedAt) && (
                        <Button size="sm" variant="quiet" onClick={() => setVoiceTarget({ numberId: l.numberId!, phoneNumber: l.number, leaseId: l.id })}>
                          <Phone size={12} aria-hidden="true" />SIP
                        </Button>
                      )}
                    </td>}
                  </tr>;
                })}</tbody></table></div>}
            </Panel>

            <Panel title={L('充值转化', 'Top-ups')}>
              <div className="oc-chart-stats">
                <div><b>{d.rechargeSummary.paidCount}/{d.rechargeSummary.totalCount}</b><span>{L('成功/发起', 'paid/total')}</span></div>
                <div><b>{usd(d.rechargeSummary.paidAmount)}</b><span>{L('实充金额', 'credited')}</span></div>
                <div><b>{d.rechargeSummary.stripePaid}/{d.rechargeSummary.stripeCount}</b><span>Stripe</span></div>
                <div><b>{d.rechargeSummary.epusdtPaid}/{d.rechargeSummary.epusdtCount}</b><span>USDT</span></div>
              </div>
            </Panel>

            <Panel title={L(`跨端统一轨迹（最新 ${foldedTimeline.length} 条）`, `Unified Web + App timeline (${foldedTimeline.length})`)}
              desc={L('合并 Web、App 和服务端业务事件，按最新优先排序。', 'Web, App and server events merged, newest first.')}>
              {!foldedTimeline.length ? <Empty icon={KeyRound} title={L('还没有埋点事件', 'No tracked events yet')} />
                : <ol className="oa-trail">{foldedTimeline.map((event, index) => {
                  const lbl = ANALYTICS_EVENT_LABEL[event.event];
                  const bad = event.event.endsWith('_fail') || event.event === 'recharge_cancel' || event.event === 'notify_missed' || event.event === 'topup_min_blocked' || event.props.success === false;
                  const tone = bad ? 'bad' : event.kind === 'SERVER' ? 'server' : event.channel === 'app' ? 'app' : undefined;
                  return <li key={index} data-tone={tone}>
                    <time className="oc-mono">{formatTime(event.at)}</time>
                    <b><span className="oc-mono" style={{ opacity: 0.65, fontSize: 11, marginRight: 5 }}>[{event.channel === 'app' ? 'App' : 'Web'}]</span>{lbl ? L(lbl[0], lbl[1]) : event.event}{event.repeat > 1 ? ` ×${event.repeat}` : ''}</b>
                    <span className="oc-mono">{event.page ?? ''}</span>
                    <small className="oc-mono">{formatEventProps(event.props)}{event.ip ? `  IP ${event.ip}` : ''}</small>
                  </li>;
                })}</ol>}
            </Panel>
          </>}
    </aside>
    {voiceTarget && <VoiceNumberModal numberId={voiceTarget.numberId} phoneNumber={voiceTarget.phoneNumber} leaseId={voiceTarget.leaseId}
      onClose={() => setVoiceTarget(null)} onDone={() => { detail.reload(); onChanged?.(); }} />}
  </div>;
}
