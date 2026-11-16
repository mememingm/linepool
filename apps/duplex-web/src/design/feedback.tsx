import clsx from 'clsx';
import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { L } from '../lib/i18n';
import { IconCheck, IconClose } from './icons';

/* ---------------------------------------------------------------- toast */
type Toast = { id: number; text: string; tone: 'ink' | 'signal' };
const ToastContext = createContext<(text: string, tone?: Toast['tone']) => void>(() => undefined);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const push = useCallback((text: string, tone: Toast['tone'] = 'ink') => {
    const id = next.current++;
    setToasts(list => [...list.slice(-2), { id, text, tone }]);
    window.setTimeout(() => setToasts(list => list.filter(toast => toast.id !== id)), 3200);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div className="dx-toasts" role="status" aria-live="polite">
        {toasts.map(toast => (
          <div key={toast.id} className={clsx('dx-toast', toast.tone === 'signal' && 'dx-toast--signal')}>
            <IconCheck size={16} />{toast.text}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

/* ---------------------------------------------------------------- dialog and drawer (native <dialog>: focus trap, Esc, inert page) */
export function Dialog({ open, onClose, title, children, footer, wide }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className={clsx('dx-dialog', wide && 'dx-dialog--wide')}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={event => { if (event.target === ref.current) onClose(); }}
    >
      {open ? (
        <div className="dx-dialog__frame">
          <header className="dx-dialog__head">
            <h2 id={titleId} className="dx-h2">{title}</h2>
            <button type="button" className="dx-icon-btn" onClick={onClose} aria-label={L('关闭', 'Close')}><IconClose /></button>
          </header>
          <div className="dx-dialog__body">{children}</div>
          {footer ? <footer className="dx-dialog__foot">{footer}</footer> : null}
        </div>
      ) : null}
    </dialog>
  );
}

export function Drawer({ open, onClose, label, children, side = 'left' }: { open: boolean; onClose: () => void; label: string; children: ReactNode; side?: 'left' | 'right' }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} className={clsx('dx-drawer', `dx-drawer--${side}`)} aria-label={label} onClose={onClose}
      onClick={event => { if (event.target === ref.current) onClose(); }}>
      {open ? children : null}
    </dialog>
  );
}

/* ---------------------------------------------------------------- skeleton, empty state, badge, stat */
export function Skeleton({ width = '100%', height = 16, className }: { width?: number | string; height?: number | string; className?: string }) {
  return <span className={clsx('dx-skeleton', className)} style={{ width, height }} aria-hidden="true" />;
}

export function SkeletonRows({ rows = 4, height = 56 }: { rows?: number; height?: number }) {
  return (
    <div className="dx-skeleton-rows" role="status" aria-label={L('加载中', 'Loading')}>
      {Array.from({ length: rows }, (_, index) => <Skeleton key={index} height={height} />)}
    </div>
  );
}

export function EmptyState({ title, children, action, mark }: { title: string; children?: ReactNode; action?: ReactNode; mark?: ReactNode }) {
  return (
    <div className="dx-empty">
      {mark ?? <span className="dx-empty__mark" aria-hidden="true"><span /><span /><span /></span>}
      <h3 className="dx-h2" style={{ fontSize: 22 }}>{title}</h3>
      {children ? <div className="dx-muted" style={{ maxWidth: 520 }}>{children}</div> : null}
      {action}
    </div>
  );
}

export function Badge({ children, tone = 'signal' }: { children: ReactNode; tone?: 'signal' | 'ink' | 'line' }) {
  return <span className={clsx('dx-badge', `dx-badge--${tone}`)}>{children}</span>;
}

export function Stat({ label, value, note, href }: { label: string; value: ReactNode; note?: ReactNode; href?: string }) {
  const body = (
    <>
      <span className="dx-label">{label}</span>
      <span className="dx-stat__value">{value}</span>
      {note ? <span className="dx-stat__note">{note}</span> : null}
    </>
  );
  return href ? <a className="dx-stat dx-stat--link" href={href}>{body}</a> : <div className="dx-stat">{body}</div>;
}

/* ---------------------------------------------------------------- switch, segmented tabs, accordion */
export function Switch({ checked, onChange, label, disabled, description }: { checked: boolean; onChange: (value: boolean) => void; label: string; disabled?: boolean; description?: string }) {
  const id = useId();
  return (
    <div className="dx-switch-row">
      <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <label htmlFor={id} style={{ fontWeight: 600 }}>{label}</label>
        {description ? <span className="dx-muted" style={{ fontSize: 14 }}>{description}</span> : null}
      </span>
      <button id={id} type="button" role="switch" aria-checked={checked} disabled={disabled} className="dx-switch" onClick={() => onChange(!checked)}>
        <span className="dx-switch__knob" />
      </button>
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (value: T) => void; options: { value: T; label: string; count?: number }[]; label: string }) {
  return (
    <div className="dx-segmented" role="radiogroup" aria-label={label}>
      {options.map(option => (
        <button key={option.value} type="button" role="radio" aria-checked={value === option.value} onClick={() => onChange(option.value)}>
          {option.label}{option.count !== undefined ? <span className="dx-segmented__count">{option.count}</span> : null}
        </button>
      ))}
    </div>
  );
}

export function Accordion({ items }: { items: { q: string; a: ReactNode }[] }) {
  return (
    <div className="dx-accordion">
      {items.map(item => (
        <details key={item.q}>
          <summary><span>{item.q}</span><span className="dx-accordion__mark" aria-hidden="true" /></summary>
          <div className="dx-accordion__body">{item.a}</div>
        </details>
      ))}
    </div>
  );
}

/** "即将开放" ribbon for features whose backend is not ready; the UI is real, the action is disabled. */
export function ComingSoon({ children }: { children?: ReactNode }) {
  return (
    <div className="dx-soon" role="note">
      <span className="dx-soon__tag">{L('即将开放', 'Coming soon')}</span>
      <span>{children ?? L('界面已就绪，后台接通后即可使用。', 'The interface is ready and will work once the service is connected.')}</span>
    </div>
  );
}
