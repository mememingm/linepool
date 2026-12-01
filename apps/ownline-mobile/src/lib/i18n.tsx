import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { getLocales } from 'expo-localization';
import * as SecureStore from 'expo-secure-store';

export type Lang = 'zh' | 'en';
const KEY = 'ownline.lang';
const deviceLang = (): Lang => (getLocales()[0]?.languageCode === 'zh' ? 'zh' : 'en');

/** Module-level language so plain helpers (API errors, formatters) can translate, mirroring the web's L(). */
let current: Lang = deviceLang();
export const L = (zh: string, en: string) => (current === 'zh' ? zh : en);

const LangContext = createContext<{ lang: Lang; setLang: (lang: Lang) => void }>({ lang: current, setLang: () => {} });

export function LangProvider({ children }: { children: ReactNode }) {
  const [lang, setState] = useState<Lang>(current);
  useEffect(() => {
    SecureStore.getItemAsync(KEY).then(saved => {
      if (saved === 'zh' || saved === 'en') { current = saved; setState(saved); }
    }).catch(() => { /* keep device language */ });
  }, []);
  const setLang = (next: Lang) => {
    current = next;
    setState(next);
    SecureStore.setItemAsync(KEY, next).catch(() => { /* preference only */ });
  };
  return <LangContext.Provider value={{ lang, setLang }}>{children}</LangContext.Provider>;
}

/** Subscribe a screen to language changes; returns the same L for convenience. */
export function useLang() {
  const value = useContext(LangContext);
  return { ...value, L };
}
