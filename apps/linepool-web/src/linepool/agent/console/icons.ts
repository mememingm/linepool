import { AlertTriangle, Cable, CheckCircle2, Clock3, HelpCircle, Inbox, Info, PackageOpen, PauseCircle, RefreshCw, Store, Unlink, Unplug, type LucideIcon } from 'lucide-react';
import type { AgentDiagnosisCode, AgentShopAlertKind } from '../../api/contracts';

export const alertIcons: Record<AgentShopAlertKind, LucideIcon> = {
  SHOP_SUSPENDED_WITH_ACTIVE_SERVICES: Store, CONNECTION_STALE: Unplug, RESOURCE_EXPIRES_BEFORE_SERVICE: Clock3,
  RESOURCE_UNAVAILABLE: Unlink, DELIVERY_FAILED: AlertTriangle, DELIVERY_RETRYING: RefreshCw, UNMATCHED_RECENT: HelpCircle,
  LOW_STOCK: PackageOpen, PRODUCT_HELD: PauseCircle, CONNECTION_ATTENTION: Cable, POLLING_PAUSED: PauseCircle,
};
export const diagnosisIcons: Record<AgentDiagnosisCode, LucideIcon> = {
  SHOP_SUSPENDED_WITH_ACTIVE_SERVICES: Store, CONNECTION_STALE: Unplug, DELIVERY_FAILING: AlertTriangle, RESOURCE_UNAVAILABLE: Unlink,
  MESSAGE_UNRECOGNIZED: HelpCircle, NO_MESSAGE_RECEIVED: Inbox, RESOURCE_EXPIRES_BEFORE_SERVICE: Clock3,
  MESSAGE_FOR_OTHER_PLATFORM: Info, SERVICE_ENDED: Clock3, DELIVERED_OK: CheckCircle2,
};
