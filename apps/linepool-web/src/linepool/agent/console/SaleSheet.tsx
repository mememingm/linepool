import { useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowRight, X } from 'lucide-react';
import type { AgentTimelineEntry, User } from '../../api/contracts';
import { queryClient, workspaceApi as api } from '../../api/query-client';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../../ui/sheet';
import { useDisplayPreferences } from '../../preferences/useDisplayPreferences';
import { pcError } from '../pc-components';
import { diagnosisMeta, fillTemplate, outcomeMeta, primaryDiagnosis, type Tone } from './diagnosis';
import { diagnosisIcons } from './icons';
import { saleStatus } from './SalesTable';
import { CodePill, CopyButton, DotLabel, Empty, formatDateTime, Pill, SkeletonRows } from './primitives';

const extraOutcome: Record<string, { tone: Tone; label: string }> = { RETRYING: { tone: 'info', label: '重试中' }, FAILED: { tone: 'bad', label: '投递失败' } };

export default function SaleSheet({ user, id, onClose }: { user: User; id: string; onClose: () => void }) {
  const p = useDisplayPreferences();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const detail = useQuery({ queryKey: ['pc-shop-sale', user.id, id], queryFn: async ({ signal }) => (await api.pcShopSale(id, { signal })).data, refetchInterval: 30_000 }, queryClient);
  const data = detail.data;
  const primary = data ? primaryDiagnosis(data.diagnosis) : null;
  const meta = primary ? diagnosisMeta[primary] : null;
  const Icon = primary ? diagnosisIcons[primary] : AlertTriangle;
  const reply = data && meta?.reply ? fillTemplate(p.t(meta.reply), {
    '订单号': data.orderNumber, '号码': data.phoneNumber, '平台': data.platformName,
    '时间': formatDateTime(data.releasedAt ?? data.serviceExpiresAt), '最近投递时间': formatDateTime(data.lastDeliveredAt),
  }) : '';
  const status = data ? saleStatus(data) : null;
  const resourceTone: Tone = data ? (data.sourceMissing || !['LOCAL', 'ONLINE'].includes(data.resourceStatus) ? 'bad' : data.risks.includes('RESOURCE_EXPIRES_BEFORE_SERVICE') ? 'warn' : 'ok') : 'mute';
  const orderInfo = data ? [`${p.t('订单')} ${data.orderNumber}`, `${p.t('号码')} ${data.phoneNumber}`, `${p.t('平台')} ${data.platformName}`, `${p.t('服务期')} ${formatDateTime(data.serviceStartsAt)} - ${formatDateTime(data.serviceExpiresAt)}`].join('\n') : '';
  const now = Date.now();

  function entry(item: AgentTimelineEntry) {
    if (!data) return null;
    const future = Date.parse(item.at) > now;
    if (item.kind === 'MESSAGE') {
      const outcome = item.attempt ? extraOutcome[item.attempt.status] : item.outcome ? outcomeMeta[item.outcome] : null;
      const title = item.deliveredToThisOrder ? '验证码已投递给买家' : outcome?.label ?? '收到短信';
      return { tone: (item.deliveredToThisOrder ? 'ok' : outcome?.tone === 'mute' ? undefined : outcome?.tone) as Tone | undefined, future, title: p.t(title) + (item.attempt ? ` · ${p.t(item.attempt.status === 'FAILED' ? '已尝试 {count} 次' : '第 {count} 次', { count: item.attempt.attempts })}` : ''),
        body: <section><span className="lp-console-mono lp-console-faint" style={{ fontSize: 11.5 }}>{item.sender}</span><span>{item.body}</span>{item.verificationCode && <CodePill code={item.verificationCode} />}</section> };
    }
    if (item.kind === 'ORDER_COMPLETED') return { tone: 'ink' as Tone, future, title: p.t('买家下单'), body: <p>{data.productName} · {p.n(data.unitPoints)} {p.t('积分')}</p> };
    if (item.kind === 'ALLOCATED') return { tone: 'ink' as Tone, future, title: p.t('分配号码'), body: <p><span className="lp-console-mono">{data.phoneNumber}</span> · {data.platformName} · {p.t('服务')} {data.durationDays ?? '—'} {p.t('天')}</p> };
    if (item.kind === 'RELEASED') return { tone: 'ink' as Tone, future, title: p.t('服务已释放'), body: data.releaseReason ? <p>{data.releaseReason}</p> : null };
    return { tone: (future ? undefined : 'ink') as Tone | undefined, future, title: p.t(future ? '服务将结束' : '服务已结束'), body: null };
  }

  return <Sheet open onOpenChange={open => { if (!open) onClose(); }}>
    <SheetContent side="right" showCloseButton={false} onOpenAutoFocus={event => { event.preventDefault(); titleRef.current?.focus(); }} className={`lp-console lp-console-sheet${p.theme === 'dark' ? ' lp-console-dark' : ''}`} data-theme={p.theme}>
      <SheetClose className="lp-console-sheet-close" aria-label={p.t('关闭订单详情')}><X size={18} aria-hidden="true" /></SheetClose>
      <SheetHeader className="lp-console-sheet-head">
        <span className="lp-console-kicker">{p.t('订单')} · {detail.error && !data ? p.t('加载失败') : data ? formatDateTime(data.orderedAt) : p.t('正在加载')}</span>
        <SheetTitle asChild><h2 ref={titleRef} tabIndex={-1}>{data?.orderNumber ?? (detail.error && !data ? p.t('订单加载失败') : '—')}</h2></SheetTitle>
        <SheetDescription asChild><div className="lp-console-sheet-tags">{data && status ? <>
          <Pill tone={status.tone}>{p.t(status.label)}</Pill>
          <Pill dot={false}>{data.platformName}</Pill>
          <Pill dot={false}><span className="lp-console-mono" title={p.t('同一编号表示同一个买家')}>{p.t('买家')} #{data.buyer.ref.slice(0, 6)}</span></Pill>
        </> : detail.error && !data ? <span className="lp-console-sub">{p.t('没有读到订单详情，可以重新加载。')}</span> : <span className="lp-console-sub">{p.t('正在读取投递记录和诊断…')}</span>}</div></SheetDescription>
      </SheetHeader>

      <div className="lp-console-sheet-body">
        {detail.isPending ? <SkeletonRows rows={7} /> : detail.error && !data ? <Empty icon={AlertTriangle} title="订单加载失败" description={pcError(detail.error)} action={<button type="button" className="lp-console-btn" onClick={() => void detail.refetch()}>{p.t('重新加载')}</button>} /> : data && <>
          {meta && primary && <div className="lp-console-verdict" data-tone={meta.tone}>
            <strong><Icon size={18} aria-hidden="true" />{p.t(meta.title)}</strong>
            <p>{p.t(meta.description)}</p>
            {data.diagnosis.length > 1 && <div>{data.diagnosis.filter(code => code !== primary && code !== 'DELIVERED_OK').map(code => <Pill key={code} tone={diagnosisMeta[code].tone} dot={false}>{p.t(diagnosisMeta[code].title)}</Pill>)}</div>}
          </div>}
          {reply && <div className="lp-console-reply"><div><span className="lp-console-kicker">{p.t('建议回复买家')}</span><CopyButton value={reply} success="已复制，可以直接发给买家" /></div><p>{reply}</p></div>}
          <dl className="lp-console-facts">
            <div><dt>{p.t('号码')}</dt><dd className="lp-console-mono">{data.phoneNumber}</dd></div>
            <div><dt>{p.t('商品')}</dt><dd>{data.productName}</dd></div>
            <div><dt>{p.t('服务期')}</dt><dd className="lp-console-mono" style={{ fontWeight: 500 }}>{formatDateTime(data.serviceStartsAt)} → {formatDateTime(data.serviceExpiresAt)}</dd></div>
            <div><dt>{p.t('号码到期时间')}</dt><dd className="lp-console-mono" style={{ fontWeight: 500, color: data.risks.includes('RESOURCE_EXPIRES_BEFORE_SERVICE') ? 'var(--bad)' : undefined }}>{data.resourceExpiresAt ? formatDateTime(data.resourceExpiresAt) : p.t('PC 未提供到期时间')}</dd></div>
            <div><dt>{p.t('号码状态')}</dt><dd><DotLabel tone={resourceTone}>{p.t(data.sourceMissing ? '已从 PC 消失' : ['LOCAL', 'ONLINE'].includes(data.resourceStatus) ? '在线' : '离线')}</DotLabel></dd></div>
            <div><dt>{p.t('价格')}</dt><dd>{p.n(data.unitPoints)} {p.t('积分')}</dd></div>
          </dl>
          <div className="lp-console-section-title"><span className="lp-console-kicker">{p.t('时间线')}</span><span className="lp-console-sub">{p.t('服务期内该号码的全部短信')}</span></div>
          {data.timeline.length ? <ol className="lp-console-timeline">{data.timeline.map((item, index) => {
            const view = entry(item); if (!view) return null;
            return <li key={`${item.at}-${item.kind}-${index}`} style={view.future ? { opacity: .55 } : undefined}><i data-tone={view.tone} aria-hidden="true" /><div><b>{view.title}</b><time dateTime={item.at}>{formatDateTime(item.at)}{view.future ? ` · ${p.t('未来')}` : ''}</time></div>{view.body}</li>;
          })}</ol> : <p className="lp-console-sub" style={{ margin: 0 }}>{p.t('暂无时间线记录。')}</p>}
        </>}
      </div>

      {data && <footer className="lp-console-sheet-foot">
        <CopyButton value={orderInfo} label="复制订单信息" />
        <span className="lp-console-grow" />
        <a className="lp-console-btn" data-variant="primary" data-size="sm" href={`/agent/inventory?numberId=${encodeURIComponent(data.numberId)}`} onClick={onClose}>{p.t('查看号码')}<ArrowRight size={14} aria-hidden="true" /></a>
      </footer>}
    </SheetContent>
  </Sheet>;
}
