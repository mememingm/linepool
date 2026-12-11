import { useEffect } from 'react';
import {
  Cable, Coins, CreditCard, ExternalLink, Globe, PlayCircle, ReceiptText,
  Smartphone, Store, Users, Wallet, X,
} from 'lucide-react';
import type { OwnlineAdminShopSummary, OwnlineNumberStatus } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { Button, CopyButton, ErrorBox, formatPhone, formatTime, useLoad } from '../ui';
import { Dot, Empty, Kpi, Legend, Panel, Pill, SkeletonRows, StackBar, useAgo, type Tone } from '../console/kit';
import { L } from '../i18n';
import { usd } from '../money';

const NUMBER_STATUS: Record<OwnlineNumberStatus, { label: string; tone: Tone }> = {
  AVAILABLE: { label: L('可售', 'Available'), tone: 'ok' },
  LOCKED: { label: L('锁定', 'Locked'), tone: 'info' },
  LEASED: { label: L('已租', 'Leased'), tone: 'seal' },
  HELD: { label: L('保留期', 'Grace'), tone: 'warn' },
  PENDING: { label: L('待处理', 'Pending'), tone: 'warn' },
  UNAVAILABLE: { label: L('不可用', 'Unavailable'), tone: 'bad' },
};

const DOMAIN_STATUS: Record<OwnlineAdminShopSummary['domains'][number]['status'], { label: string; tone: Tone }> = {
  ACTIVE: { label: L('生效中', 'Active'), tone: 'ok' },
  VERIFIED: { label: L('已验证', 'Verified'), tone: 'info' },
  PENDING: { label: L('待验证', 'Pending'), tone: 'warn' },
  REDIRECTING: { label: L('重定向中', 'Redirecting'), tone: 'mute' },
  DISABLED: { label: L('已停用', 'Disabled'), tone: 'mute' },
};

const PAYMENT_STATUS: Record<OwnlineAdminShopSummary['payment']['status'], { label: string; tone: Tone }> = {
  OFFICIAL: { label: L('官方通道', 'Official gateway'), tone: 'seal' },
  ACTIVE: { label: L('USDT 已开通', 'USDT active'), tone: 'ok' },
  PENDING: { label: L('申请待审', 'Pending review'), tone: 'warn' },
  DISABLED: { label: L('已停用', 'Disabled'), tone: 'mute' },
  REJECTED: { label: L('已驳回', 'Rejected'), tone: 'bad' },
  NONE: { label: L('未开通', 'Not enabled'), tone: 'mute' },
};

function shopUrl(host: string) {
  const url = new URL(window.location.href);
  url.hostname = host;
  url.port = window.location.port;
  url.pathname = '/';
  url.search = '';
  url.hash = '';
  return url.toString();
}

export function AdminShopDetailDrawer({
  shopId,
  refreshKey = 0,
  onClose,
  onSuspend,
  onUnsuspend,
  onMakeOfficial,
  onHoldPrices,
}: {
  shopId: string;
  refreshKey?: number;
  onClose: () => void;
  onSuspend?: (shop: { id: string; name: string }) => void;
  onUnsuspend?: (shop: { id: string; name: string }) => void;
  onMakeOfficial?: (shop: { id: string; name: string }) => void;
  onHoldPrices?: (shop: { id: string; name: string }) => void;
}) {
  const detail = useLoad(signal => api.adminShopSummary(shopId, signal), [shopId, refreshKey]);
  const ago = useAgo();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const d = detail.data;
  const shop = d?.shop;
  const displayName = shop ? (shop.name || (shop.kind === 'OFFICIAL' ? L('官方店铺', 'Official shop') : shop.agent)) : '';
  const shopScope = shop ? (shop.kind === 'OFFICIAL' ? 'OFFICIAL' : shop.id) : shopId;
  const host = shop?.shopHost ?? shop?.primaryHost ?? null;
  const conn = d?.connection ?? null;
  const connTone: Tone = !conn ? 'mute'
    : conn.pollingPausedAt ? 'warn'
      : conn.authStatus !== 'ACTIVE' ? 'bad'
        : conn.problem || conn.openIssueCount > 0 ? 'warn'
          : 'ok';
  const connLabel = !conn ? L('无连接', 'None')
    : conn.pollingPausedAt ? L('同步已暂停', 'Paused')
      : conn.authStatus !== 'ACTIVE' ? L('需重新授权', 'Re-auth needed')
        : conn.problem ? conn.problem
          : conn.openIssueCount > 0 ? L(`${conn.openIssueCount} 项漂移告警`, `${conn.openIssueCount} issues`)
            : L('正常', 'Healthy');
  const numRows = d
    ? (Object.keys(NUMBER_STATUS) as OwnlineNumberStatus[])
      .map(k => ({ key: k, label: NUMBER_STATUS[k].label, value: d.numbers[k], tone: NUMBER_STATUS[k].tone }))
      .filter(r => r.value > 0)
    : [];

  return (
    <div className="oa-drawer-mask" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
      <aside className="oa-drawer" role="dialog" aria-modal="true" aria-label={L('店铺 360° 详情', 'Shop 360° detail')}>
        <div className="oa-drawer-head">
          <div>
            <div className="ol-row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <h2 style={{ margin: 0, fontSize: 20 }}>{shop ? displayName : L('加载店铺详情…', 'Loading shop…')}</h2>
              {shop ? <Pill tone={shop.kind === 'OFFICIAL' ? 'seal' : 'info'}>{shop.kind === 'OFFICIAL' ? L('官方店', 'Official') : L('代理店', 'Agent')}</Pill> : null}
              {shop ? (shop.status === 'ACTIVE' ? <Dot tone="ok">{L('营业中', 'Active')}</Dot> : <Dot tone="mute">{L('已停用', 'Suspended')}</Dot>) : null}
            </div>
            {shop ? (
              <div className="ol-muted oc-mono" style={{ fontSize: 12, marginTop: 6, display: 'flex', flexWrap: 'wrap', gap: '4px 12px', alignItems: 'center' }}>
                <span>{L('代理', 'Agent')}: {shop.agent}</span>
                {shop.slug ? <span>slug: {shop.slug}</span> : null}
                <span>{L('开店', 'Opened')} {formatTime(shop.createdAt)}</span>
                {shop.suspendedAt ? <span>{L('停用', 'Suspended')} {formatTime(shop.suspendedAt)}</span> : null}
                {host ? (
                  <span className="ol-row" style={{ gap: 4 }}>
                    <a href={shopUrl(host)} target="_blank" rel="noreferrer" style={{ display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                      {host}<ExternalLink size={11} aria-hidden="true" />
                    </a>
                    <CopyButton text={shopUrl(host)} />
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="ol-row" style={{ gap: 6, flex: 'none', flexWrap: 'wrap' }}>
            {shop && shop.status === 'ACTIVE' && shop.kind === 'AGENT' && onMakeOfficial ? (
              <Button size="sm" variant="ghost" onClick={() => onMakeOfficial({ id: shop.id, name: displayName })}>{L('设为官方店', 'Make official')}</Button>
            ) : null}
            {shop && shop.status === 'ACTIVE' && shop.kind === 'OFFICIAL' && onHoldPrices ? (
              <Button size="sm" variant="ghost" onClick={() => onHoldPrices({ id: shop.id, name: displayName })}>{L('保号价格', 'Hold prices')}</Button>
            ) : null}
            {shop && shop.status === 'ACTIVE' && onSuspend ? (
              <Button size="sm" variant="danger" onClick={() => onSuspend({ id: shop.id, name: displayName })}>{L('停用', 'Suspend')}</Button>
            ) : null}
            {shop && shop.status === 'SUSPENDED' && onUnsuspend ? (
              <Button size="sm" variant="primary" onClick={() => onUnsuspend({ id: shop.id, name: displayName })}><PlayCircle size={13} aria-hidden="true" />{L('恢复启用', 'Unsuspend')}</Button>
            ) : null}
            <Button size="sm" variant="ghost" onClick={onClose} aria-label={L('关闭', 'Close')}><X size={15} aria-hidden="true" /></Button>
          </div>
        </div>

        {detail.error ? (
          <ErrorBox error={detail.error} onRetry={detail.reload} />
        ) : !d || !shop ? (
          <SkeletonRows rows={8} />
        ) : (
          <div className="ol-stack" style={{ gap: 14 }}>
            <div className="ol-row" style={{ gap: 8, flexWrap: 'wrap' }}>
              <a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/admin/numbers?shopId=${encodeURIComponent(shopScope)}`}>
                <Smartphone size={13} aria-hidden="true" />{L('查看本店号码', 'Shop numbers')} ({d.numbers.total})
              </a>
              <a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/admin/orders?shopId=${encodeURIComponent(shopScope)}`}>
                <ReceiptText size={13} aria-hidden="true" />{L('查看本店订单', 'Shop orders')}
              </a>
              <a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/admin/users?shopId=${encodeURIComponent(shopScope)}`}>
                <Users size={13} aria-hidden="true" />{L('查看本店买家', 'Shop buyers')} ({d.buyers.total})
              </a>
              <a className="ol-btn ol-btn-ghost ol-btn-sm" href={`/admin/recharges?shopId=${encodeURIComponent(shopScope)}`}>
                <Wallet size={13} aria-hidden="true" />{L('查看本店充值', 'Shop recharges')}
              </a>
            </div>

            <div className="oc-kpis" style={{ marginTop: 0 }}>
              <Kpi label={L('可售 / 总号码', 'Available / Total')} value={d.numbers.AVAILABLE} icon={Smartphone} tone="ok"
                foot={L(`已租 ${d.numbers.LEASED} · 保留 ${d.numbers.HELD} · 总 ${d.numbers.total}`, `Leased ${d.numbers.LEASED} · Grace ${d.numbers.HELD} · Total ${d.numbers.total}`)} />
              <Kpi label={L('注册买家', 'Buyers')} value={d.buyers.total} icon={Users} tone="info"
                foot={L(`在租/保号租约 ${d.buyers.activeLeases} 个`, `${d.buyers.activeLeases} active/held leases`)} />
              <Kpi label={L('近 7 天消费', '7d spend')} value={d.orders.spend7d} money icon={Coins} tone="seal"
                foot={L(`完成订单 ${d.orders.count7d} 笔`, `${d.orders.count7d} completed orders`)} />
              <Kpi label={L('近 30 天消费', '30d spend')} value={d.orders.spend30d} money icon={Store} tone="warn"
                foot={L(`完成订单 ${d.orders.count30d} 笔`, `${d.orders.count30d} completed orders`)} />
            </div>

            <Panel title={L('号码库存构成', 'Number inventory breakdown')} desc={L(`共 ${d.numbers.total} 个号码`, `${d.numbers.total} total numbers`)}>
              {d.numbers.total === 0 ? (
                <Empty icon={Smartphone} title={L('暂无号码', 'No numbers yet')} />
              ) : (
                <>
                  <StackBar rows={numRows} />
                  <Legend rows={numRows} />
                </>
              )}
            </Panel>

            <Panel
              title={L('PinClode 连接健康与漂移告警', 'PinClode connection & drift issues')}
              action={<a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin/connections"><Cable size={13} aria-hidden="true" />{L('连接管理', 'Connections')}</a>}
            >
              {!conn ? (
                <Empty icon={Cable} title={L('未关联连接', 'No linked connection')} />
              ) : (
                <div className="ol-stack" style={{ gap: 10 }}>
                  <dl className="ol-kv" style={{ margin: 0 }}>
                    <dt>{L('PinClode 账号', 'PC account')}</dt>
                    <dd className="oc-mono">{conn.externalAccountId}</dd>
                    <dt>{L('健康状态', 'Health')}</dt>
                    <dd><Dot tone={connTone}>{connLabel}</Dot>{conn.pollingPauseReason ? <span className="ol-muted" style={{ marginLeft: 8 }}>{conn.pollingPauseReason}</span> : null}</dd>
                    <dt>{L('授权状态', 'Auth status')}</dt>
                    <dd className="oc-mono">{conn.authStatus}</dd>
                    <dt>{L('上次同步', 'Last sync')}</dt>
                    <dd title={formatTime(conn.lastSyncedAt)}>{ago(conn.lastSyncedAt)}</dd>
                    <dt>{L('授权有效至', 'Authorized until')}</dt>
                    <dd className="oc-mono">{formatTime(conn.refreshExpiresAt)}</dd>
                  </dl>
                  {conn.openIssues.length > 0 ? (
                    <div>
                      <div style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 6 }}>
                        {L(`未解决漂移告警（展示前 ${conn.openIssues.length} / 共 ${conn.openIssueCount} 条）`, `Open drift issues (showing ${conn.openIssues.length} of ${conn.openIssueCount})`)}
                      </div>
                      <div className="ol-row" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {conn.openIssues.map(iss => (
                          <a key={`${iss.numberId}:${iss.kind}`} href={`/admin/numbers?search=${encodeURIComponent(iss.phoneNumber)}`} style={{ textDecoration: 'none' }}>
                            <Pill tone={iss.kind === 'ACCOUNT_CONFLICT' || iss.leaseStatus === 'ACTIVE' || iss.leaseStatus === 'HELD' ? 'bad' : 'warn'}>
                              {iss.kind} · {formatPhone(iss.phoneNumber)}{iss.leaseStatus ? ` (${iss.leaseStatus})` : ''}
                            </Pill>
                          </a>
                        ))}
                        {conn.openIssueCount > conn.openIssues.length ? (
                          <a href={`/admin/numbers?shopId=${encodeURIComponent(shopScope)}&upstreamHealth=ISSUE`} className="ol-muted" style={{ fontSize: 12 }}>
                            +{conn.openIssueCount - conn.openIssues.length}
                          </a>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              )}
            </Panel>

            <div className="oc-grid">
              <Panel span={7} title={L(`自定义域名（${d.domains.length}）`, `Custom domains (${d.domains.length})`)} pad={false}>
                {!d.domains.length ? (
                  <div className="oc-panel-body"><Empty icon={Globe} title={L('未绑定自定义域名', 'No custom domains')} /></div>
                ) : (
                  <div className="oc-table-wrap">
                    <table className="ol-table">
                      <thead><tr><th>{L('域名', 'Hostname')}</th><th>{L('状态', 'Status')}</th><th>{L('添加时间', 'Added')}</th></tr></thead>
                      <tbody>
                        {d.domains.map(dom => {
                          const st = DOMAIN_STATUS[dom.status];
                          return (
                            <tr key={dom.id}>
                              <td className="oc-mono">
                                {dom.hostname}
                                {dom.isPrimary ? <span style={{ marginLeft: 6 }}><Pill tone="seal">{L('主域名', 'Primary')}</Pill></span> : null}
                              </td>
                              <td><Pill tone={st.tone}>{st.label}</Pill></td>
                              <td className="oc-mono" style={{ fontSize: 12 }}>{formatTime(dom.createdAt)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </Panel>
              <Panel
                span={5}
                title={L('收款状态', 'Payment status')}
                action={shop.kind === 'AGENT' ? <a className="ol-btn ol-btn-ghost ol-btn-sm" href="/admin/shop-payments"><CreditCard size={13} aria-hidden="true" />{L('代理收款', 'Payments')}</a> : undefined}
              >
                <dl className="ol-kv" style={{ margin: 0 }}>
                  <dt>{L('状态', 'Status')}</dt>
                  <dd><Pill tone={PAYMENT_STATUS[d.payment.status].tone}>{PAYMENT_STATUS[d.payment.status].label}</Pill></dd>
                  {d.payment.appliedAt ? <><dt>{L('申请时间', 'Applied')}</dt><dd className="oc-mono">{formatTime(d.payment.appliedAt)}</dd></> : null}
                  {d.payment.reviewedAt ? <><dt>{L('审核时间', 'Reviewed')}</dt><dd className="oc-mono">{formatTime(d.payment.reviewedAt)}</dd></> : null}
                  {d.payment.reviewReason ? <><dt>{L('审核备注', 'Note')}</dt><dd>{d.payment.reviewReason}</dd></> : null}
                  {shop.contact ? <><dt>{L('店铺联系', 'Contact')}</dt><dd>{shop.contact}</dd></> : null}
                </dl>
              </Panel>
            </div>
          </div>
        )}
      </aside>
    </div>
  );
}
