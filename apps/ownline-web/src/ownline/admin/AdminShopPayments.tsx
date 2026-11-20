import { useState } from 'react';
import { CreditCard, Server } from 'lucide-react';
import { api, errorText, type ShopPayment } from '../api';
import { Button, ErrorBox, Field, Modal, Notice, formatTime, useLoad, useTitle } from '../ui';
import { Empty, Kpi, PageHead, Panel, Pill, SkeletonRows, type Tone } from '../console/kit';
import { L } from '../i18n';

const STATUS: Record<ShopPayment['status'], { label: string; tone: Tone }> = {
  NONE: { label: L('未申请', 'Not applied'), tone: 'mute' },
  PENDING: { label: L('待处理', 'Pending'), tone: 'warn' },
  ACTIVE: { label: L('已开通', 'Open'), tone: 'ok' },
  REJECTED: { label: L('已驳回', 'Declined'), tone: 'bad' },
  DISABLED: { label: L('已停用', 'Disabled'), tone: 'mute' },
};

type Item = Awaited<ReturnType<typeof api.adminShopPayments>>[number];

/**
 * /admin/shop-payments — agent applications for their own USDT merchant. Opening is done on the server: add the
 * shop's PID and secret to OWNLINE_SHOP_PAYMENTS_FILE (picked up without a restart). Rejecting is recorded here.
 */
export function ShopPayments() {
  useTitle(L('代理收款', 'Agent payments'));
  const list = useLoad(signal => api.adminShopPayments(signal), []);
  const [reject, setReject] = useState<Item | null>(null);
  const items = list.data ?? [];
  return <>
    <PageHead eyebrow={L('资源', 'Resources')} title={L('代理收款', 'Agent payments')}
      lead={L('每个代理店用自己的 USDT 商户收款，买家充值直接到代理地址，平台不经手、不结算。开通方法：在网关给代理开 PID，把店铺 ID、PID 和密钥写进服务器的店铺收款配置文件，保存后自动生效。', 'Each agent shop collects with its own USDT merchant, so buyer top-ups go straight to the agent; the platform never holds or settles funds. To open one: create a PID on the gateway and add the shop ID, PID and secret to the server\'s shop payment file. It takes effect once saved.')} />
    {list.error ? <ErrorBox error={list.error} onRetry={list.reload} /> : !list.data ? <Panel><SkeletonRows rows={4} /></Panel>
      : !items.length ? <Panel><Empty icon={CreditCard} title={L('还没有代理店铺', 'No agent shops yet')} /></Panel>
      : <Panel pad={false}><table className="ol-table"><thead><tr>
        <th>{L('店铺', 'Shop')}</th><th>{L('店铺 ID', 'Shop ID')}</th><th>{L('主域名', 'Primary domain')}</th><th>{L('联系方式', 'Contact')}</th><th>{L('申请时间', 'Applied')}</th><th>{L('状态', 'Status')}</th><th />
      </tr></thead><tbody>{items.map(item => <tr key={item.shopId}>
        <td><div>{item.shopName}</div><div className="ol-muted" style={{ fontSize: 12 }}>{item.agentName}</div>{item.note && <div className="ol-muted" style={{ fontSize: 12 }}>{item.note}</div>}</td>
        <td className="ol-mono" style={{ fontSize: 12 }}>{item.shopId}</td>
        <td>{item.primaryHost ?? <span className="ol-muted">{L('未绑定', 'None')}</span>}</td>
        <td>{item.contact ?? '—'}</td>
        <td>{formatTime(item.appliedAt)}</td>
        <td><Pill tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Pill>{item.status === 'REJECTED' && item.reviewReason && <div className="ol-muted" style={{ fontSize: 12 }}>{item.reviewReason}</div>}</td>
        <td style={{ textAlign: 'right' }}>{item.status === 'PENDING' && <Button size="sm" variant="ghost" onClick={() => setReject(item)}>{L('驳回', 'Decline')}</Button>}</td>
      </tr>)}</tbody></table></Panel>}
    {items.some(item => item.status === 'PENDING' && !item.primaryHost) && <div style={{ marginTop: 12 }}><Notice tone="warn">{L('有申请的店铺还没绑定主域名。没有域名，买家无法访问代理店，付款后也没法跳回店铺。', 'Some applicants have no primary domain yet. Without one, buyers cannot reach the shop or return to it after paying.')}</Notice></div>}
    {reject && <RejectModal item={reject} onClose={() => setReject(null)} onDone={() => { setReject(null); list.reload(); }} />}
  </>;
}

function RejectModal({ item, onClose, onDone }: { item: Item; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [state, setState] = useState<{ busy: boolean; error?: unknown }>({ busy: false });
  const submit = async () => {
    setState({ busy: true });
    try { await api.reviewShopPayment(item.shopId, { decision: 'REJECTED', reason: reason.trim() }); onDone(); }
    catch (error) { setState({ busy: false, error }); }
  };
  return <Modal title={L(`驳回 ${item.shopName} 的收款申请`, `Decline ${item.shopName}'s application`)} desc={L('代理会在工作台看到原因，可以重新申请', 'The agent sees the reason and can apply again')} onClose={onClose}
    footer={<><Button variant="ghost" onClick={onClose}>{L('取消', 'Cancel')}</Button><Button disabled={state.busy || reason.trim().length < 3} onClick={() => void submit()}>{L('确认驳回', 'Decline')}</Button></>}>
    <Field label={L('原因（至少 3 个字）', 'Reason (at least 3 characters)')}><textarea className="ol-textarea" rows={3} value={reason} onChange={event => setReason(event.target.value)} /></Field>
    {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
  </Modal>;
}

/** /admin/hosting — how many cards OwnLine keeps hosted on PinClode, per PC account (estimate only). */
export function HostingContribution() {
  useTitle(L('托管贡献', 'Hosting contribution'));
  const state = useLoad(signal => api.adminHostingContribution(signal), []);
  const data = state.data;
  return <>
    <PageHead eyebrow={L('经营', 'Business')} title={L('托管贡献', 'Hosting contribution')}
      lead={data ? L(`通过 OwnLine 租出或保号中的号码，每张卡每月给 PinClode 带来约 ${data.hostingUsdPerCardMonth}U 托管费。这是估算，PinClode 的账单为准。`, `Each card rented or held through OwnLine keeps about ${data.hostingUsdPerCardMonth} U/month of PinClode hosting. Estimate only; PinClode billing is authoritative.`) : undefined} />
    {state.error ? <ErrorBox error={state.error} onRetry={state.reload} /> : <>
      <div className="oc-kpis">
        <Kpi label={L('同步的号码', 'Synced numbers')} value={data?.total.synced} icon={Server} />
        <Kpi label={L('上架', 'Listed')} value={data?.total.listed} icon={Server} />
        <Kpi label={L('已售（在租 + 保号）', 'Sold (leased + held)')} value={data?.total.sold} icon={Server} tone="ok" />
        <Kpi label={L('估算托管费 / 月', 'Est. hosting / month')} value={data?.total.estimatedHostingUsdPerMonth} suffix=" U" icon={Server} tone="ok" />
      </div>
      <div style={{ marginTop: 16 }}><Panel pad={false} title={L('按 PinClode 账户', 'By PinClode account')}>
        {!data ? <SkeletonRows rows={4} /> : !data.accounts.length ? <Empty icon={Server} title={L('还没有连接的 PinClode 账户', 'No PinClode accounts connected')} />
          : <table className="ol-table"><thead><tr>
            <th>{L('账户', 'Account')}</th><th>{L('店铺', 'Shop')}</th>
            <th style={{ textAlign: 'right' }}>{L('同步', 'Synced')}</th><th style={{ textAlign: 'right' }}>{L('上架', 'Listed')}</th>
            <th style={{ textAlign: 'right' }}>{L('在租', 'Leased')}</th><th style={{ textAlign: 'right' }}>{L('保号', 'Held')}</th>
            <th style={{ textAlign: 'right' }}>{L('托管费 / 月', 'Hosting / mo')}</th>
          </tr></thead><tbody>{data.accounts.map(row => <tr key={row.accountId}>
            <td className="ol-mono">{row.externalAccountId}</td>
            <td>{row.shopName ?? <span className="ol-muted">{L('未开店', 'No shop')}</span>}</td>
            <td className="ol-mono" style={{ textAlign: 'right' }}>{row.synced}</td><td className="ol-mono" style={{ textAlign: 'right' }}>{row.listed}</td>
            <td className="ol-mono" style={{ textAlign: 'right' }}>{row.leased}</td><td className="ol-mono" style={{ textAlign: 'right' }}>{row.held}</td>
            <td className="ol-mono" style={{ textAlign: 'right' }}>{row.estimatedHostingUsdPerMonth} U</td>
          </tr>)}</tbody></table>}
      </Panel></div>
    </>}
  </>;
}
