import { useEffect, useRef, useState } from 'react';
import { BadgeCheck, Download, KeyRound, MessageSquareText, RefreshCw, Send, TimerReset, Users, XCircle } from 'lucide-react';
import type { z } from 'zod';
import { ownlineAdminOtpPlatformInputSchema, type ownlineAdminOtpPlatformSchema, type OwnlineAdminOtpOrder, type OwnlineAdminOtpPlatformInput, type OwnlineAdminShopFilter } from '@westripa/contracts/ownline';
import { api, errorText } from '../api';
import { Chips, Dot, Empty, Kpi, PageHead, Pill, SearchField, SkeletonRows, exportCsv, useAgo, useQueryParam, type ChipItem, type Tone } from '../console/kit';
import { L } from '../i18n';
import { centsFromInput, dollarsForInput, usd } from '../money';
import { Button, CopyButton, ErrorBox, Field, Modal, Notice, formatPhone, formatTime, go, useLoad, useTitle } from '../ui';
import { parseShopFilterParam, ShopBadge, ShopScopeSelect } from './ShopScopeSelect';

type AdminShopOption = Awaited<ReturnType<typeof api.adminShops>>['items'][number];

type OtpView = 'platforms' | 'orders' | 'sms';
const VIEWS: ChipItem<OtpView>[] = [
  { value: 'platforms', label: L('平台定价与开关', 'Platform pricing and availability') },
  { value: 'orders', label: L('一次性接码订单', 'One-time code orders') },
  { value: 'sms', label: L('入站接码流水', 'Inbound SMS') },
];

const OTP_STATUS = {
  WAITING: { label: L('等待中', 'Waiting'), tone: 'info' },
  SUCCESS: { label: L('已收到', 'Received'), tone: 'ok' },
  FAILED: { label: L('未收到', 'Not received'), tone: 'bad' },
} satisfies Record<OwnlineAdminOtpOrder['status'], { label: string; tone: Tone }>;
type OtpStatusFilter = keyof typeof OTP_STATUS | '';
const OTP_STATUS_FILTERS: ChipItem<OtpStatusFilter>[] = [
  { value: '', label: L('全部', 'All') },
  { value: 'WAITING', ...OTP_STATUS.WAITING },
  { value: 'SUCCESS', ...OTP_STATUS.SUCCESS },
  { value: 'FAILED', ...OTP_STATUS.FAILED },
];

const SMS_USAGE = {
  LEASE: { label: L('租号', 'Rental'), tone: 'ok' },
  HEROSMS: { label: 'HeroSMS', tone: 'info' },
  NONE: { label: L('无人租用', 'Unrented'), tone: 'mute' },
} satisfies Record<string, { label: string; tone: Tone }>;
type SmsUsageFilter = keyof typeof SMS_USAGE | '';
const SMS_USAGE_FILTERS: ChipItem<SmsUsageFilter>[] = [
  { value: '', label: L('全部', 'All') },
  { value: 'LEASE', ...SMS_USAGE.LEASE },
  { value: 'HEROSMS', ...SMS_USAGE.HEROSMS },
  { value: 'NONE', ...SMS_USAGE.NONE },
];
const SMS_CODE_FILTERS: ChipItem<'' | '1'>[] = [
  { value: '', label: L('全部短信', 'All SMS') },
  { value: '1', label: L('只看验证码', 'Codes only') },
];

export function AdminOtp({ shops }: { shops?: AdminShopOption[] } = {}) {
  const title = L('验证码', 'Codes');
  useTitle(title);
  const viewParam = useQueryParam('view');
  const searchParam = useQueryParam('search');
  const shopParam = useQueryParam('shopId');
  const view: OtpView = viewParam === 'orders' || viewParam === 'sms' || viewParam === 'platforms' ? viewParam : searchParam ? 'sms' : 'platforms';
  const changeView = (next: OtpView) => {
    if (next === view) return;
    const params = new URLSearchParams(window.location.search);
    params.set('view', next);
    go(`/admin/otp?${params}`);
  };
  return <>
    <PageHead title={title} actions={<Chips label={L('接码管理视图', 'Code management views')} items={VIEWS} value={view} onChange={changeView} />} />
    {view === 'platforms' ? <OtpPlatforms /> : view === 'orders' ? <OtpOrders key={searchParam} initialSearch={searchParam} /> : <OtpMessages key={`${searchParam}:${shopParam}`} initialSearch={searchParam} initialShopId={shopParam} shops={shops} />}
  </>;
}

export function AdminSmsHistory({ shops }: { shops?: AdminShopOption[] } = {}) {
  const title = L('历史短信', 'SMS history');
  useTitle(title);
  const searchParam = useQueryParam('search');
  const shopParam = useQueryParam('shopId');
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={title}
      lead={L('全量历史入站短信（含租号、HeroSMS 与无人租用号码收到的短信正文和验证码）。支持按店铺范围、用途与关键词筛选。', 'Full inbound SMS history across rentals, HeroSMS, and unrented numbers. Filter by shop scope, usage, or keywords.')}
      actions={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin/deliveries"><Send size={14} aria-hidden="true" />{L('投递状态与重试', 'Delivery logs')}</a>} />
    <OtpMessages key={`${searchParam}:${shopParam}`} initialSearch={searchParam} initialShopId={shopParam} shops={shops} />
  </>;
}

type Platform = z.infer<typeof ownlineAdminOtpPlatformSchema>;

function OtpPlatforms() {
  const platforms = useLoad(api.adminOtpPlatforms, [], 30_000);
  const [editing, setEditing] = useState<Platform | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>();
  const [updated, setUpdated] = useState<Platform | null>(null);
  const [savedItems, setSavedItems] = useState<{ before: typeof platforms.data; items: Platform[] }>();
  const stale = updated && platforms.data?.items.some(item => item.id === updated.id && item.version < updated.version);
  const items = savedItems && (savedItems.before === platforms.data || stale) ? savedItems.items : platforms.data?.items;
  const disabled = busyId !== null;

  const save = async (platform: Platform, input: OwnlineAdminOtpPlatformInput) => {
    setBusyId(platform.id);
    setError(undefined);
    setUpdated(null);
    try {
      const result = await api.updateAdminOtpPlatform(platform.id, input);
      setSavedItems({ before: platforms.data, items: result.items });
      setUpdated(result.items.find(item => item.id === platform.id) ?? null);
      setEditing(null);
      platforms.reload();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusyId(null);
    }
  };

  const closeEditor = () => {
    if (disabled) return;
    setEditing(null);
    setError(undefined);
  };

  return <section className="oc-panel">
    <div className="oc-toolbar">
      {items && <span className="ol-muted">{L(`${items.length} 个平台`, `${items.length} platforms`)}</span>}
      <span className="oc-grow" />
      <Button size="sm" variant="ghost" disabled={platforms.loading || disabled} onClick={platforms.reload}><RefreshCw size={14} aria-hidden="true" />{L('刷新', 'Refresh')}</Button>
    </div>
    {updated && <div className="oc-panel-body"><Notice tone="good">{L(`${updated.name} 已保存，当前报价版本 v${updated.version}。`, `${updated.name} saved. Current quote version v${updated.version}.`)}</Notice></div>}
    {Boolean(error) && !editing && <div className="oc-panel-body"><ErrorBox error={error} /></div>}
    {Boolean(platforms.error) && <div className="oc-panel-body"><ErrorBox error={platforms.error} onRetry={platforms.reload} /></div>}
    {!items ? (!platforms.error && <div className="oc-panel-body"><SkeletonRows rows={6} /></div>) : !items.length ?
      <Empty icon={KeyRound} title={L('暂无接码平台', 'No code platforms')} /> : <div className="oc-table-wrap">
        <table className="ol-table">
          <thead><tr>
            <th>{L('平台', 'Platform')}</th><th>{L('单价 (USD)', 'Price (USD)')}</th><th>{L('在途', 'In progress')}</th><th>{L('成交', 'Completed')}</th><th>{L('失败', 'Failed')}</th>
            <th>{L('上架状态', 'Availability')}</th><th>{L('报价版本', 'Quote version')}</th><th>{L('操作', 'Actions')}</th>
          </tr></thead>
          <tbody>{items.map(platform => <tr key={platform.id}>
            <td><span className="oc-cell-main">{platform.name}</span><span className="oc-cell-sub oc-mono">{platform.id}</span></td>
            <td className="oc-mono">{usd(platform.points)}</td>
            <td className="oc-mono">{platform.waiting}</td><td className="oc-mono">{platform.sold}</td><td className="oc-mono">{platform.failed}</td>
            <td><Dot tone={platform.enabled ? 'ok' : 'mute'}>{platform.enabled ? L('已上架', 'Listed') : L('已下架', 'Unlisted')}</Dot></td>
            <td className="oc-mono">v{platform.version}</td>
            <td><div className="ol-row" style={{ gap: 6 }}>
              <Button size="sm" variant="ghost" disabled={disabled} aria-haspopup="dialog" aria-label={L(`修改 ${platform.name} 的价格`, `Edit ${platform.name} price`)} onClick={() => { setError(undefined); setEditing(platform); }}>{L('改价', 'Edit price')}</Button>
              <Button size="sm" variant="ghost" disabled={disabled} aria-label={platform.enabled ? L(`下架 ${platform.name}`, `Unlist ${platform.name}`) : L(`上架 ${platform.name}`, `List ${platform.name}`)} onClick={() => void save(platform, { enabled: !platform.enabled })}>
                {busyId === platform.id ? L('保存中…', 'Saving…') : platform.enabled ? L('下架', 'Unlist') : L('上架', 'List')}
              </Button>
            </div></td>
          </tr>)}</tbody>
        </table>
      </div>}
    {editing && <PlatformPriceModal platform={editing} busy={disabled} error={error} onClose={closeEditor} onSave={input => void save(editing, input)} />}
  </section>;
}

function PlatformPriceModal({ platform, busy, error, onClose, onSave }: {
  platform: Platform; busy: boolean; error: unknown; onClose: () => void; onSave: (input: OwnlineAdminOtpPlatformInput) => void;
}) {
  const [price, setPrice] = useState(dollarsForInput(platform.points));
  const points = centsFromInput(price);
  const parsed = ownlineAdminOtpPlatformInputSchema.safeParse({ points });
  const canSave = !busy && parsed.success && points !== platform.points;
  return <Modal title={L(`修改 ${platform.name} 的价格`, `Edit ${platform.name} price`)} desc={L(`当前单价 ${usd(platform.points)} · 报价版本 v${platform.version}`, `Current price ${usd(platform.points)} · quote version v${platform.version}`)} onClose={onClose}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button><Button type="submit" form="admin-otp-price" disabled={!canSave}>{busy ? L('保存中…', 'Saving…') : L('保存价格', 'Save price')}</Button></>}>
    <form id="admin-otp-price" onSubmit={event => { event.preventDefault(); if (canSave && parsed.success) onSave(parsed.data); }}>
      <Field label={L('新单价（美元）', 'New price (USD)')} hint={L('请输入 $0.01 至 $1,000.00，最多两位小数。', 'Enter $0.01 to $1,000.00 with up to two decimal places.')}>
        <input autoFocus className="ol-input oc-mono" inputMode="decimal" value={price} onChange={event => setPrice(event.target.value)} maxLength={16} disabled={busy} />
      </Field>
      {Boolean(error) && <Notice tone="bad">{errorText(error)}</Notice>}
    </form>
  </Modal>;
}

function useOtpSearch(initialSearch: string) {
  const [term, setTerm] = useState(initialSearch);
  const [search, setSearch] = useState(initialSearch.trim());
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(term.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [term]);
  return { term, setTerm, search };
}

type CursorPage<T> = { items: T[]; nextCursor: string | null };
function useOtpCursorList<T>(queryKey: string, load: (cursor: string | null, signal: AbortSignal) => Promise<CursorPage<T>>) {
  const first = useLoad(async signal => ({ queryKey, page: await load(null, signal) }), [queryKey]);
  const firstPage = first.data?.queryKey === queryKey ? first.data.page : undefined;
  const [later, setLater] = useState<{ first: CursorPage<T>; page: CursorPage<T>; busy: boolean; error?: unknown }>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, [firstPage]);
  const current = later?.first === firstPage ? later : undefined;
  const page = current?.page ?? firstPage;
  const more = async () => {
    if (!firstPage || !page?.nextCursor || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setLater({ first: firstPage, page, busy: true });
    try {
      const next = await load(page.nextCursor, controller.signal);
      if (!controller.signal.aborted) setLater({ first: firstPage, page: { items: [...page.items, ...next.items], nextCursor: next.nextCursor }, busy: false });
    } catch (error) {
      if (!controller.signal.aborted) setLater({ first: firstPage, page, busy: false, error });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  };
  return { ...first, items: page?.items, hasMore: Boolean(page?.nextCursor), busy: Boolean(current?.busy), moreError: current?.error, more };
}

function More({ list }: { list: { hasMore: boolean; busy: boolean; moreError?: unknown; more: () => Promise<void> } }) {
  if (list.moreError) return <div className="oc-panel-body"><ErrorBox error={list.moreError} onRetry={() => void list.more()} /></div>;
  return list.hasMore ? <div className="oc-pager" style={{ justifyContent: 'center' }}><Button size="sm" variant="ghost" disabled={list.busy} onClick={() => void list.more()}>{list.busy ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button></div> : null;
}

function OtpOrders({ initialSearch }: { initialSearch: string }) {
  const [status, setStatus] = useState<OtpStatusFilter>('');
  const [platform, setPlatform] = useState('');
  const [selected, setSelected] = useState<OwnlineAdminOtpOrder | null>(null);
  const [cancelling, setCancelling] = useState<OwnlineAdminOtpOrder | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { term, setTerm, search } = useOtpSearch(initialSearch);
  const platforms = useLoad(api.adminOtpPlatforms);
  const orders = useOtpCursorList(JSON.stringify([status, platform, search]), (cursor, signal) => api.adminOtpOrders({ status, platform, search, cursor }, signal));
  const summary = useLoad(signal => api.adminOtpOrders({ limit: 1 }, signal), [], 30_000);
  const ago = useAgo();
  const items = orders.items ?? [];
  const today = summary.data?.today;
  const exportOrders = () => exportCsv('ownline-otp.csv', [[L('时间', 'Time'), L('订单号', 'Order no.'), L('平台', 'Platform'), L('号码', 'Number'), L('买家', 'Buyer'), L('邮箱', 'Email'), L('验证码', 'Code'), L('发件人', 'Sender'), L('状态', 'Status'), L('金额 (USD)', 'Amount (USD)')],
    ...items.map(order => [order.createdAt, order.orderNo, order.platformName, order.number, order.buyer?.publicNo, order.buyer?.email, order.code, order.sender, OTP_STATUS[order.status].label, dollarsForInput(order.points)])]);

  return <>
    {notice && <div style={{ marginBottom: 14 }}><Notice tone="good">{notice}</Notice></div>}
    <div className="oc-kpis">
      <Kpi label={L('今日已收到', 'Received today')} icon={BadgeCheck} tone="ok" value={today?.success} />
      <Kpi label={L('今日订单待接码', 'Today’s orders awaiting codes')} icon={TimerReset} tone="info" value={today?.waiting} />
      <Kpi label={L('今日未收到', 'Not received today')} icon={XCircle} tone="bad" value={today?.failed} />
      <Kpi label={L('今日买家', 'Buyers today')} icon={Users} tone="info" value={today?.buyers} />
    </div>
    <section className="oc-panel">
      <div className="oc-toolbar">
        <Chips label={L('按状态筛选', 'Filter by status')} items={OTP_STATUS_FILTERS} value={status} onChange={setStatus} />
        <span className="oc-grow" />
        <select className="oc-select" aria-label={L('平台', 'Platform')} value={platform} onChange={event => setPlatform(event.target.value)}>
          <option value="">{L('全部平台', 'All platforms')}</option>
          {platforms.data?.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <SearchField value={term} onChange={setTerm} placeholder={L('号码、订单号、U 号或邮箱', 'Number, order no., U-ID or email')} />
        <Button size="sm" variant="ghost" disabled={!items.length} onClick={exportOrders}><Download size={15} aria-hidden="true" />{L('导出', 'Export')}</Button>
      </div>
      {Boolean(platforms.error) && <div className="oc-panel-body"><ErrorBox error={platforms.error} onRetry={platforms.reload} /></div>}
      {orders.error ? <div className="oc-panel-body"><ErrorBox error={orders.error} onRetry={orders.reload} /></div> : !orders.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={KeyRound} title={L('没有接码记录', 'No code orders')} desc={search || status || platform ? L('换个条件试试。', 'Try different filters.') : undefined} /> :
        <div className="oc-table-wrap"><table className="ol-table">
          <thead><tr><th>{L('时间', 'Time')}</th><th>{L('平台', 'Platform')}</th><th>{L('号码', 'Number')}</th><th>{L('买家', 'Buyer')}</th><th>{L('验证码', 'Code')}</th><th>{L('发件人', 'Sender')}</th><th>{L('状态', 'Status')}</th><th style={{ textAlign: 'right' }}>{L('金额', 'Amount')}</th><th /></tr></thead>
          <tbody>{items.map(order => <tr key={order.id}>
            <td title={formatTime(order.createdAt)}>{ago(order.createdAt)}<span className="oc-cell-sub"><Button size="sm" variant="quiet" className="oc-mono" aria-haspopup="dialog" onClick={() => setSelected(order)}>{order.orderNo}</Button></span></td>
            <td>{order.platformName}</td>
            <td className="oc-num">{formatPhone(order.number)}</td>
            <td>{order.buyer ? <><a href={`/admin/users?search=${encodeURIComponent(order.buyer.publicNo)}`}>{order.buyer.publicNo}</a><span className="oc-cell-sub">{order.buyer.email}</span></> : <span className="ol-muted">—</span>}</td>
            <td><OtpCode code={order.code} />{order.codeReceivedAt && <span className="oc-cell-sub" title={formatTime(order.codeReceivedAt)}>{ago(order.codeReceivedAt)}</span>}</td>
            <td className="oc-mono" style={{ fontSize: 12, maxWidth: 160, overflow: 'hidden', textOverflow: 'ellipsis' }} title={order.sender ?? undefined}>{order.sender ?? '—'}</td>
            <td><Dot tone={OTP_STATUS[order.status].tone}>{OTP_STATUS[order.status].label}</Dot></td>
            <td className="oc-mono" style={{ textAlign: 'right' }}>{usd(order.points)}</td>
            <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
              {order.status === 'WAITING' && <Button size="sm" variant="danger" onClick={() => setCancelling(order)}>{L('强退/取消', 'Force cancel')}</Button>}
            </td>
          </tr>)}</tbody>
        </table></div>}
      <More list={orders} />
    </section>
    {selected && <OtpOrderDetail order={selected} onClose={() => setSelected(null)} onCancel={order => { setSelected(null); setCancelling(order); }} />}
    {cancelling && <CancelOtpOrderModal order={cancelling} onClose={() => setCancelling(null)} onDone={res => {
      setCancelling(null);
      setNotice(L(`已强退接码订单 ${cancelling.orderNo}，退回 ${usd(res.refundedPoints)}。`, `Cancelled OTP order ${cancelling.orderNo}; refunded ${usd(res.refundedPoints)}.`));
      orders.reload();
      summary.reload();
    }} />}
  </>;
}

function OtpOrderDetail({ order, onClose, onCancel }: { order: OwnlineAdminOtpOrder; onClose: () => void; onCancel: (order: OwnlineAdminOtpOrder) => void }) {
  const status = OTP_STATUS[order.status];
  return <Modal title={order.orderNo} desc={L('一次性接码订单', 'One-time code order')} onClose={onClose}
    footer={<>{order.status === 'WAITING' && <Button variant="danger" onClick={() => onCancel(order)}>{L('强退/取消并退费', 'Force cancel & refund')}</Button>}<Button variant="ghost" autoFocus onClick={onClose}>{L('关闭', 'Close')}</Button></>}>
    <dl className="ol-kv">
      <dt>{L('平台', 'Platform')}</dt><dd>{order.platformName}</dd>
      <dt>{L('号码', 'Number')}</dt><dd className="oc-mono">{formatPhone(order.number)}</dd>
      <dt>{L('买家', 'Buyer')}</dt><dd>{order.buyer ? <><a href={`/admin/users?search=${encodeURIComponent(order.buyer.publicNo)}`}>{order.buyer.publicNo}</a>{' · '}{order.buyer.email}{order.buyer.displayName && ` · ${order.buyer.displayName}`}</> : '—'}</dd>
      <dt>{L('状态', 'Status')}</dt><dd><Pill tone={status.tone}>{status.label}</Pill></dd>
      <dt>{L('金额', 'Amount')}</dt><dd className="oc-mono">{usd(order.points)}</dd>
      <dt>{L('验证码', 'Code')}</dt><dd><OtpCode code={order.code} /></dd>
      <dt>{L('发件人', 'Sender')}</dt><dd className="oc-mono">{order.sender ?? '—'}</dd>
      <dt>{L('创建时间', 'Created')}</dt><dd className="oc-mono">{formatTime(order.createdAt)}</dd>
      <dt>{L('验证码接收时间', 'Code received')}</dt><dd className="oc-mono">{formatTime(order.codeReceivedAt)}</dd>
      <dt>{L('等码截止时间', 'Code deadline')}</dt><dd className="oc-mono">{formatTime(order.expiresAt)}</dd>
    </dl>
  </Modal>;
}

function CancelOtpOrderModal({ order, onClose, onDone }: {
  order: OwnlineAdminOtpOrder;
  onClose: () => void;
  onDone: (res: Awaited<ReturnType<typeof api.cancelAdminOtpOrder>>) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = async () => {
    if (busy || reason.trim().length < 3) return;
    setBusy(true); setError(null);
    try {
      const res = await api.cancelAdminOtpOrder(order.id, reason.trim());
      onDone(res);
    } catch (failure) { setError(failure); setBusy(false); }
  };
  return <Modal title={L(`强退接码订单 ${order.orderNo}`, `Force-cancel OTP order ${order.orderNo}`)} desc={`${order.platformName} · ${formatPhone(order.number)}`} seal="退"
    onClose={() => { if (!busy) onClose(); }}
    footer={<><Button variant="ghost" disabled={busy} onClick={onClose}>{L('取消', 'Cancel')}</Button>
      <Button variant="danger" disabled={busy || reason.trim().length < 3} onClick={() => void submit()}>{busy ? L('处理中…', 'Cancelling…') : L('确认强退并退费', 'Confirm cancel & refund')}</Button></>}>
    <div className="ol-stack">
      <Notice tone="warn">{L(`将把此 WAITING 接码订单强制结束为 FAILED，并把 ${usd(order.points)} 原路退回买家余额，同时释放号码等待占用。`, `Force-terminates this WAITING order as FAILED, refunds ${usd(order.points)} to the buyer, and releases the number lock.`)}</Notice>
      <Field label={L('原因（至少 3 个字，记入审计）', 'Reason (min 3 chars, audited)')}>
        <textarea className="ol-textarea" rows={2} maxLength={500} value={reason} placeholder={L('例如：上游收不到码 / 买家反馈异常', 'e.g. upstream SMS timeout / buyer support request')} onChange={e => setReason(e.target.value)} />
      </Field>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  </Modal>;
}

function OtpCode({ code }: { code: string | null }) {
  return code ? <span className="ol-row" style={{ display: 'inline-flex', gap: 6 }}><b className="oc-mono">{code}</b><CopyButton text={code} kind="code" /></span> : <span className="ol-muted">—</span>;
}

function OtpMessages({ initialSearch, initialShopId, shops }: { initialSearch: string; initialShopId?: string; shops?: AdminShopOption[] }) {
  const [usage, setUsage] = useState<SmsUsageFilter>('');
  const [onlyCodes, setOnlyCodes] = useState<'' | '1'>('');
  const [shopId, setShopId] = useState<OwnlineAdminShopFilter>(() => parseShopFilterParam(initialShopId, 'ALL'));
  const { term, setTerm, search } = useOtpSearch(initialSearch);
  const list = useOtpCursorList(JSON.stringify([usage, onlyCodes, shopId, search]), (cursor, signal) => api.adminOtpMessages({ usage, code: onlyCodes, shopId, search, cursor }, signal));
  const summary = useLoad(signal => api.adminOtpMessages({ shopId, limit: 1 }, signal), [shopId], 30_000);
  const ago = useAgo();
  const items = list.items ?? [];
  const today = summary.data?.today;
  const exportMessages = () => exportCsv('ownline-sms.csv', [[L('时间', 'Time'), L('店铺', 'Shop'), L('号码', 'Number'), L('用途', 'Use'), L('买家', 'Buyer'), L('邮箱', 'Email'), L('验证码', 'Code'), L('发件人', 'Sender'), L('内容', 'Text')],
    ...items.map(message => [message.receivedAt, message.shopName ?? '', message.number, SMS_USAGE[message.usage].label, message.buyer?.publicNo, message.buyer?.email, message.code, message.sender, message.body])]);

  return <>
    <div className="oc-kpis">
      <Kpi label={L('今日短信', 'SMS today')} icon={MessageSquareText} tone="info" value={today?.total} />
      <Kpi label={L('今日验证码', 'Codes today')} icon={KeyRound} tone="ok" value={today?.codes} />
      <Kpi label={L('今日租号短信', 'Rental SMS today')} icon={Users} tone="ok" value={today?.lease} />
      <Kpi label={L('今日 HeroSMS', 'HeroSMS today')} icon={Send} tone="info" value={today?.herosms} />
    </div>
    <section className="oc-panel">
      <div className="oc-toolbar" style={{ flexWrap: 'wrap', gap: 10 }}>
        <Chips label={L('按用途筛选', 'Filter by use')} items={SMS_USAGE_FILTERS} value={usage} onChange={setUsage} />
        <Chips label={L('验证码', 'Codes')} items={SMS_CODE_FILTERS} value={onlyCodes} onChange={setOnlyCodes} />
        <span className="oc-grow" />
        <ShopScopeSelect value={shopId} onChange={setShopId} shops={shops} />
        <SearchField value={term} onChange={setTerm} placeholder={L('号码、正文、验证码、发件人、U 号或邮箱', 'Number, text, code, sender, U-ID or email')} />
        <Button size="sm" variant="ghost" disabled={!items.length} onClick={exportMessages}><Download size={15} aria-hidden="true" />{L('导出', 'Export')}</Button>
      </div>
      {list.error ? <div className="oc-panel-body"><ErrorBox error={list.error} onRetry={list.reload} /></div> : !list.items ? <div className="oc-panel-body"><SkeletonRows rows={6} /></div> : !items.length ? <Empty icon={MessageSquareText} title={L('没有短信', 'No SMS')} desc={search || usage || onlyCodes || shopId !== 'ALL' ? L('换个条件试试。', 'Try different filters.') : undefined} /> :
        <div className="oc-table-wrap"><table className="ol-table">
          <thead><tr><th>{L('时间', 'Time')}</th><th>{L('店铺', 'Shop')}</th><th>{L('号码', 'Number')}</th><th>{L('用途', 'Use')}</th><th>{L('验证码', 'Code')}</th><th>{L('发件人', 'Sender')}</th><th>{L('内容', 'Text')}</th></tr></thead>
          <tbody>{items.map(message => <tr key={message.id}>
            <td title={formatTime(message.receivedAt)}>{ago(message.receivedAt)}</td>
            <td>{message.shopName || message.shopKind ? <ShopBadge shopId={message.shopId} shopName={message.shopName} shopKind={message.shopKind} shopStatus={message.shopStatus} /> : <span className="ol-muted">—</span>}</td>
            <td className="oc-num">{formatPhone(message.number)}</td>
            <td><Dot tone={SMS_USAGE[message.usage].tone}>{SMS_USAGE[message.usage].label}</Dot>{message.buyer ? <span className="oc-cell-sub"><a href={`/admin/users?search=${encodeURIComponent(message.buyer.publicNo)}`}>{message.buyer.publicNo}</a> {message.buyer.email}</span> : message.herosms ? <span className="oc-cell-sub">#{message.herosms.activationId} {message.herosms.service}</span> : null}</td>
            <td><OtpCode code={message.code} /></td>
            <td className="oc-mono" style={{ fontSize: 12, maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis' }} title={message.sender ?? undefined}>{message.sender ?? '—'}</td>
            <td style={{ fontSize: 13, maxWidth: 360, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message.body ?? <span className="ol-muted">—</span>}</td>
          </tr>)}</tbody>
        </table></div>}
      <More list={list} />
    </section>
  </>;
}
