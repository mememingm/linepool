import clsx from 'clsx';
import { useId, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import { Link, type LinkProps } from 'react-router-dom';

type Variant = 'primary' | 'ink' | 'outline' | 'ghost';
type Size = 'md' | 'lg';

function buttonClass(variant: Variant, size: Size, block?: boolean, className?: string) {
  return clsx('dx-btn', `dx-btn--${variant}`, size === 'lg' && 'dx-btn--lg', block && 'dx-btn--block', className);
}

export function Button({ variant = 'primary', size = 'md', block, className, type = 'button', ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: Size; block?: boolean }) {
  return <button type={type} className={buttonClass(variant, size, block, className)} {...rest} />;
}

export function LinkButton({ variant = 'primary', size = 'md', block, className, ...rest }:
  LinkProps & { variant?: Variant; size?: Size; block?: boolean }) {
  return <Link className={buttonClass(variant, size, block, className)} {...rest} />;
}

export function Label({ children, as: Tag = 'span', className }: { children: ReactNode; as?: 'span' | 'h2' | 'h3' | 'p'; className?: string }) {
  return <Tag className={clsx('dx-label', className)} style={Tag === 'span' ? undefined : { margin: 0 }}>{children}</Tag>;
}

export function Rule() {
  return <hr className="dx-rule" />;
}

export function Field({ label, hint, error, ...input }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string | null }) {
  const id = useId();
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  return (
    <div className="dx-field">
      <label className="dx-label" htmlFor={id}>{label}</label>
      <input
        id={id} className="dx-field__input" aria-invalid={error ? true : undefined}
        aria-describedby={[hint ? hintId : null, error ? errorId : null].filter(Boolean).join(' ') || undefined}
        {...input}
      />
      {hint ? <span id={hintId} className="dx-field__hint">{hint}</span> : null}
      {error ? <span id={errorId} className="dx-field__error" role="alert"><CrossMark size={12} />{error}</span> : null}
    </div>
  );
}

export function SelectField({ label, children, hideLabel, ...select }: SelectHTMLAttributes<HTMLSelectElement> & { label: string; hideLabel?: boolean }) {
  const id = useId();
  return (
    <div className="dx-field" style={{ gap: hideLabel ? 0 : undefined }}>
      <label className={hideLabel ? 'dx-visually-hidden' : 'dx-label'} htmlFor={id}>{label}</label>
      <select id={id} className="dx-select" {...select}>{children}</select>
    </div>
  );
}

export function Notice({ children, tone = 'ink', role }: { children: ReactNode; tone?: 'ink' | 'signal'; role?: 'alert' | 'status' }) {
  return (
    <div className={clsx('dx-notice', tone === 'signal' && 'dx-notice--signal')} role={role}>
      <span className="dx-notice__mark" aria-hidden="true">
        {tone === 'signal'
          ? <svg width="12" height="12" viewBox="0 0 12 12"><circle cx="6" cy="6" r="5" fill="var(--dx-signal)" /></svg>
          : <svg width="12" height="12" viewBox="0 0 12 12"><rect x="1" y="1" width="10" height="10" fill="var(--dx-ink)" /></svg>}
      </span>
      <div>{children}</div>
    </div>
  );
}

/** Three-bar loading mark; always paired with readable text for screen readers. */
export function Pulse({ label }: { label: string }) {
  return (
    <span role="status" style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
      <span className="dx-pulse" aria-hidden="true"><span /><span /><span /></span>
      <span className="dx-muted" style={{ fontSize: 14 }}>{label}</span>
    </span>
  );
}

export function CrossMark({ size = 14, color = 'currentColor' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 12 12" aria-hidden="true">
      <path d="M2 2 L10 10 M10 2 L2 10" stroke={color} strokeWidth="2" />
    </svg>
  );
}

export function Arrow() {
  return <span aria-hidden="true">→</span>;
}
