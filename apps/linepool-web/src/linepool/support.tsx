import { useState, type ReactNode } from 'react';
import { Headset, X } from 'lucide-react';
import { CopyValue } from './business';
import { useDisplayPreferences } from './preferences/useDisplayPreferences';
import { Button } from './ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from './ui/dialog';
import './support.css';

/**
 * The single customer-support channel. `null` means no real channel exists yet (phase 1): every entry opens the same
 * placeholder notice. When a channel opens, change only this constant (and, if needed, SupportDialog below).
 */
export const SUPPORT_CONTACT: { label: string; href: string } | null = null;

/** A support entry. `orderNumber` adds a copy button when the entry has an order context. */
export function SupportLink({ label = '联系客服', orderNumber, className, children }: {
  label?: string; orderNumber?: string | null; className?: string; children?: ReactNode;
}) {
  const p = useDisplayPreferences();
  const [open, setOpen] = useState(false);
  if (SUPPORT_CONTACT) {
    return <a className={className ?? 'lp-support-link'} href={SUPPORT_CONTACT.href} target="_blank" rel="noreferrer">{children}<span>{p.t(label)}</span></a>;
  }
  return <>
    <button type="button" className={className ?? 'lp-support-link'} onClick={() => setOpen(true)}>{children}<span>{p.t(label)}</span></button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="lp-support-dialog" data-theme={p.theme} lang={p.locale} showCloseButton={false}>
        <DialogClose asChild><Button variant="ghost" size="icon" className="lp-support-close" aria-label={p.t('关闭')}><X size={17} aria-hidden="true" /></Button></DialogClose>
        <DialogHeader className="lp-support-heading">
          <span className="lp-support-icon" aria-hidden="true"><Headset size={20} /></span>
          <DialogTitle>{p.t('联系客服')}</DialogTitle>
          <DialogDescription>{p.t('客服渠道即将开通。遇到问题时请先复制订单号保存好')}</DialogDescription>
        </DialogHeader>
        {orderNumber && <div className="lp-support-order"><span>{p.t('订单编号')}</span><code>{orderNumber}</code><CopyValue labels={p.copyLabels} value={orderNumber} label={p.t('复制订单号')} /></div>}
        <div className="lp-support-footer"><DialogClose asChild><Button type="button" variant="outline">{p.t('知道了')}</Button></DialogClose></div>
      </DialogContent>
    </Dialog>
  </>;
}
