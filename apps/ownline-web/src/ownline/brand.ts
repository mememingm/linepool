import { L } from './i18n';
import markUrl from './brand/ownline-mark.svg';
import smallMarkUrl from './brand/ownline-mark-small.svg';
import ownlineFaviconUrl from './brand/favicon.svg';
import noonpingFaviconUrl from './brand/noonping-favicon.svg';

/** Built with VITE_SITE=duplex: serves NoonPing public storefront, download/legal pages, and consoles. */
export const IS_DUPLEX = import.meta.env.VITE_SITE === 'duplex';
export const BRAND = IS_DUPLEX
  ? { name: 'NoonPing', nameZh: 'NoonPing', title: L('NoonPing · 美区云端工作号码与双向商务消息工作台', 'NoonPing · Cloud US Business Numbers & Two-Way Messaging SaaS') }
  : { name: 'OwnLine', nameZh: 'OwnLine', title: L('OwnLine · 美区云端工作号码与消息收件箱', 'OwnLine · Cloud US Business Numbers') };
export const faviconUrl = IS_DUPLEX ? noonpingFaviconUrl : ownlineFaviconUrl;
export { markUrl, smallMarkUrl };
