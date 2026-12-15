import { useEffect, useRef, useState } from 'react';
import { L, lang } from '../../lib/i18n';

type TurnstileApi = {
  render: (
    container: HTMLElement,
    options: {
      sitekey: string;
      theme?: 'light' | 'dark' | 'auto';
      language?: string;
      callback?: (token: string) => void;
      'expired-callback'?: () => void;
      'error-callback'?: () => void;
      'timeout-callback'?: () => void;
    },
  ) => string;
  reset: (widgetId?: string) => void;
  remove: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let scriptPromise: Promise<TurnstileApi> | null = null;

function loadTurnstile(): Promise<TurnstileApi> {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.turnstile) return Promise.resolve(window.turnstile);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<TurnstileApi>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>('script[data-turnstile-script="1"]');
    const done = (el: HTMLScriptElement) => () => {
      if (window.turnstile) resolve(window.turnstile);
      else { el.remove(); scriptPromise = null; reject(new Error('Turnstile failed to initialize')); }
    };
    const fail = (el: HTMLScriptElement) => () => {
      el.remove();
      scriptPromise = null;
      reject(new Error('Turnstile script failed to load'));
    };
    if (existing) {
      existing.addEventListener('load', done(existing), { once: true });
      existing.addEventListener('error', fail(existing), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.dataset.turnstileScript = '1';
    script.onload = done(script);
    script.onerror = fail(script);
    document.head.appendChild(script);
  });
  return scriptPromise;
}

export function TurnstileWidget({
  siteKey,
  onToken,
  resetKey = 0,
}: {
  siteKey: string | null | undefined;
  onToken: (token: string | null) => void;
  resetKey?: number;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  useEffect(() => {
    if (!siteKey) return;
    let cancelled = false;
    setLoadFailed(false);
    onTokenRef.current(null);
    void loadTurnstile().then(api => {
      if (cancelled || !hostRef.current) return;
      hostRef.current.innerHTML = '';
      widgetIdRef.current = api.render(hostRef.current, {
        sitekey: siteKey,
        theme: 'auto',
        language: lang === 'en' ? 'en' : 'zh-cn',
        callback: token => onTokenRef.current(token),
        'expired-callback': () => onTokenRef.current(null),
        'error-callback': () => onTokenRef.current(null),
        'timeout-callback': () => onTokenRef.current(null),
      });
    }).catch(() => {
      if (!cancelled) {
        onTokenRef.current(null);
        setLoadFailed(true);
      }
    });
    return () => {
      cancelled = true;
      const id = widgetIdRef.current;
      widgetIdRef.current = null;
      if (id && window.turnstile) {
        try { window.turnstile.remove(id); } catch { /* ignore */ }
      }
    };
  }, [siteKey, reloadTick]);

  useEffect(() => {
    if (resetKey === 0) return;
    onTokenRef.current(null);
    const id = widgetIdRef.current;
    if (id && window.turnstile) {
      try { window.turnstile.reset(id); } catch { /* ignore */ }
    }
  }, [resetKey]);

  if (!siteKey) return null;
  return (
    <div style={{ minHeight: 65 }}>
      <div ref={hostRef} />
      {loadFailed ? (
        <p className="dx-muted" style={{ fontSize: 13, marginTop: 6 }}>
          {L('人机验证加载失败，请检查网络后', 'Human verification failed to load. Check your network and ')}{' '}
          <button type="button" style={{ background: 'none', border: 0, padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer' }}
            onClick={() => setReloadTick(n => n + 1)}>{L('重试', 'retry')}</button>
        </p>
      ) : null}
    </div>
  );
}
