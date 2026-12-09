import { L } from './i18n';
import markUrl from './brand/ownline-mark.svg';
import smallMarkUrl from './brand/ownline-mark-small.svg';
import faviconUrl from './brand/favicon.svg';

/** Built with VITE_SITE=duplex: the same app serves only the Duplex administrator console. */
export const IS_DUPLEX = import.meta.env.VITE_SITE === 'duplex';
export const BRAND = IS_DUPLEX
  ? { name: 'NoonPing', nameZh: 'NoonPing', title: L('NoonPing 管理后台', 'NoonPing Admin') }
  : { name: 'OwnLine', nameZh: '专属号', title: L('OwnLine 专属号 · 美国专属号码', 'OwnLine · Private US Numbers') };
export { markUrl, smallMarkUrl, faviconUrl };
