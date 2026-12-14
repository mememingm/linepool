import { useEffect, useState } from 'react';
import clsx from 'clsx';
import { L } from '../lib/i18n';
import { pulse } from './flow';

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

/**
 * Latest verification code: the thing people come for. The digits themselves are the copy button (one step), and the
 * only motion on the card answers that click: a signal line runs under the digits once the clipboard has the code.
 */
export function CodeCard({ code, source, time }: { code: string | null; source?: string; time?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  useEffect(() => {
    if (state === 'idle') return;
    const timer = window.setTimeout(() => setState('idle'), 2200);
    return () => window.clearTimeout(timer);
  }, [state]);
  useEffect(() => setState('idle'), [code]);
  const copy = async (event: { currentTarget: Element }) => {
    if (!code) return;
    const target = event.currentTarget;
    const ok = await copyText(code);
    setState(ok ? 'done' : 'failed');
    if (ok) pulse(target, 1.2);
  };
  return (
    <section className={clsx('dx-code', !code && 'dx-code--empty', state === 'done' && 'dx-code--copied')} aria-label={L('最新验证码', 'Latest code')}>
      <span className="dx-label">{L('最新验证码', 'Latest code')}{source ? ` · ${source}` : ''}{time ? ` · ${time}` : ''}</span>
      {code ? (
        <button type="button" className="dx-code__value" onClick={copy} title={L('点数字即可复制', 'Click the digits to copy')}>
          <span className="dx-code__digits">{code}</span>
          <span className="dx-code__sweep" aria-hidden="true" />
        </button>
      ) : <span className="dx-code__value">{L('还没有收到验证码', 'No codes yet')}</span>}
      {code ? (
        <button type="button" className="dx-btn dx-code__copy" onClick={copy} aria-live="polite">
          {state === 'done' ? L('已复制，去粘贴吧', 'Copied, paste it') : state === 'failed' ? L('复制失败，请手动选择', 'Copy failed, select it manually') : L('复制', 'Copy')}
        </button>
      ) : null}
    </section>
  );
}
