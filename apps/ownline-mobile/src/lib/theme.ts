import { useColorScheme } from 'react-native';

/** Same values as the web tokens in apps/ownline-web/src/ownline/ownline.css (--ol-*). Square corners, ink borders. */
const light = {
  bg: '#f6f6f2', surface: '#ffffff', surface2: '#ededea', border: '#0b0b0b', line: '#0b0b0b24',
  text: '#0b0b0b', muted: '#6c6c70', mark: '#ffe500', onMark: '#0b0b0b', markSoft: '#fff6a8',
  ink: '#0b0b0b', onInk: '#fafaf7', good: '#0a7a3b', warn: '#9a5500', bad: '#d1261b', badSoft: '#fde3df',
  stamp: '#d1261b',
};
const dark: typeof light = {
  bg: '#0f0f0f', surface: '#1a1a1a', surface2: '#242424', border: '#eeeeea', line: '#eeeeea24',
  text: '#eeeeea', muted: '#9b9ba0', mark: '#ffe500', onMark: '#0b0b0b', markSoft: '#3b3600',
  ink: '#eeeeea', onInk: '#0b0b0b', good: '#4fd18b', warn: '#ffb547', bad: '#ff6a5c', badSoft: '#351411',
  stamp: '#ff5a4a',
};
export type Colors = typeof light;

/** Web --ol-display (Anton) and --ol-mono (JetBrains Mono); loaded in the root layout. */
export const F = {
  display: 'Anton_400Regular',
  mono: 'JetBrainsMono_600SemiBold',
  monoBold: 'JetBrainsMono_800ExtraBold',
};
/** Kept for older call sites. */
export const mono = F.mono;

export function useColors(): Colors {
  return useColorScheme() === 'dark' ? dark : light;
}
