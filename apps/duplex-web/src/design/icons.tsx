import type { ReactNode, SVGProps } from 'react';

/** Geometric stroke icons drawn for Duplex (1.75px stroke, square caps, 24px grid). Decorative unless a label is passed. */
type IconProps = SVGProps<SVGSVGElement> & { size?: number; label?: string };

function make(paths: ReactNode) {
  return function Icon({ size = 20, label, ...rest }: IconProps) {
    return (
      <svg
        width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
        strokeLinecap="square" strokeLinejoin="miter"
        role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} {...rest}
      >
        {paths}
      </svg>
    );
  };
}

export const IconOverview = make(<><rect x="3" y="3" width="8" height="8" /><rect x="13" y="3" width="8" height="5" /><rect x="13" y="10" width="8" height="11" /><rect x="3" y="13" width="8" height="8" /></>);
export const IconChat = make(<><path d="M3 4h18v13H9l-6 4z" /><path d="M7 9h10M7 13h6" /></>);
export const IconCode = make(<><rect x="3" y="6" width="18" height="12" /><path d="M7 10v4M11 10v4M15 10v4" /></>);
export const IconPhone = make(<><rect x="6" y="2" width="12" height="20" /><path d="M10 18h4" /></>);
export const IconReceipt = make(<><path d="M5 2h14v20l-3-2-2 2-2-2-2 2-2-2-3 2z" /><path d="M9 8h6M9 12h6" /></>);
export const IconCoins = make(<><circle cx="9" cy="9" r="6" /><path d="M15.5 9.5A6 6 0 1 1 9.5 15.5" /></>);
export const IconGear = make(<><circle cx="12" cy="12" r="3" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1" /></>);
export const IconGift = make(<><rect x="3" y="8" width="18" height="5" /><path d="M5 13v8h14v-8M12 8v13M12 8c-2-4-6-4-6-1s6 1 6 1zm0 0c2-4 6-4 6-1s-6 1-6 1z" /></>);
export const IconForward = make(<><path d="M3 12h15M13 6l6 6-6 6" /></>);
export const IconContacts = make(<><rect x="4" y="3" width="16" height="18" /><circle cx="12" cy="10" r="3" /><path d="M7 18c1-3 9-3 10 0" /></>);
export const IconTeam = make(<><circle cx="8" cy="8" r="3" /><circle cx="17" cy="9" r="2.5" /><path d="M2 20c1-4 11-4 12 0M14 19c.5-3 7-3 8 0" /></>);
export const IconApi = make(<><path d="M8 6l-5 6 5 6M16 6l5 6-5 6M14 4l-4 16" /></>);
export const IconSearch = make(<><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5L21 21" /></>);
export const IconCopy = make(<><rect x="8" y="8" width="13" height="13" /><path d="M16 8V3H3v13h5" /></>);
export const IconCheck = make(<path d="M4 12l5 5L20 6" />);
export const IconPlus = make(<path d="M12 4v16M4 12h16" />);
export const IconMenu = make(<path d="M3 6h18M3 12h18M3 18h18" />);
export const IconClose = make(<path d="M5 5l14 14M19 5L5 19" />);
export const IconBell = make(<><path d="M6 16V10a6 6 0 0 1 12 0v6l2 2H4z" /><path d="M10 21h4" /></>);
export const IconLogout = make(<><path d="M10 3H3v18h7" /><path d="M14 8l4 4-4 4M18 12H8" /></>);
export const IconShop = make(<><path d="M3 4h18l-2 7H5z" /><path d="M5 11v9h14v-9M10 20v-5h4v5" /></>);
export const IconShield = make(<><path d="M12 2l8 3v7c0 5-4 8-8 10-4-2-8-5-8-10V5z" /><path d="M8 12l3 3 5-6" /></>);
export const IconClock = make(<><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 3" /></>);
export const IconDownload = make(<><path d="M12 3v12M7 10l5 5 5-5" /><path d="M4 21h16" /></>);
export const IconAlert = make(<><path d="M12 3l10 18H2z" /><path d="M12 10v5M12 18v.5" /></>);
export const IconLink = make(<><path d="M10 14l4-4" /><path d="M8 11l-3 3a3 3 0 0 0 5 5l3-3M16 13l3-3a3 3 0 0 0-5-5l-3 3" /></>);
export const IconChevron = make(<path d="M9 5l7 7-7 7" />);
export const IconArrowLeft = make(<path d="M15 5l-7 7 7 7" />);
export const IconPack = make(<><rect x="3" y="7" width="18" height="14" /><path d="M3 7l3-4h12l3 4M12 11v6M9 14h6" /></>);
export const IconRefresh = make(<><path d="M20 11a8 8 0 1 0-2 6" /><path d="M20 4v7h-7" /></>);
