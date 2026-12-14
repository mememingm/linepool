import type { OwnlineAdminShopFilter, OwnlineAdminShopKind } from '@westripa/contracts/ownline';
import { api } from '../api';
import { Pill } from '../console/kit';
import { L } from '../i18n';
import { useLoad } from '../ui';

type AdminShopItem = Awaited<ReturnType<typeof api.adminShops>>['items'][number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseShopFilterParam(raw: string | null | undefined, fallback: OwnlineAdminShopFilter): OwnlineAdminShopFilter {
  if (!raw) return fallback;
  if (raw === 'OFFICIAL' || raw === 'AGENTS' || raw === 'ALL') return raw;
  return UUID_RE.test(raw) ? raw : fallback;
}

export function useAdminShopOptions() {
  const shops = useLoad(signal => api.adminShops(signal), []);
  return shops.data?.items ?? [];
}

export function ShopScopeSelect({ value, onChange, shops, label }: {
  value: OwnlineAdminShopFilter;
  onChange: (next: OwnlineAdminShopFilter) => void;
  shops?: AdminShopItem[];
  label?: string;
}) {
  const autoLoad = shops === undefined;
  const loaded = useLoad(signal => (autoLoad ? api.adminShops(signal) : Promise.resolve(null)), [autoLoad]);
  const items = shops ?? loaded.data?.items ?? [];
  const agentShops = items.filter(shop => shop.kind === 'AGENT');
  const selectedUnknown = value !== 'OFFICIAL' && value !== 'AGENTS' && value !== 'ALL' && !agentShops.some(shop => shop.id === value);
  const selectedShop = selectedUnknown ? items.find(shop => shop.id === value) : null;
  return (
    <select
      className="ol-select"
      style={{ width: 'auto', minWidth: 148 }}
      value={value}
      onChange={e => onChange(e.target.value as OwnlineAdminShopFilter)}
      aria-label={label ?? L('店铺范围筛选', 'Shop scope')}
      title={label ?? L('店铺范围筛选', 'Shop scope')}
    >
      <option value="OFFICIAL">{L('官方店', 'Official shop')}</option>
      <option value="AGENTS">{L('全部代理店', 'All agent shops')}</option>
      <option value="ALL">{L('全部店铺', 'All shops')}</option>
      {selectedUnknown ? (
        <option value={value}>{selectedShop?.name ?? selectedShop?.agent ?? value.slice(0, 8)}</option>
      ) : null}
      {agentShops.length > 0 ? (
        <optgroup label={L('代理店铺', 'Agent shops')}>
          {agentShops.map(shop => (
            <option key={shop.id} value={shop.id}>
              {(shop.name || shop.agent) + (shop.status === 'SUSPENDED' ? L('（已停用）', ' (suspended)') : '')}
            </option>
          ))}
        </optgroup>
      ) : null}
    </select>
  );
}

export function ShopBadge({ shopId, shopName, shopKind, shopStatus }: {
  shopId?: string | null;
  shopName?: string | null;
  shopKind?: OwnlineAdminShopKind | null;
  shopStatus?: string | null;
}) {
  const isOfficial = shopKind === 'OFFICIAL' || (!shopKind && !shopId);
  const isSuspended = shopStatus === 'SUSPENDED';
  if (isOfficial && isSuspended) {
    return (
      <span className="ol-row" style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
        <Pill tone="mute">{shopName ? L(`旧官方 · ${shopName}`, `Former official · ${shopName}`) : L('旧官方店', 'Former official')}</Pill>
        <Pill tone="warn">{L('已停用', 'Suspended')}</Pill>
      </span>
    );
  }
  if (isOfficial) {
    return <Pill tone="seal">{L('官方店', 'Official')}</Pill>;
  }
  if (isSuspended) {
    return (
      <span className="ol-row" style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap' }}>
        <Pill tone="info">{shopName || L('代理店', 'Agent')}</Pill>
        <Pill tone="warn">{L('已停用', 'Suspended')}</Pill>
      </span>
    );
  }
  return <Pill tone="info">{shopName || L('代理店', 'Agent')}</Pill>;
}
