import { RefreshCw } from 'lucide-react';
import { BrandSymbol, BrandWord } from '../BrandMark';
import { L } from '../i18n';
import './noonping-public.css';

export function NoonPingLoading({ label }: { label?: string }) {
  return (
    <div className="np-page np-boot-screen">
      <div className="np-boot-card" role="status" aria-live="polite">
        <div className="np-boot-mark" aria-hidden="true">
          <svg className="np-boot-ring" viewBox="0 0 64 64" width="64" height="64" fill="none">
            <circle cx="32" cy="32" r="29" stroke="var(--np-border)" strokeWidth="1.5" />
            <path
              className="np-boot-arc"
              d="M32 3 A29 29 0 0 1 61 32"
              stroke="var(--np-sky)"
              strokeWidth="2.25"
              strokeLinecap="round"
            />
          </svg>
          <span className="np-brand-mark np-boot-symbol">
            <BrandSymbol size={19} small />
          </span>
        </div>
        <div className="np-boot-brand"><BrandWord /></div>
        <div className="np-boot-text">{label ?? L('正在载入工作台…', 'Loading workspace…')}</div>
      </div>
    </div>
  );
}

export function NoonPingErrorScreen({
  title,
  message,
  onRetry,
}: {
  title: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="np-page np-boot-screen">
      <main className="np-boot-card np-boot-card--error">
        <div className="np-boot-brand">
          <span className="np-brand-mark" aria-hidden="true">
            <BrandSymbol size={18} small />
          </span>
          <span><BrandWord /></span>
        </div>
        <h1 className="np-boot-error-title">{title}</h1>
        <p className="np-boot-error-msg" role="alert">{message}</p>
        <div className="np-boot-actions">
          <button type="button" className="np-btn np-btn-primary np-btn-sm" onClick={onRetry}>
            <RefreshCw size={14} aria-hidden="true" />
            <span>{L('重新加载', 'Retry')}</span>
          </button>
          <a href="/" className="np-btn np-btn-ghost np-btn-sm">
            {L('返回首页', 'Back to home')}
          </a>
        </div>
      </main>
    </div>
  );
}
