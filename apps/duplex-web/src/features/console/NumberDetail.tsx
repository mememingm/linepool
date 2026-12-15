import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { CapabilityCode, StorefrontLease as OwnlineLease } from '@westripa/storefront-sdk';
import { ApiError, api, errorText, isNotOpen, newKey } from '../../lib/api';
import { L } from '../../lib/i18n';
import { dateText, daysLeft, phoneText, usd } from '../../lib/format';
import { useSession } from '../../lib/session';
import { CopyButton } from '../../design/CodeCard';
import { NumberDisplay } from '../../design/NumberDisplay';
import { QuotaTicks } from '../../design/QuotaTicks';
import { ComingSoon, Dialog, SkeletonRows, useToast } from '../../design/feedback';
import { IconChat, IconChevron, IconCode, IconForward, IconPack, IconRefresh, IconShield } from '../../design/icons';
import { Button, Label, LinkButton, Notice, Pulse } from '../../design/primitives';
import { PlanPicker } from '../buy/PlanPicker';
import { CapabilityPicker, capabilityLabel, prorateSurcharge, tierRank } from '../buy/CapabilityPicker';
import { ConsoleShell } from './ConsoleShell';
import { leaseStatusText } from './Numbers';

export function NumberDetail() {
  const { leaseId = '' } = useParams();
  return (
    <ConsoleShell>
      {leases => {
        const lease = leases.find(item => item.id === leaseId);
        if (!lease) {
          return (
            <div className="dx-page">
              <Notice role="alert">{L('找不到这个号码。', 'Number not found.')}</Notice>
              <LinkButton to="/app/numbers" variant="outline">{L('回到我的号码', 'Back to my numbers')}</LinkButton>
            </div>
          );
        }
        return <Detail key={lease.id} lease={lease} />;
      }}
    </ConsoleShell>
  );
}

function Detail({ lease }: { lease: OwnlineLease }) {
  const [search, setSearch] = useSearchParams();
  const [dialog, setDialog] = useState<'renew' | 'pack' | 'hold' | null>(null);
  useEffect(() => {
    if (search.get('renew')) setDialog('renew');
    else if (search.get('pack')) setDialog('pack');
    else if (search.get('hold')) setDialog('hold');
  }, [search]);
  const close = () => { setDialog(null); if ([...search.keys()].length) setSearch({}, { replace: true }); };
  const detail = useQuery({ queryKey: ['lease', lease.id], queryFn: ({ signal }) => api.lease(lease.id, signal) });
  const released = lease.status === 'RELEASED';
  const held = lease.status === 'HELD';
  const total = Math.max(1, (new Date(lease.expiresAt).getTime() - new Date(lease.startedAt).getTime()) / 86_400_000);
  const used = Math.min(1, Math.max(0, (Date.now() - new Date(lease.startedAt).getTime()) / 86_400_000 / total));

  return (
    <div className="dx-page dx-console__main">
      <nav aria-label={L('位置', 'Breadcrumb')} className="dx-crumbs"><Link to="/app/numbers">{L('我的号码', 'My numbers')}</Link><IconChevron size={14} /><span>{phoneText(lease.number)}</span></nav>

      <section className="dx-number-hero">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
          <Label>{leaseStatusText(lease)}</Label>
          <NumberDisplay number={lease.number} size="xl" signal={0} thin={2} />
        </div>
        <div className="dx-number-hero__actions">
          <CopyButton text={phoneText(lease.number).replace(/\s/g, '')} className="dx-btn--outline" label={L('复制号码', 'Copy number')} />
          {!released ? <LinkButton to={`/app/n/${lease.id}`} variant="ink"><IconChat size={18} />{L('打开对话', 'Open messages')}</LinkButton> : null}
        </div>
      </section>

      {held ? (
        <Notice role="status">
          <span style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>{L(`这个号码已到期，停止收码。保留到 ${dateText(lease.holdUntil)}，过后会被回收。`, `This number has ended and stopped receiving. It is kept until ${dateText(lease.holdUntil)}.`)}</span>
            {lease.renewable ? <Button onClick={() => setDialog('renew')}>{L('续租恢复收码', 'Renew to resume')}</Button> : null}
          </span>
        </Notice>
      ) : null}
      {released ? <Notice>{L('号码已过保留期并被回收，下面只保留你租用期间的记录。', 'This number was released; only your own history is kept below.')}</Notice> : null}

      {!released ? (
        <div className="dx-action-grid">
          <ActionTile icon={<IconRefresh />} title={L('续租', 'Renew')} text={L('从到期日往后顺延，号码不会断。', 'Extends from the end date without a gap.')} onClick={() => setDialog('renew')} disabled={!lease.renewable} />
          <ActionTile icon={<IconPack />} title={L('加购短信包', 'Add messages')} text={L('额度用完或不够时补充。', 'Top up when the allowance runs low.')} onClick={() => setDialog('pack')} disabled={held} />
          <ActionTile icon={<IconShield />} title={L('保号', 'Keep number')} text={L('暂时不用也把号码留给你。', 'Keep it yours while you don’t need it.')} onClick={() => setDialog('hold')} />
          <ActionTile icon={<IconForward />} title={L('验证码转发', 'Forwarding')} text={L('推到 Telegram、邮箱或 Webhook。', 'Push to Telegram, email or a webhook.')} to={`/app/forwarding?lease=${lease.id}`} />
        </div>
      ) : null}

      <div className="dx-grid-2">
        <section className="dx-panel" aria-label={L('租期', 'Term')}>
          <header className="dx-panel__head"><span className="dx-label">{L('号码的一生', 'Lifecycle')}</span></header>
          <div className="dx-panel__body">
            <div className="dx-lifecycle">
              <div className={held || released ? 'dx-lifecycle__seg dx-lifecycle__seg--past' : 'dx-lifecycle__seg dx-lifecycle__seg--now'} style={!held && !released ? { borderImage: `linear-gradient(90deg, var(--dx-signal) ${used * 100}%, var(--dx-off) ${used * 100}%) 1` } : undefined}>
                <strong>{L('租期', 'Term')}</strong>{dateText(lease.startedAt)} – {dateText(lease.expiresAt)}
              </div>
              <div className={held ? 'dx-lifecycle__seg dx-lifecycle__seg--now' : released ? 'dx-lifecycle__seg dx-lifecycle__seg--past' : 'dx-lifecycle__seg'}>
                <strong>{L('保留期', 'Hold')}</strong>{L(`到 ${dateText(lease.holdUntil)}`, `until ${dateText(lease.holdUntil)}`)}
              </div>
              <div className={released ? 'dx-lifecycle__seg dx-lifecycle__seg--now' : 'dx-lifecycle__seg'}><strong>{L('回收', 'Released')}</strong>{L('之后可能给别人', 'may go to someone else')}</div>
            </div>
            <p className="dx-muted" style={{ margin: 0, fontSize: 14 }}>
              {L('到期后号码先替你保留，期间续租可以保住号码；保留期内收到的短信不会显示。', 'After the end date the number is kept for you; renewing in that window keeps it. Texts during the hold are not shown.')}
            </p>
            {!released && !held ? <span style={{ fontWeight: 600 }}>{L(`还有 ${daysLeft(lease.expiresAt)} 天到期`, `${daysLeft(lease.expiresAt)} days left`)}</span> : null}
          </div>
        </section>

        <section className="dx-panel" aria-label={L('额度', 'Allowance')}>
          <header className="dx-panel__head"><span className="dx-label">{L('短信额度', 'Message allowance')}</span>
            {!released && !held ? <Button variant="ghost" onClick={() => setDialog('pack')}>{L('加购', 'Add')}</Button> : null}</header>
          <div className="dx-panel__body">
            <QuotaTicks quota={lease.quota} />
            <p className="dx-muted" style={{ margin: 0, fontSize: 14 }}>{L('收到和发出的短信都会占用额度。额度由运营商统计，可能有几分钟延迟。', 'Both received and sent texts use the allowance. Counts come from the carrier and may lag a few minutes.')}</p>
            {detail.data?.packs.length ? (
              <ul className="dx-rows">
                {detail.data.packs.map(pack => (
                  <li key={pack.id} className="dx-row" style={{ padding: '10px 0' }}>
                    <span className="dx-row__main"><span className="dx-row__title">{L(`短信包 ${pack.size} 条`, `${pack.size}-message pack`)}</span><span className="dx-row__sub">{pack.orderNo} · {dateText(pack.createdAt)}</span></span>
                    <span className="dx-row__end">{pack.status === 'APPLIED' ? L('已到账', 'Applied') : pack.status === 'PENDING' ? L('处理中', 'Processing') : L('失败，已退款', 'Failed, refunded')}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </section>
      </div>

      <section className="dx-panel" aria-label={L('租用记录', 'Paid periods')}>
        <header className="dx-panel__head"><span className="dx-label">{L('租用记录', 'Paid periods')}</span><Link to={`/app/codes?lease=${lease.id}`}><IconCode size={16} /> {L('这个号码的验证码', 'Codes on this number')}</Link></header>
        {detail.isPending ? <div className="dx-panel__body"><SkeletonRows rows={2} height={40} /></div> : null}
        {detail.isError ? <div className="dx-panel__body"><Notice role="alert">{errorText(detail.error)}</Notice></div> : null}
        {detail.data ? (
          <div className="dx-table-wrap" style={{ border: 0 }}>
            <table className="dx-table dx-table--stack">
              <thead><tr><th>{L('订单', 'Order')}</th><th>{L('时长', 'Term')}</th><th>{L('开始', 'From')}</th><th>{L('结束', 'To')}</th></tr></thead>
              <tbody>
                {detail.data.periods.map(period => (
                  <tr key={period.orderNo}><td className="dx-mono">{period.orderNo}</td><td data-label={L('时长', 'Term')}>{L(`${period.days} 天`, `${period.days} days`)}</td><td data-label={L('开始', 'From')}>{dateText(period.startsAt)}</td><td data-label={L('结束', 'To')}>{dateText(period.endsAt)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <div className="dx-panel__body" style={{ paddingTop: 12 }}>
          <span className="dx-muted" style={{ fontSize: 14 }}>{L('你只能看到自己租用期间收到的短信，之前和之后的都看不到。', 'You only see texts received during your own paid periods.')}</span>
        </div>
      </section>

      <RenewDialog lease={lease} open={dialog === 'renew'} onClose={close} />
      <PackDialog lease={lease} open={dialog === 'pack'} onClose={close} />
      <HoldDialog lease={lease} open={dialog === 'hold'} onClose={close} />
    </div>
  );
}

function ActionTile({ icon, title, text, onClick, to, disabled, soon }: { icon: ReactNode; title: string; text: string; onClick?: () => void; to?: string; disabled?: boolean; soon?: boolean }) {
  const body = (
    <>
      <span className="dx-action__icon">{icon}</span>
      <span className="dx-action__title">{title}{soon ? <span className="dx-side__soon" style={{ marginLeft: 8 }}>{L('预告', 'Soon')}</span> : null}</span>
      <span className="dx-action__text">{text}</span>
    </>
  );
  return to
    ? <Link to={to} className="dx-action">{body}</Link>
    : <button type="button" className="dx-action" onClick={onClick} disabled={disabled}>{body}</button>;
}

function useAfterOrder(lease: OwnlineLease) {
  const { refresh } = useSession();
  const client = useQueryClient();
  return async () => {
    await refresh();
    for (const key of [['leases'], ['lease', lease.id], ['renewal', lease.id], ['points'], ['orders']]) client.invalidateQueries({ queryKey: key });
  };
}

function Balance() {
  const { session } = useSession();
  return session.status === 'user'
    ? <span className="dx-muted" style={{ fontSize: 14 }}>{L(`当前余额 ${usd(session.user.pointsBalance)}`, `Balance ${usd(session.user.pointsBalance)}`)} · <Link to="/app/points">{L('充值', 'Top up')}</Link></span>
    : null;
}

function RenewDialog({ lease, open, onClose }: { lease: OwnlineLease; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [days, setDays] = useState<number | null>(null);
  const [capability, setCapability] = useState<CapabilityCode | null>(null);
  const [confirmDowngrade, setConfirmDowngrade] = useState(false);
  const [key, setKey] = useState(newKey);
  const after = useAfterOrder(lease);
  const options = useQuery({ queryKey: ['renewal', lease.id], queryFn: ({ signal }) => api.renewalOptions(lease.id, signal), enabled: open });
  const plans = options.data?.options ?? [];
  const capabilities = options.data?.capabilities ?? [];
  const currentCapability: CapabilityCode = options.data?.capability ?? lease.capability ?? 'RECEIVE';
  const currentTierUnavailable = capabilities.length > 0
    && !capabilities.some(item => item.code === currentCapability && item.purchasable);

  useEffect(() => {
    if (plans.length && (days === null || !plans.some(p => p.days === days))) {
      setDays(plans.slice().sort((a, b) => a.days - b.days)[0]!.days);
    }
  }, [plans, days]);
  useEffect(() => {
    if (!capabilities.length) { setCapability(null); return; }
    if (capability !== null && capabilities.some(item => item.code === capability && item.purchasable)) return;
    // Preserve current tier by default; if current tier is no longer purchasable, require explicit user choice instead of silent downgrade.
    const currentOffer = capabilities.find(item => item.code === currentCapability && item.purchasable);
    setCapability(currentOffer ? currentOffer.code : null);
  }, [capabilities, currentCapability, capability]);

  const selectDays = (nextDays: number) => { setDays(nextDays); setKey(newKey()); };
  const selectCapability = (nextCap: CapabilityCode) => { setCapability(nextCap); setConfirmDowngrade(false); setKey(newKey()); };

  const chosen = plans.find(plan => plan.days === days) ?? null;
  const selectedOffer = capabilities.find(item => item.code === capability && item.purchasable) ?? null;
  const surcharge = chosen && selectedOffer ? prorateSurcharge(selectedOffer.surchargePer30d, chosen.days) : 0;
  const totalPoints = chosen ? chosen.points + surcharge : 0;
  const isDowngrade = capabilities.length > 0 && selectedOffer !== null && tierRank(selectedOffer.code) < tierRank(currentCapability);

  const renew = useMutation({
    mutationFn: () => {
      if (!chosen) throw new ApiError(400, 'VALIDATION_ERROR', 'missing plan');
      if (capabilities.length && !selectedOffer) throw new ApiError(400, 'VALIDATION_ERROR', 'missing capability tier');
      return api.renew(lease.id, {
        planDays: chosen.days,
        quoteVersion: chosen.quoteVersion,
        ...(capabilities.length && selectedOffer ? { capability: selectedOffer.code, capabilitySurcharge: surcharge } : {}),
      }, key);
    },
    onSuccess: async order => { setKey(newKey()); setConfirmDowngrade(false); await after(); toast(L(`已续租，到期日 ${order.expiresAt ? dateText(order.expiresAt) : ''}`, `Renewed until ${order.expiresAt ? dateText(order.expiresAt) : ''}`), 'signal'); onClose(); },
    onError: error => {
      if (error instanceof ApiError && (error.code === 'PRICE_CHANGED' || error.code === 'CAPABILITY_UNAVAILABLE' || error.code === 'PLAN_UNAVAILABLE')) {
        setKey(newKey());
        setConfirmDowngrade(false);
        void options.refetch();
      }
    },
  });

  // Reset transient selection, downgrade confirmation, idempotency key, and stale errors whenever dialog opens.
  useEffect(() => {
    if (!open) return;
    setDays(null);
    setCapability(null);
    setConfirmDowngrade(false);
    setKey(newKey());
    renew.reset();
    void options.refetch();
  }, [open]);
  const canSubmit = Boolean(chosen)
    && (capabilities.length === 0 || Boolean(selectedOffer))
    && (!isDowngrade || confirmDowngrade)
    && !renew.isPending;

  return (
    <Dialog open={open} onClose={onClose} title={L(`续租 ${phoneText(lease.number)}`, `Renew ${phoneText(lease.number)}`)}
      footer={<>
        <Button variant="outline" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={!canSubmit} onClick={() => renew.mutate()}>
          {renew.isPending ? L('处理中', 'Working') : chosen ? L(`续租 ${usd(totalPoints)}`, `Renew for ${usd(totalPoints)}`) : L('选择时长', 'Choose a term')}
        </Button>
      </>}>
      {options.isPending ? <Pulse label={L('正在读取价格', 'Loading prices')} /> : null}
      {options.isError ? <Notice role="alert">{errorText(options.error)}</Notice> : null}
      {options.isSuccess && !options.data.renewable ? <Notice>{L('这个号码现在不能续租。', 'This number can’t be renewed right now.')}</Notice> : null}
      {plans.length ? <PlanPicker plans={plans} value={days} onChange={selectDays} name={`renew-${lease.id}`} /> : null}
      {chosen && capabilities.length ? (
        <CapabilityPicker offers={capabilities} days={chosen.days} value={capability} current={currentCapability} onChange={selectCapability} />
      ) : null}
      {currentTierUnavailable ? (
        <Notice role="alert">
          {L(`当前档位「${capabilityLabel(currentCapability)}」已暂停售卖，请手动选择新档位后再续租。`,
            `Your current tier (${capabilityLabel(currentCapability)}) is unavailable. Choose a new tier explicitly before renewing.`)}
        </Notice>
      ) : null}
      {isDowngrade && selectedOffer ? (
        <Notice role="alert">
          <div style={{ display: 'grid', gap: 8 }}>
            <span>
              {currentCapability === 'VOICE'
                ? L(`降档为「${capabilityLabel(selectedOffer.code)}」将停用并吊销当前语音 SIP 凭证及高档权益。`,
                  `Downgrading to ${capabilityLabel(selectedOffer.code)} will revoke your active VOICE SIP credentials and higher-tier capabilities.`)
                : L(`降档为「${capabilityLabel(selectedOffer.code)}」将移除当前「${capabilityLabel(currentCapability)}」高档权益。`,
                  `Downgrading to ${capabilityLabel(selectedOffer.code)} will remove your current ${capabilityLabel(currentCapability)} capabilities.`)}
            </span>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', fontSize: 13 }}>
              <input type="checkbox" checked={confirmDowngrade} onChange={e => setConfirmDowngrade(e.target.checked)} />
              <span>{L('我已确认降档并知晓权益变更', 'I confirm this downgrade and understand the capability change')}</span>
            </label>
          </div>
        </Notice>
      ) : null}
      {chosen ? <span>{L(`续租后到期：`, `New end date: `)}<strong>{dateText(chosen.newExpiresAt)}</strong></span> : null}
      {renew.isError ? <Notice role="alert">{errorText(renew.error)}</Notice> : null}
      <Balance />
    </Dialog>
  );
}

function PackDialog({ lease, open, onClose }: { lease: OwnlineLease; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [size, setSize] = useState<number | null>(null);
  const [key, setKey] = useState(newKey);
  const after = useAfterOrder(lease);
  const packs = useQuery({ queryKey: ['packs'], queryFn: ({ signal }) => api.packs(signal), enabled: open, retry: false });
  const available = (packs.data ?? []).filter(pack => pack.points !== null);
  const chosen = available.find(pack => pack.size === size) ?? null;
  const buy = useMutation({
    mutationFn: () => api.buyPack(lease.id, { size: chosen!.size }, key),
    onSuccess: async () => { setKey(newKey()); await after(); toast(L('短信包已提交，到账后额度会自动增加', 'Pack ordered; the allowance updates once applied'), 'signal'); onClose(); },
  });
  const notOpen = packs.isError && isNotOpen(packs.error);
  return (
    <Dialog open={open} onClose={onClose} title={L('加购短信包', 'Add messages')}
      footer={<>
        <Button variant="outline" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={!chosen || buy.isPending || notOpen} onClick={() => buy.mutate()}>{chosen ? L(`购买 ${usd(chosen.points)}`, `Buy for ${usd(chosen.points)}`) : L('选择数量', 'Choose a size')}</Button>
      </>}>
      <QuotaTicks quota={lease.quota} />
      {packs.isPending ? <Pulse label={L('正在读取', 'Loading')} /> : null}
      {notOpen ? <ComingSoon>{L('短信包暂未开放，开放后可以在这里直接购买。', 'Message packs aren’t open yet; you’ll buy them here once they are.')}</ComingSoon> : null}
      {packs.isError && !notOpen ? <Notice role="alert">{errorText(packs.error)}</Notice> : null}
      {available.length ? (
        <div className="dx-presets" role="radiogroup" aria-label={L('短信包', 'Packs')}>
          {available.map(pack => (
            <button key={pack.size} type="button" role="radio" aria-checked={size === pack.size} className="dx-area" aria-pressed={size === pack.size} onClick={() => setSize(pack.size)}>
              <span className="dx-area__code">{pack.size}</span><span className="dx-area__meta" style={{ fontSize: 13 }}>{usd(pack.points)}</span>
            </button>
          ))}
        </div>
      ) : null}
      <span className="dx-muted" style={{ fontSize: 14 }}>{L('短信包只用于这个号码，到账后额度累加，到期不退。', 'Packs apply to this number only, add to the allowance and are non-refundable.')}</span>
      {buy.isError ? <Notice role="alert">{errorText(buy.error)}</Notice> : null}
      <Balance />
    </Dialog>
  );
}

/** Paid hold (task T2, backend 062): extends how long the number stays yours; no receiving period is added. */
function HoldDialog({ lease, open, onClose }: { lease: OwnlineLease; open: boolean; onClose: () => void }) {
  const toast = useToast();
  const [days, setDays] = useState<number | null>(null);
  const [key, setKey] = useState(newKey);
  const after = useAfterOrder(lease);
  const options = useQuery({ queryKey: ['hold-options', lease.id], queryFn: ({ signal }) => api.holdOptions(lease.id, signal), enabled: open, retry: false });
  const plans = options.data?.options ?? [];
  useEffect(() => { if (days === null && plans.length) setDays(plans.slice().sort((a, b) => a.days - b.days)[0]!.days); }, [plans, days]);
  const chosen = plans.find(plan => plan.days === days) ?? null;
  const hold = useMutation({
    mutationFn: () => api.extendHold(lease.id, { planDays: chosen!.days, quoteVersion: chosen!.quoteVersion }, key),
    onSuccess: async () => {
      setKey(newKey()); await after(); void options.refetch();
      toast(L(`已保号，保留到 ${chosen ? dateText(chosen.newHoldUntil) : ''}`, `Kept until ${chosen ? dateText(chosen.newHoldUntil) : ''}`), 'signal'); onClose();
    },
  });
  const notOpen = options.isError && isNotOpen(options.error);
  return (
    <Dialog open={open} onClose={onClose} title={L('保号', 'Keep this number')}
      footer={<>
        <Button variant="outline" onClick={onClose}>{L('取消', 'Cancel')}</Button>
        <Button disabled={!chosen || hold.isPending || !options.data?.available} onClick={() => hold.mutate()}>
          {hold.isPending ? L('处理中', 'Working') : chosen ? L(`保号 ${chosen.days} 天 · ${usd(chosen.points)}`, `Keep ${chosen.days} days · ${usd(chosen.points)}`) : L('选择时长', 'Choose a length')}
        </Button>
      </>}>
      <p style={{ margin: 0 }}>{L('暂时不需要收码，但想把号码一直留着？保号期间号码只属于你，不会给别人。', 'Not using it for now but want to keep it? While kept, the number stays yours.')}</p>
      {options.isPending ? <Pulse label={L('正在读取价格', 'Loading prices')} /> : null}
      {notOpen ? <ComingSoon>{L('保号暂未开放。', 'Keeping numbers isn’t open yet.')}</ComingSoon> : null}
      {options.isError && !notOpen ? <Notice role="alert">{errorText(options.error)}</Notice> : null}
      {options.isSuccess && !options.data.available ? <Notice>{L(`这个号码现在不能保号（最长可保留 ${options.data.maxDays} 天）。`, `This number can’t be kept right now (up to ${options.data.maxDays} days).`)}</Notice> : null}
      {plans.length ? (
        <div className="dx-presets" role="radiogroup" aria-label={L('保号时长', 'Hold length')}>
          {plans.slice().sort((a, b) => a.days - b.days).map(plan => (
            <button key={plan.days} type="button" role="radio" aria-checked={days === plan.days} aria-pressed={days === plan.days} className="dx-area" onClick={() => setDays(plan.days)}>
              <span className="dx-area__code">{plan.days}</span><span className="dx-area__meta" style={{ fontSize: 13 }}>{L(`天 · ${usd(plan.points)}`, `days · ${usd(plan.points)}`)}</span>
            </button>
          ))}
        </div>
      ) : null}
      {chosen ? <span>{L('保号后保留到：', 'Kept until: ')}<strong>{dateText(chosen.newHoldUntil)}</strong></span> : null}
      <Notice>{L('保号期间不能收短信，也不会转发。想收码时正常续租即可。', 'Texts are not received or forwarded while kept. Renew whenever you need codes again.')}</Notice>
      <span className="dx-muted" style={{ fontSize: 14 }}>{L(`当前保留到 ${dateText(lease.holdUntil)}。`, `Currently kept until ${dateText(lease.holdUntil)}.`)}</span>
      {hold.isError ? <Notice role="alert">{errorText(hold.error)}</Notice> : null}
      <Balance />
    </Dialog>
  );
}
