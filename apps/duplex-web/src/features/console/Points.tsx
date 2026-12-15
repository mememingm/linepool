import { useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router-dom';
import type { StorefrontLease as OwnlineLease, RechargeOrder as OwnlineRechargeOrder } from '@westripa/storefront-sdk';
import { api, ApiError, errorText, newKey } from '../../lib/api';
import { L, lang } from '../../lib/i18n';
import { dateTimeText, usd } from '../../lib/format';
import { useSession } from '../../lib/session';
import { NumberDisplay } from '../../design/NumberDisplay';
import { Button, Label, Notice, Pulse } from '../../design/primitives';
import { IconChevron } from '../../design/icons';
import { ConsoleShell } from './ConsoleShell';
import { PageHead } from './PageHead';
import { leaseStatusText } from './Numbers';

export function Points() {
  const [search] = useSearchParams();
  const focus = search.get('renew');
  return (
    <ConsoleShell>
      {leases => (
        <div className="dx-page dx-console__main">
          <PageHead label={L('余额', 'Balance')} title={L('余额与充值', 'Balance & top-up')} description={L('余额用于租号、续租、短信包和保号，按美元计价。', 'Your balance pays for numbers, renewals, message packs and holds, in US dollars.')} />
          <div className="dx-split">
            <Balance />
            <Recharge />
          </div>
          <Renewals leases={leases.filter(lease => lease.renewable)} focus={focus} />
          <Ledger />
        </div>
      )}
    </ConsoleShell>
  );
}

function Balance() {
  const { session } = useSession();
  const balance = session.status === 'user' ? session.user.pointsBalance : 0;
  const wallet = useQuery({ queryKey: ['points', 'summary'], queryFn: ({ signal }) => api.points(null, signal) });
  const bonus = wallet.data?.bonus ?? 0;
  return (
    <section aria-label={L('余额', 'Balance')}>
      <Label>{L('当前余额', 'Balance')}</Label>
      <span className="dx-balance">{usd(balance)}</span>
      <span className="dx-muted">{bonus > 0
        ? L(`其中赠送金 ${usd(bonus)}，消费时先扣。`, `Includes ${usd(bonus)} bonus, spent first.`)
        : L('充值的余额长期有效；邀请返利计入赠送金，消费时先扣。余额和返利都不能提现。', 'Top-ups never expire. Referral rewards are bonus funds, spent first. Neither can be withdrawn.')}</span>
    </section>
  );
}

function money(minor: number, currency: string, digits: number) {
  return new Intl.NumberFormat(lang === 'en' ? 'en-US' : 'zh-CN', { style: 'currency', currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(minor / 10 ** digits);
}

function Recharge() {
  const { refresh } = useSession();
  const client = useQueryClient();
  const overview = useQuery({ queryKey: ['recharge'], queryFn: ({ signal }) => api.rechargeOverview(signal), retry: false });
  const [amount, setAmount] = useState<number | null>(null);
  const [order, setOrder] = useState<OwnlineRechargeOrder | null>(null);
  const create = useMutation({
    mutationFn: (amountMinor: number) => api.createRecharge({ amountMinor, idempotencyKey: newKey() }),
    onSuccess: value => {
      setOrder(value);
      if (value.redirectUrl && /^https:\/\//.test(value.redirectUrl)) window.location.assign(value.redirectUrl);
    },
  });
  const mockPay = useMutation({
    mutationFn: (state: 'completed' | 'failed') => api.mockRechargePay(order!.id, { state }),
    onSuccess: async value => { setOrder(value); await refresh(); client.invalidateQueries({ queryKey: ['points'] }); },
  });

  const rules = overview.data?.rules ?? null;
  const unavailable = overview.isError && overview.error instanceof ApiError && (overview.error.status === 404 || overview.error.code === 'RECHARGE_DISABLED');
  return (
    <section aria-label={L('充值', 'Top up')}>
      <Label>{L('充值', 'Top up')}</Label>
      {overview.isPending ? <Pulse label={L('正在读取', 'Loading')} /> : null}
      {unavailable || (overview.isSuccess && (!overview.data.enabled || !rules)) ? (
        <p className="dx-muted" style={{ margin: 0 }}>{L('充值暂未开放，请联系客服。', 'Top-up isn’t open yet; please contact support.')}</p>
      ) : null}
      {overview.isError && !unavailable ? <Notice role="alert">{errorText(overview.error)}</Notice> : null}
      {overview.isSuccess && overview.data.enabled && rules ? (
        <>
          <div className="dx-presets" role="group" aria-label={L('充值金额', 'Amount')}>
            {rules.presetsMinor.map(value => (
              <button key={value} type="button" className="dx-area" aria-pressed={amount === value} onClick={() => setAmount(value)}>
                <span className="dx-area__code">{money(value, rules.currency, rules.fractionDigits)}</span>
              </button>
            ))}
          </div>
          <Button size="lg" disabled={!amount || create.isPending} onClick={() => amount && create.mutate(amount)}>
            {create.isPending ? L('正在创建订单', 'Creating order') : L('去付款', 'Pay')}
          </Button>
          {!amount ? <span className="dx-muted" style={{ fontSize: 13 }}>{L('先选一个金额。', 'Pick an amount first.')}</span> : null}
          {create.isError ? <Notice role="alert">{errorText(create.error)}</Notice> : null}
          {order ? (
            <Notice tone="signal" role="status">
              <span style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <span>{L(`订单 ${order.orderNumber} · ${order.status}`, `Order ${order.orderNumber} · ${order.status}`)}</span>
                {overview.data.paymentMode === 'mock' && !order.creditedAt ? (
                  <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <span className="dx-muted" style={{ fontSize: 13, width: '100%' }}>{L('测试环境：模拟支付结果', 'Test environment: simulate the payment result')}</span>
                    <Button variant="ink" onClick={() => mockPay.mutate('completed')} disabled={mockPay.isPending}>{L('模拟成功', 'Simulate success')}</Button>
                    <Button variant="outline" onClick={() => mockPay.mutate('failed')} disabled={mockPay.isPending}>{L('模拟失败', 'Simulate failure')}</Button>
                  </span>
                ) : null}
              </span>
            </Notice>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function Renewals({ leases, focus }: { leases: OwnlineLease[]; focus: string | null }) {
  if (leases.length === 0) return null;
  return (
    <section className="dx-panel" aria-label={L('续租', 'Renew')}>
      <header className="dx-panel__head"><span className="dx-label">{L('续租', 'Renew')}</span></header>
      <ul className="dx-rows">
        {leases.map(lease => (
          <li key={lease.id}>
            <Link to={`/app/numbers/${lease.id}?renew=1`} className="dx-row" style={lease.id === focus ? { background: 'var(--dx-paper)' } : undefined}>
              <span style={{ width: 170, flex: '0 0 auto' }}><NumberDisplay number={lease.number} size="s" signal={0} /></span>
              <span className="dx-row__main"><span className="dx-row__sub">{leaseStatusText(lease)}</span></span>
              <span className="dx-row__end">{L('续租', 'Renew')}<IconChevron size={16} /></span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Ledger() {
  const points = useInfiniteQuery({
    queryKey: ['points'],
    queryFn: ({ pageParam, signal }) => api.points(pageParam, signal),
    initialPageParam: null as string | null,
    getNextPageParam: last => last.nextCursor ?? undefined,
  });
  const items = points.data?.pages.flatMap(page => page.items) ?? [];
  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 16 }} aria-label={L('余额明细', 'History')}>
      <h2 className="dx-h2">{L('余额明细', 'History')}</h2>
      {points.isPending ? <Pulse label={L('正在读取', 'Loading')} /> : null}
      {points.isError ? <Notice role="alert">{errorText(points.error)}</Notice> : null}
      {points.isSuccess && items.length === 0 ? <p className="dx-muted" style={{ margin: 0 }}>{L('还没有记录。', 'No activity yet.')}</p> : null}
      {items.length ? (
        <ul className="dx-ledger">
          {items.map(item => (
            <li key={item.id}>
              <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                <span style={{ overflowWrap: 'anywhere' }}>{item.description}</span>
                <span className="dx-muted" style={{ fontSize: 13 }}>{dateTimeText(item.createdAt)}{item.orderNo ? ` · ${item.orderNo}` : ''}</span>
              </span>
              <span className={item.points > 0 ? 'dx-ledger__amount dx-ledger__amount--plus' : 'dx-ledger__amount'}>
                {usd(item.points, { sign: true })}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {points.hasNextPage ? (
        <Button variant="outline" onClick={() => points.fetchNextPage()} disabled={points.isFetchingNextPage} style={{ alignSelf: 'flex-start' }}>{L('更多', 'More')}</Button>
      ) : null}
    </section>
  );
}
