/**
 * OwnLine 中英文切换。
 *
 * 用法：`L('中文', 'English')` 返回当前语言的那一份（字符串、JSX 都可以）。
 * 语言在页面加载时确定一次：用户手动选过的优先（localStorage），否则跟随浏览器（中文浏览器显示中文，其余显示英文）。
 * 切换语言会重新加载页面，所以模块顶层的常量（状态表、导航等）也能直接用 `L()`。
 * 英文文案同样不出现 "platform"。
 */
export type Lang = 'zh' | 'en';

const KEY = 'ownline.lang';

function detect(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === 'zh' || saved === 'en') return saved;
  } catch { /* storage unavailable */ }
  const langs = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return langs.some(l => /^zh\b/i.test(l ?? '')) ? 'zh' : 'en';
}

export const LANG: Lang = detect();
export const isEn = LANG === 'en';

if (typeof document !== 'undefined') document.documentElement.lang = isEn ? 'en' : 'zh-CN';
// Login / register reuse the LinePool auth page, which keeps its own language preference; keep it in step.
try { localStorage.setItem('linepool:language', isEn ? 'en-US' : 'zh-CN'); } catch { /* storage unavailable */ }

/** Pick the text for the current language. */
export function L<T>(zh: T, en: T): T {
  return isEn ? en : zh;
}

/** English plural helper: `plural(n, 'number')` → "1 number" / "3 numbers". */
export function plural(n: number, one: string, many = `${one}s`) {
  return `${n} ${n === 1 ? one : many}`;
}

export function setLang(next: Lang) {
  if (next === LANG) return;
  try { localStorage.setItem(KEY, next); } catch { /* ignore */ }
  window.location.reload();
}

/** Locale tag for Intl / toLocale* calls. */
export const LOCALE = isEn ? 'en-US' : 'zh-CN';
