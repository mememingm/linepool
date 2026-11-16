import { L } from './i18n';
import markUrl from './brand/ownline-mark.svg';
import smallMarkUrl from './brand/ownline-mark-small.svg';
import faviconUrl from './brand/favicon.svg';

export const BRAND = { name: 'OwnLine', nameZh: '专属号', title: L('OwnLine 专属号 · 美国专属号码', 'OwnLine · Private US Numbers') } as const;
export { markUrl, smallMarkUrl, faviconUrl };
