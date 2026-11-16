import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { L } from '../lib/i18n';

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}

export function CopyButton({ text, className, label = L('复制', 'Copy') }: { text: string; className?: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 2000);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className={clsx('dx-btn', className)}
      onClick={async () => setState((await copyText(text)) ? 'done' : 'failed')}
      aria-live="polite"
    >
      {state === 'done' ? L('已复制', 'Copied') : state === 'failed' ? L('复制失败，请手动选择', 'Copy failed, select it manually') : label}
    </button>
  );
}

/** Latest verification code on ink: the most-used thing on a receive line. */
export function CodeCard({ code, source, time }: { code: string | null; source?: string; time?: string }) {
  return (
    <section className={clsx('dx-code', !code && 'dx-code--empty')} aria-label={L('最新验证码', 'Latest code')}>
      <span className="dx-label">{L('最新验证码', 'Latest code')}{source ? ` · ${source}` : ''}{time ? ` · ${time}` : ''}</span>
      <span className="dx-code__value">{code ?? L('还没有收到验证码', 'No codes yet')}</span>
      {code ? <CopyButton text={code} className="dx-code__copy" /> : null}
    </section>
  );
}
