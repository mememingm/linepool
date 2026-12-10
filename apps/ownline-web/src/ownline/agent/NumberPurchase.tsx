import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, PackagePlus, RefreshCw, ShoppingCart } from 'lucide-react';
import { ownlinePurchaseQuoteSchema, type OwnlinePurchaseOrder, type OwnlinePurchasePlan, type OwnlinePurchaseQuote } from '@linepool/contracts/ownline';
import { OwnlineApiError, api, errorText, idempotencyKey } from '../api';
import { Button, ErrorBox, Modal, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';
import { Empty, PageHead, Panel, Pill, SkeletonRows, type Tone } from '../console/kit';
import { L } from '../i18n';
import { PC_URL } from '../pc-url';
import './purchase.css';

/** PinClode amounts are micro-units: 1 USDT = 1,000,000. */
const money = (micro: number) => `$${(micro / 1_000_000).toFixed(2)}`;

const ORDER_STATUS: Record<string, { label: string; tone: Tone }> = {
  PROCESSING: { label: L('处理中', 'Processing'), tone: 'info' },
  COMPLETED: { label: L('已全部交付', 'Delivered'), tone: 'ok' },
  PARTIALLY_DELIVERED: { label: L('部分交付', 'Partly delivered'), tone: 'warn' },
  FAILED: { label: L('失败', 'Failed'), tone: 'bad' },
};
const ITEM_STATUS: Record<string, { label: string; tone: Tone }> = {
  PURCHASING: { label: L('购买中', 'Buying'), tone: 'info' },
  WAITING_FOR_PROVISIONING: { label: L('等待开通', 'Waiting'), tone: 'info' },
  WRITING: { label: L('写卡中', 'Writing card'), tone: 'info' },
  DELIVERED: { label: L('已交付', 'Delivered'), tone: 'ok' },
  ACTIVATION_FAILED: { label: L('激活失败 · 费用已退回', 'Activation failed · refunded'), tone: 'bad' },
  DELIVERY_CLOSED: { label: L('交付关闭', 'Closed'), tone: 'warn' },
  HOSTING_ENDED: { label: L('托管已结束', 'Hosting ended'), tone: 'mute' },
};
const statusOf = (map: Record<string, { label: string; tone: Tone }>, s: string) => map[s] ?? { label: s, tone: 'mute' as Tone };

const REASONS: Record<string, string> = {
  APPLICATION_PURCHASE_NOT_ALLOWED: L('号码服务还没有给本站开通买号权限。', 'The number service has not enabled purchasing for this site yet.'),
  INSUFFICIENT_BALANCE: L('号码服务账户余额不足，请先去号码服务充值。', 'Not enough balance on your number service account. Top it up there first.'),
  QUOTE_EXPIRED: L('报价已过期，请重新获取报价。', 'The quote expired. Get a new one.'),
  PRICE_CHANGED: L('价格有变化，请重新获取报价。', 'The price changed. Get a new quote.'),
  CAPACITY_CHANGED: L('可购数量有变化，请重新获取报价。', 'Availability changed. Get a new quote.'),
  PLAN_UNAVAILABLE: L('这个套餐暂时不能购买，请换一个。', 'This plan is unavailable right now; choose another.'),
  PC_CONNECTION_REFRESHING: L('号码服务授权正在自动续期，请几秒后再试。', 'The number service authorization is renewing; try again in a few seconds.'),
  PC_REAUTH_REQUIRED: L('号码服务授权已失效，请在「服务连接」重新授权。', 'The number service authorization expired. Re-authorize it under Service connection.'),
  PC_CONNECTION_REQUIRED: L('请先在「服务连接」授权号码服务。', 'Authorize the number service under Service connection first.'),
  PURCHASE_UNAVAILABLE: L('当前环境没有接入真实的号码服务，不能下单。', 'This environment is not connected to the real number service.'),
  PURCHASE_RESULT_UNKNOWN: L('号码服务没有及时回应，不确定是否已下单。再点一次只会查询这一单，不会重复购买。', 'The number service did not answer in time. Clicking again only checks this order — it will not buy twice.'),
  RATE_LIMITED: L('操作太频繁，请稍等片刻。', 'Too many requests; wait a moment.'),
};
const reasonText = (error: unknown) => error instanceof OwnlineApiError && REASONS[error.code] ? REASONS[error.code]
  : error instanceof Error ? error.message : errorText(error);
const blockText = (code: string) => REASONS[code] ?? code;

/** PinClode refused this quote outright; no order can exist for it. Everything else (lost answer, 429, renewal, re-auth) leaves the result unknown. */
const DEFINITE_REJECTION: Record<string, true> = {
  QUOTE_EXPIRED: true, PRICE_CHANGED: true, CAPACITY_CHANGED: true, PLAN_UNAVAILABLE: true,
  INSUFFICIENT_BALANCE: true, APPLICATION_PURCHASE_NOT_ALLOWED: true,
};
const QUOTE_INVALID: Record<string, true> = { QUOTE_EXPIRED: true, PRICE_CHANGED: true, CAPACITY_CHANGED: true };
function definiteRejection(error: unknown): error is OwnlineApiError {
  return error instanceof OwnlineApiError && DEFINITE_REJECTION[error.code] === true;
}

/** The quote and key of a confirmation whose answer never arrived, kept per agent account until the order result is definite. */
type PendingPurchase = { key: string; quote: OwnlinePurchaseQuote };
const pendingStorageKey = (accountId: string) => `ownline.agent.number-purchase.pending.v1:${accountId}`;
function readPending(accountId: string): PendingPurchase | null {
  const raw = localStorage.getItem(pendingStorageKey(accountId));
  if (raw === null) return null;
  try {
    const saved: unknown = JSON.parse(raw);
    if (!saved || typeof saved !== 'object' || !('key' in saved) || !('quote' in saved)) throw new Error('invalid pending purchase');
    if (typeof saved.key !== 'string' || !saved.key || saved.key.length > 120) throw new Error('invalid pending purchase');
    return { key: saved.key, quote: ownlinePurchaseQuoteSchema.parse(saved.quote) };
  } catch {
    // An unreadable record cannot replay the original key; drop it instead of blocking the page forever.
    try { localStorage.removeItem(pendingStorageKey(accountId)); } catch { /* storage may be unavailable */ }
    return null;
  }
}
/** Writes before the request: a lost answer or a closed tab then still has the original key. Throws when storage is unavailable. */
function savePending(accountId: string, pending: PendingPurchase) {
  localStorage.setItem(pendingStorageKey(accountId), JSON.stringify(pending));
}
/** Remove only this attempt, never a newer one another tab may have recorded. */
function clearPending(accountId: string, key: string) {
  try {
    const raw = localStorage.getItem(pendingStorageKey(accountId));
    if (raw === null) return;
    const saved: unknown = JSON.parse(raw);
    if (saved && typeof saved === 'object' && 'key' in saved && saved.key === key) localStorage.removeItem(pendingStorageKey(accountId));
  } catch { /* an unreadable record is cleared on the next read */ }
}

/**
 * 获取号码: buy numbers through the number service without leaving the workbench. PinClode quotes, charges the
 * agent's own PinClode balance and writes the cards; delivered numbers sync into the inventory. Renewal stays the
 * account owner's choice on PinClode.
 */
export function NumberPurchasePage({ accountId, onDelivered }: { accountId: string; onDelivered: () => void }) {
  useTitle(L('获取号码', 'Get numbers'));
  const plans = useLoad(signal => api.purchasePlans(signal), []);
  // A confirmation whose answer never arrived owns this page until its result is definite; it survives reloads.
  const [pending, setPending] = useState<PendingPurchase | null>(() => readPending(accountId));
  const [planId, setPlanId] = useState<string | null>(() => pending?.quote.planId ?? null);
  const [quantity, setQuantity] = useState(() => pending?.quote.quantity ?? 1);
  const [quote, setQuote] = useState<OwnlinePurchaseQuote | null>(() => pending?.quote ?? null);
  const [busy, setBusy] = useState<'quote' | 'order' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [placed, setPlaced] = useState<string | null>(null);
  const [listTick, setListTick] = useState(0);
  // One key per quote, kept across retries after a lost answer so PinClode replays the same order.
  const attempt = useRef<{ quoteId: string; key: string } | null>(pending ? { quoteId: pending.quote.quoteId, key: pending.key } : null);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const selection = useRef({ planId, quantity });
  selection.current = { planId, quantity };
  const quoteSeq = useRef(0);

  useEffect(() => { if (!planId && plans.data?.length) setPlanId(plans.data[0]!.planId); }, [plans.data, planId]);
  const plan = plans.data?.find(p => p.planId === planId) ?? null;

  const getQuote = async () => {
    if (!plan || pendingRef.current) return;
    const requested = { planId: plan.planId, quantity };
    const seq = ++quoteSeq.current;
    setBusy('quote'); setError(null); setQuote(null);
    try {
      const result = await api.purchaseQuote(requested);
      if (seq !== quoteSeq.current || pendingRef.current) return;
      const current = selection.current;
      if (current.planId !== requested.planId || current.quantity !== requested.quantity) return;
      if (result.planId !== requested.planId || result.quantity !== requested.quantity) {
        setError(new Error(L('报价与当前选择不一致，请重新获取报价。', 'The quote does not match your current choice; get a new quote.')));
        return;
      }
      setQuote(result);
    } catch (e) {
      if (seq === quoteSeq.current && !pendingRef.current) setError(e);
    } finally { if (seq === quoteSeq.current) setBusy(null); }
  };

  const placeOrder = async () => {
    if (!quote || busy || quote.planId !== planId || quote.quantity !== quantity) {
      if (quote && (quote.planId !== planId || quote.quantity !== quantity)) {
        setQuote(null);
        setError(new Error(L('当前选择与报价不一致，请重新获取报价。', 'Your choice and quote differ; get a new quote.')));
      }
      return;
    }
    const record: PendingPurchase = pending && pending.quote.quoteId === quote.quoteId ? pending
      : { key: attempt.current?.quoteId === quote.quoteId ? attempt.current.key : idempotencyKey(), quote };
    // Persist before sending: a lost answer or a closed tab must still find the original quote and key.
    try { savePending(accountId, record); }
    catch {
      // A key already held for this same attempt can still be replayed even if storage just became unavailable.
      if (pending?.key !== record.key) {
        setError(new Error(L('浏览器无法保存这一笔确认信息，请在允许本地存储后重试。', 'This browser could not save the pending confirmation. Allow local storage and try again.')));
        return;
      }
    }
    attempt.current = { quoteId: quote.quoteId, key: record.key };
    setPending(record);
    setBusy('order'); setError(null);
    try {
      const order = await api.purchaseOrder({ quoteId: quote.quoteId }, record.key);
      clearPending(accountId, record.key);
      attempt.current = null; setPending(null); setQuote(null);
      setPlaced(order.orderId); setListTick(t => t + 1);
    } catch (e) {
      if (definiteRejection(e)) {
        clearPending(accountId, record.key);
        attempt.current = null; setPending(null);
        if (QUOTE_INVALID[e.code]) setQuote(null);
      }
      setError(e);
    } finally { setBusy(null); }
  };

  return <>
    <PageHead eyebrow={L('资源', 'Resources')} title={L('获取号码', 'Get numbers')}
      lead={L('直接在这里向号码服务买号。费用从你的号码服务账户余额扣，写卡交付后号码自动进入库存。续费在号码服务里自己决定。', 'Buy numbers from the number service right here. It charges your number service balance; delivered numbers join your inventory automatically. Renewal is up to you on the number service.')}
      actions={<a className="ol-btn ol-btn-ghost ol-btn-md" href={PC_URL} target="_blank" rel="noreferrer">{L('打开号码服务', 'Open number service')}</a>} />
    <div className="oc-grid">
      <Panel span={7} title={L('下单', 'Order')} desc={L('选套餐和数量，先看报价，确认后才扣费', 'Choose a plan and quantity, check the quote; nothing is charged until you confirm')}>
        {plans.error ? <Notice tone="bad">{reasonText(plans.error)} <Button size="sm" variant="ghost" onClick={plans.reload}>{L('重试', 'Retry')}</Button></Notice>
          : !plans.data ? <SkeletonRows rows={3} />
            : !plans.data.length ? <Empty icon={PackagePlus} title={L('暂时没有可买的套餐', 'No plans available right now')} />
              : <>
                <div className="ol-purchase-plans" role="radiogroup" aria-label={L('套餐', 'Plan')}>
                  {plans.data.map(p => <PlanOption key={p.planId} plan={p} selected={p.planId === planId} disabled={busy !== null || pending !== null}
                    onSelect={() => { if (busy || pending) return; setPlanId(p.planId); setQuote(null); setError(null); }} />)}
                </div>
                <div className="ol-row" style={{ gap: 12, marginTop: 16, alignItems: 'center', flexWrap: 'wrap' }}>
                  <label className="ol-muted" htmlFor="ol-purchase-qty">{L('数量', 'Quantity')}</label>
                  <input id="ol-purchase-qty" className="ol-input" type="number" min={1} max={100} value={quantity} style={{ width: 96 }} disabled={busy !== null || pending !== null}
                    onChange={e => { if (busy || pending) return; setQuantity(Math.max(1, Math.min(100, Math.floor(Number(e.target.value) || 1)))); setQuote(null); }} />
                  <Button variant={quote ? 'ghost' : 'primary'} onClick={() => void getQuote()} disabled={!plan || busy !== null || pending !== null}>
                    {busy === 'quote' ? L('正在报价…', 'Quoting…') : pending ? L('原单待确认', 'Pending confirmation') : quote ? L('重新报价', 'Re-quote') : L('获取报价', 'Get quote')}
                  </Button>
                </div>
              </>}
        {pending && <div style={{ marginTop: 16 }}><Notice tone="warn">{L('上一笔购买的结果还未确认，已保留原报价和确认键。结果明确前不能改套餐、数量或重新报价；「查询这一单」只会核对原单，不会再次扣费。', 'The last purchase is still unconfirmed; its quote and key are kept. Until the result is definite you can\'t change the plan, quantity or re-quote. "Check this order" only checks the original order.')}</Notice></div>}
        {quote && <QuoteBox quote={quote} busy={busy === 'order'} unknown={pending !== null} onConfirm={() => void placeOrder()} />}
        {error != null && <div style={{ marginTop: 12 }}><Notice tone={pending ? 'warn' : 'bad'}>{reasonText(error)}</Notice></div>}
      </Panel>
      <Panel span={5} title={L('最近订单', 'Recent orders')} action={<Button size="sm" variant="quiet" onClick={() => setListTick(t => t + 1)}><RefreshCw size={14} aria-hidden="true" /></Button>}>
        <OrderList tick={listTick} onOpen={setPlaced} />
      </Panel>
    </div>
    {placed && <OrderModal orderId={placed} onClose={() => { setPlaced(null); setListTick(t => t + 1); }} onDelivered={onDelivered} />}
  </>;
}

function PlanOption({ plan, selected, disabled, onSelect }: { plan: OwnlinePurchasePlan; selected: boolean; disabled: boolean; onSelect: () => void }) {
  return <button type="button" role="radio" aria-checked={selected} disabled={disabled} className={`ol-purchase-plan${selected ? ' is-selected' : ''}`} onClick={onSelect}>
    <b>{plan.planName}</b>
    <span className="ol-muted">{L(`激活费 ${money(plan.activationUnitMicro)} · 首月托管 ${money(plan.firstMonthHostingUnitMicro)}，每个号码`, `Activation ${money(plan.activationUnitMicro)} · first month ${money(plan.firstMonthHostingUnitMicro)}, per number`)}</span>
  </button>;
}

function QuoteBox({ quote, busy, unknown, onConfirm }: { quote: OwnlinePurchaseQuote; busy: boolean; unknown: boolean; onConfirm: () => void }) {
  const [, setNow] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setNow(v => v + 1), 1000); return () => window.clearInterval(t); }, []);
  const left = Math.max(0, Math.floor((new Date(quote.expiresAt).getTime() - Date.now()) / 1000));
  const expired = left === 0;
  const blocked = !quote.checkoutAllowed || !quote.balanceSufficient;
  return <div className="ol-purchase-quote">
    <dl>
      <div><dt>{L('数量', 'Quantity')}</dt><dd>{quote.quantity}{quote.maxQuantity < quote.quantity ? L(`（最多可买 ${quote.maxQuantity}）`, ` (max ${quote.maxQuantity})`) : ''}</dd></div>
      <div><dt>{L('激活费', 'Activation')}</dt><dd>{money(quote.activationMicro)}</dd></div>
      <div><dt>{L('首月托管', 'First month hosting')}</dt><dd>{money(quote.firstMonthHostingMicro)}</dd></div>
      <div className="is-total"><dt>{L('合计', 'Total')}</dt><dd>{money(quote.totalMicro)} <small>{quote.currency}</small></dd></div>
    </dl>
    {!quote.balanceSufficient && <Notice tone="bad">{REASONS.INSUFFICIENT_BALANCE} <a href={PC_URL} target="_blank" rel="noreferrer">{L('去号码服务', 'Open number service')}</a></Notice>}
    {quote.blockingReasons.filter(r => r !== 'INSUFFICIENT_BALANCE').map(r => <Notice key={r} tone="bad">{blockText(r)}</Notice>)}
    <div className="ol-row" style={{ justifyContent: 'space-between', alignItems: 'center', marginTop: 12, flexWrap: 'wrap', gap: 8 }}>
      <span className="ol-muted">{expired ? L('报价已过期，请重新报价', 'Quote expired — re-quote') : L(`报价 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} 后过期`, `Quote expires in ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`)}</span>
      <Button onClick={onConfirm} disabled={busy || (!unknown && (blocked || expired))}>
        <ShoppingCart size={15} aria-hidden="true" />
        {busy ? L('正在下单…', 'Ordering…') : unknown ? L('查询这一单', 'Check this order') : L(`确认购买 ${money(quote.totalMicro)}`, `Buy for ${money(quote.totalMicro)}`)}
      </Button>
    </div>
  </div>;
}

function OrderList({ tick, onOpen }: { tick: number; onOpen: (id: string) => void }) {
  const orders = useLoad(signal => api.purchaseOrders(null, signal), [tick], 15000);
  const [extra, setExtra] = useState<OwnlinePurchaseOrder[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [moreBusy, setMoreBusy] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  useEffect(() => {
    setExtra([]);
    setCursor(orders.data?.nextCursor ?? null);
    setMoreError(null);
  }, [orders.data]);
  const loadMore = async () => {
    if (!cursor || moreBusy) return;
    setMoreBusy(true);
    setMoreError(null);
    try {
      const next = await api.purchaseOrders(cursor);
      setExtra(prev => {
        const seen = new Set(prev.map(o => o.orderId));
        return [...prev, ...next.items.filter(o => !seen.has(o.orderId))];
      });
      setCursor(next.nextCursor);
    } catch (failure) {
      setMoreError(failure);
    } finally {
      setMoreBusy(false);
    }
  };
  if (orders.error) return <ErrorBox error={orders.error} onRetry={orders.reload} />;
  if (!orders.data) return <SkeletonRows rows={4} />;
  const firstIds = new Set(orders.data.items.map(o => o.orderId));
  const allItems = [...orders.data.items, ...extra.filter(o => !firstIds.has(o.orderId))];
  if (!allItems.length) return <Empty icon={ShoppingCart} title={L('还没有订单', 'No orders yet')} desc={L('在这里下的买号订单会列在这里。', 'Orders you place here are listed here.')} />;
  return <div className="oc-rows">
    {allItems.map(o => {
      const s = statusOf(ORDER_STATUS, o.status);
      return <button type="button" key={o.orderId} className="ol-row ol-purchase-row" onClick={() => onOpen(o.orderId)}>
        <span><b className="oc-mono">{o.orderId}</b><small className="ol-muted">{formatTime(o.createdAt)}</small></span>
        <span className="ol-muted">{L(`${o.deliveredCount}/${o.quantity} 个`, `${o.deliveredCount}/${o.quantity}`)}</span>
        <Pill tone={s.tone}>{s.label}</Pill>
      </button>;
    })}
    {moreError ? <ErrorBox error={moreError} onRetry={() => void loadMore()} /> : null}
    {cursor ? <div style={{ display: 'flex', justifyContent: 'center', marginTop: 6 }}>
      <Button size="sm" variant="ghost" disabled={moreBusy} onClick={() => void loadMore()}>{moreBusy ? L('正在加载…', 'Loading…') : L('加载更多', 'Load more')}</Button>
    </div> : null}
  </div>;
}

function OrderModal({ orderId, onClose, onDelivered }: { orderId: string; onClose: () => void; onDelivered: () => void }) {
  const [order, setOrder] = useState<OwnlinePurchaseOrder | null>(null);
  const [error, setError] = useState<unknown>(null);
  const delivered = useRef(0);
  const deliveredCb = useRef(onDelivered);
  deliveredCb.current = onDelivered;
  useEffect(() => {
    let active = true, timer: number | undefined;
    const load = async () => {
      try {
        const next = await api.purchaseOrderDetail(orderId);
        if (!active) return;
        setOrder(next); setError(null);
        if (next.deliveredCount > delivered.current) { delivered.current = next.deliveredCount; deliveredCb.current(); }
        // PinClode asks for a check every 5–10 seconds while the cards are being written.
        if (next.status === 'PROCESSING') timer = window.setTimeout(() => void load(), 7000);
      } catch (e) {
        if (!active) return;
        setError(e);
        timer = window.setTimeout(() => void load(), 10000);
      }
    };
    void load();
    return () => { active = false; window.clearTimeout(timer); };
  }, [orderId]);
  const s = order ? statusOf(ORDER_STATUS, order.status) : null;
  return <Modal wide title={L(`订单 ${orderId}`, `Order ${orderId}`)} onClose={onClose}
    desc={order ? <>{s && <Pill tone={s.tone}>{s.label}</Pill>} {L(`已交付 ${order.deliveredCount}/${order.quantity} 个`, `${order.deliveredCount} of ${order.quantity} delivered`)}</> : undefined}
    footer={<Button variant="ghost" onClick={onClose}>{L('关闭', 'Close')}</Button>}>
    {error != null && !order && <ErrorBox error={error} />}
    {!order ? <SkeletonRows rows={3} /> : <>
      {order.status === 'PROCESSING' && <Notice>{L('号码正在购买和写卡，这个页面会自动更新。交付的号码会自动同步进库存，可以先关掉。', 'Numbers are being bought and written. This updates by itself; delivered numbers sync into your inventory, so you can close it.')}</Notice>}
      {order.initialFees && <p className="ol-muted" style={{ margin: '12px 0' }}>{L(
        `首期费用 ${money(order.initialFees.totalMicro)}：已扣 ${money(order.initialFees.paidMicro)}，预留 ${money(order.initialFees.heldMicro)}，退回 ${money(order.initialFees.releasedMicro)}`,
        `Initial fees ${money(order.initialFees.totalMicro)}: paid ${money(order.initialFees.paidMicro)}, held ${money(order.initialFees.heldMicro)}, released ${money(order.initialFees.releasedMicro)}`)}</p>}
      <div className="oc-rows">
        {(order.items ?? []).map(item => {
          const st = statusOf(ITEM_STATUS, item.status);
          return <div key={item.itemId} className="ol-row" style={{ justifyContent: 'space-between' }}>
            <span>#{item.sequence} {item.phoneNumber ? <b className="oc-num">{formatPhone(item.phoneNumber)}</b> : <span className="ol-muted">{L('号码分配中', 'Assigning')}</span>}</span>
            <span className="ol-row" style={{ gap: 8, alignItems: 'center' }}>
              {item.status === 'DELIVERED' && <CheckCircle2 size={15} aria-hidden="true" />}
              <Pill tone={st.tone}>{st.label}</Pill>
            </span>
          </div>;
        })}
      </div>
      {order.deliveredCount > 0 && <p className="ol-muted" style={{ marginTop: 12 }}><a href="/agent/inventory">{L('去号码库存查看', 'View in inventory')}</a></p>}
    </>}
  </Modal>;
}
