import { useEffect, useState } from 'react';
import type { User } from '@linepool/contracts';
import type { OwnlineOrder, OwnlinePoints } from '@linepool/contracts/ownline';
import { api, errorText } from '../api';
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Notice, formatPhone, formatTime, useLoad, useTitle } from '../ui';

export const orderKind = { RENT: '租号', RENEW: '续费', SMS_PACK: '叠加包' } as const;
export function orderStatus(status: OwnlineOrder['status']) {
  return status === 'COMPLETED' ? <Badge tone="good">已完成</Badge> : status === 'FAILED' ? <Badge tone="bad">失败</Badge> : <Badge tone="info">处理中</Badge>;
}

export function OrdersPage() {
  useTitle('订单');
  const [items, setItems] = useState<OwnlineOrder[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const first = useLoad(signal => api.orders(null, signal));
  useEffect(() => { if (first.data) { setItems(first.data.items); setCursor(first.data.nextCursor); } }, [first.data]);
  const more = async () => { if (!cursor) return; const next = await api.orders(cursor); setItems(current => [...current, ...next.items]); setCursor(next.nextCursor); };
  return <main className="ol-main">
    <div className="ol-page-head"><div><h1>订单</h1><p>租号、续费和叠加包的积分订单。</p></div></div>
    <Card>{first.error ? <ErrorBox error={first.error} onRetry={first.reload} /> : first.loading && !first.data ? <Loading /> : !items.length ? <Empty title="还没有订单" /> :
      <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>订单号</th><th>类型</th><th>号码</th><th>内容</th><th>积分</th><th>状态</th><th>时间</th></tr></thead>
        <tbody>{items.map(order => <tr key={order.id}>
          <td className="ol-mono">{order.orderNo}</td><td>{orderKind[order.kind]}</td>
          <td className="ol-mono">{order.leaseId ? <a href={`/app/numbers/${order.leaseId}`}>{formatPhone(order.number)}</a> : formatPhone(order.number)}</td>
          <td>{order.planDays ? `${order.planDays} 天` : order.packSize ? `${order.packSize} 条` : '—'}</td>
          <td className="ol-mono">{order.points}</td><td>{orderStatus(order.status)}</td><td>{formatTime(order.createdAt)}</td></tr>)}</tbody></table>
        {cursor && <div className="ol-row" style={{ justifyContent: 'center', marginTop: 12 }}><Button size="sm" variant="ghost" onClick={() => void more()}>加载更多</Button></div>}</div>}</Card>
  </main>;
}

const pointKind: Record<OwnlinePoints['items'][number]['kind'], string> = { GRANT: '官方发放积分', SPEND: '消费', REFUND: '退回', OTHER: '其他' };

export function PointsPage() {
  useTitle('积分');
  const points = useLoad(signal => api.points(null, signal));
  const p = points.data;
  return <main className="ol-main">
    <div className="ol-page-head"><div><h1>积分</h1><p>内测期间积分由官方发放。</p></div></div>
    <div className="ol-stack">
      <Card><div className="ol-stat"><span>当前余额</span><strong className="ol-mono">{p ? p.balance : '—'}</strong></div></Card>
      <Card title="积分明细">{points.error ? <ErrorBox error={points.error} onRetry={points.reload} /> : points.loading && !p ? <Loading /> : !p?.items.length ? <Empty title="还没有积分记录" /> :
        <div className="ol-table-wrap"><table className="ol-table"><thead><tr><th>时间</th><th>类型</th><th>说明</th><th>变动</th><th>余额</th></tr></thead>
          <tbody>{p.items.map(item => <tr key={item.id}><td>{formatTime(item.createdAt)}</td><td>{pointKind[item.kind]}</td>
            <td>{item.description}{item.orderNo ? <span className="ol-muted ol-mono"> · {item.orderNo}</span> : null}</td>
            <td className="ol-mono" style={{ color: item.points >= 0 ? 'var(--ol-good)' : 'var(--ol-bad)' }}>{item.points > 0 ? `+${item.points}` : item.points}</td>
            <td className="ol-mono">{item.balanceAfter}</td></tr>)}</tbody></table></div>}</Card>
    </div>
  </main>;
}

export function AccountPage({ user, onSaved }: { user: User; onSaved: () => void }) {
  useTitle('账号设置');
  const [name, setName] = useState(user.displayName);
  const [state, setState] = useState<{ busy: boolean; ok?: boolean; error?: unknown }>({ busy: false });
  const save = async () => {
    setState({ busy: true });
    try { await api.updateProfile(name.trim()); setState({ busy: false, ok: true }); onSaved(); } catch (error) { setState({ busy: false, error }); }
  };
  return <main className="ol-main ol-narrow">
    <div className="ol-page-head"><div><h1>账号设置</h1></div></div>
    <div className="ol-stack">
      <Card title="资料"><div className="ol-stack">
        <dl className="ol-kv"><dt>用户编号</dt><dd className="ol-mono">{user.publicNo ? `U${user.publicNo}` : '—'}</dd><dt>邮箱</dt><dd>{user.email}</dd><dt>注册时间</dt><dd>{formatTime(user.createdAt)}</dd></dl>
        <Field label="昵称"><input className="ol-input" value={name} maxLength={80} onChange={event => setName(event.target.value)} /></Field>
        {state.ok && <Notice tone="good">已保存</Notice>}
        {state.error ? <Notice tone="bad">{errorText(state.error)}</Notice> : null}
        <div><Button disabled={state.busy || !name.trim() || name.trim() === user.displayName} onClick={save}>保存</Button></div>
      </div></Card>
      <Card title="密码"><p className="ol-muted">忘记密码可以在登录页通过邮箱找回。</p><div style={{ marginTop: 12 }}><a className="ol-btn ol-btn-ghost ol-btn-sm" href="/forgot-password">找回密码</a></div></Card>
    </div>
  </main>;
}
