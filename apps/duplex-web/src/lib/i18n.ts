export type Lang = 'zh-CN' | 'en';

function readLang(): Lang {
  try { return localStorage.getItem('dx-lang') === 'en' ? 'en' : 'zh-CN'; } catch { return 'zh-CN'; }
}

export const lang: Lang = readLang();

/** Pick the copy for the current language. Language switches reload the page, so a module constant is enough. */
export function L(zh: string, en: string): string {
  return lang === 'en' ? en : zh;
}

export function setLang(next: Lang) {
  try { localStorage.setItem('dx-lang', next === 'en' ? 'en' : 'zh-CN'); } catch { /* storage unavailable */ }
  window.location.reload();
}

export type Theme = 'system' | 'light' | 'dark';

export function readTheme(): Theme {
  try {
    const value = localStorage.getItem('dx-theme');
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch { return 'system'; }
}

export function setTheme(next: Theme) {
  try {
    if (next === 'system') localStorage.removeItem('dx-theme'); else localStorage.setItem('dx-theme', next);
  } catch { /* storage unavailable */ }
  if (next === 'system') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = next;
}
