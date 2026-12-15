import { createIdempotencyKey, StorefrontApiError } from './errors.js';
import type {
  BuyerKeyInfo,
  CapabilityCode,
  CapabilityOffer,
  ForwardJob,
  ForwardTarget,
  LeaseDetail,
  LeaseMessage,
  NumberHold,
  NumberPlan,
  NumberQuota,
  PointEntry,
  PublicNumber,
  RechargeOrder,
  StorefrontClient,
  StorefrontLease,
  StorefrontOrder,
  StorefrontSite,
  StorefrontUser,
  TenantCapabilities,
  TenantSiteId,
} from './types.js';

export interface FakeStorefrontOptions {
  siteId?: TenantSiteId;
  /** Pre-sign in a demo buyer account when true (default false so login UI can be tested too). */
  signedIn?: boolean;
  /** Initial wallet balance in US cents (default 2500 = $25.00). */
  initialPoints?: number;
  /** Simulate Duplex admin runtime switches (default all enabled on duplex). */
  runtimeSwitches?: {
    sendEnabled?: boolean;
    voiceEnabled?: boolean;
    copilotEnabled?: boolean;
  };
  /** Override Duplex capability tier offers (useful for simulating price changes or disabled tiers). */
  capabilityOffers?: CapabilityOffer[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

interface FakeInventoryItem {
  id: string;
  area: string;
  masked: string;
  full: string;
  sold: boolean;
}

function isoAfter(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

function makeOrderNo(prefix: 'OL' | 'DX', seq: number): string {
  return `${prefix}${String(2026000000 + seq).slice(0, 10)}`;
}

/** Matches backend `services/core/src/duplex/capabilities.ts#prorate` byte-for-byte. */
function prorate(per30d: number, days: number): number {
  return per30d <= 0 ? 0 : Math.ceil((per30d * days) / 30);
}

/**
 * First-class offline fake StorefrontClient (inspired by simhub-MDD's `simpoolfake`).
 * Enforces real-backend idempotency replay/conflict rules and Duplex capability tier pricing/preservation.
 */
export function createFakeStorefrontClient(options: FakeStorefrontOptions = {}): StorefrontClient {
  const siteId: TenantSiteId = options.siteId ?? 'ownline';
  const isDuplex = siteId === 'duplex';
  const orderPrefix: 'OL' | 'DX' = isDuplex ? 'DX' : 'OL';

  const switches = {
    sendEnabled: options.runtimeSwitches?.sendEnabled ?? isDuplex,
    voiceEnabled: options.runtimeSwitches?.voiceEnabled ?? isDuplex,
    copilotEnabled: options.runtimeSwitches?.copilotEnabled ?? isDuplex,
  };

  const capabilities: TenantCapabilities = {
    siteId,
    brandName: isDuplex ? 'NoonPing' : 'OwnLine',
    twoWaySms: isDuplex && switches.sendEnabled,
    mms: isDuplex && switches.sendEnabled,
    sipVoice: isDuplex && switches.voiceEnabled,
    aiCopilot: isDuplex && switches.copilotEnabled,
    b2bTeam: isDuplex,
    whiteLabelShops: !isDuplex,
    emailSignIn: !isDuplex,
    smsPacks: true,
    referral: true,
    forwarding: true,
    developerApiKey: true,
    productSupport: {
      twoWaySms: isDuplex,
      mms: isDuplex,
      sipVoice: isDuplex,
      aiCopilot: isDuplex,
      b2bTeam: isDuplex,
    },
  };

  const plans: NumberPlan[] = [
    { days: 7, points: 399, quoteVersion: 1 },
    { days: 30, points: 999, quoteVersion: 1 },
    { days: 90, points: 2499, quoteVersion: 1 },
  ];

  const capabilityOffers: CapabilityOffer[] | undefined = isDuplex
    ? (options.capabilityOffers ?? [
        { code: 'RECEIVE', surchargePer30d: 0, purchasable: true },
        { code: 'SEND', surchargePer30d: 300, purchasable: true },
        { code: 'MMS', surchargePer30d: 500, purchasable: true },
        { code: 'MMS_VOICE', surchargePer30d: 650, purchasable: true },
        { code: 'VOICE', surchargePer30d: 800, purchasable: true },
      ])
    : undefined;

  const inventory: FakeInventoryItem[] = [
    { id: '00000000-0000-4000-8000-000000000213', area: '213', masked: '+1213*******', full: '+12135550101', sold: false },
    { id: '00000000-0000-4000-8000-000000000214', area: '213', masked: '+1213*******', full: '+12135550102', sold: false },
    { id: '00000000-0000-4000-8000-000000000415', area: '415', masked: '+1415*******', full: '+14155550198', sold: false },
    { id: '00000000-0000-4000-8000-000000000646', area: '646', masked: '+1646*******', full: '+16465550144', sold: false },
    { id: '00000000-0000-4000-8000-000000000201', area: '201', masked: '+1201*******', full: '+12015550177', sold: false },
  ];

  const areaMeta: Record<string, { state: string; city: string }> = {
    '213': { state: 'CA', city: 'Los Angeles' },
    '415': { state: 'CA', city: 'San Francisco' },
    '646': { state: 'NY', city: 'New York' },
    '201': { state: 'NJ', city: 'Jersey City' },
  };

  let user: StorefrontUser | null = options.signedIn
    ? {
        id: '00000000-0000-4000-8000-000000000001',
        email: 'demo@westripa.test',
        displayName: 'Sandbox Buyer',
        isDemo: true,
        pointsBalance: options.initialPoints ?? 2500,
        createdAt: new Date().toISOString(),
        role: 'USER',
        authKind: 'LOCAL',
        publicNo: 100001,
        agentId: null,
        ...(isDuplex ? { workspaceMode: 'RETAIL' as const, teamName: null, teamAgentId: null } : {}),
      }
    : null;

  let seq = 1;
  let activeHold: NumberHold | null = null;
  const orders: StorefrontOrder[] = [];
  const leases: StorefrontLease[] = [];
  const leaseMessages = new Map<string, LeaseMessage[]>();
  const rechargeOrders = new Map<string, RechargeOrder>();
  const forwardTargets: ForwardTarget[] = [];
  const forwardJobs: ForwardJob[] = [];
  let buyerKey: BuyerKeyInfo | null = null;
  const pointLedger: PointEntry[] = [];
  const idempotencyStore = new Map<string, { fingerprint: string; order: StorefrontOrder }>();
  const rechargeIdempotencyStore = new Map<string, { fingerprint: string; order: RechargeOrder }>();

  const defaultQuota = (): NumberQuota => ({
    state: 'OK',
    total: 500,
    remaining: 486,
    updatedAt: new Date().toISOString(),
    source: 'mock',
  });

  function requireUser(): StorefrontUser {
    if (!user) throw new StorefrontApiError(401, 'UNAUTHENTICATED', 'Login is required');
    return user;
  }

  function requireIdempotencyKey(key: string | undefined): string {
    const trimmed = key?.trim();
    if (!trimmed) {
      throw new StorefrontApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    }
    return trimmed;
  }

  function runIdempotent(key: string | undefined, payload: Record<string, unknown>, execute: () => StorefrontOrder): StorefrontOrder {
    const u = requireUser();
    const validKey = requireIdempotencyKey(key);
    const scopedKey = `${u.id}:${validKey}`;
    const fingerprint = JSON.stringify(payload);
    const existing = idempotencyStore.get(scopedKey);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw new StorefrontApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was already used with a different request payload');
      }
      return { ...existing.order };
    }
    const order = execute();
    idempotencyStore.set(scopedKey, { fingerprint, order });
    return { ...order };
  }

  function chooseCapability(
    input: { capability?: CapabilityCode; capabilitySurcharge?: number },
    days: number,
    defaultCode: CapabilityCode = 'RECEIVE',
  ): { code: CapabilityCode; surcharge: number } {
    if (!isDuplex) {
      if (input.capability !== undefined || input.capabilitySurcharge !== undefined) {
        throw new StorefrontApiError(400, 'VALIDATION_ERROR', 'Capability tiers are not offered here');
      }
      return { code: 'RECEIVE', surcharge: 0 };
    }
    const code = input.capability ?? defaultCode;
    const offer = capabilityOffers?.find(item => item.code === code);
    if (!offer || !offer.purchasable) {
      throw new StorefrontApiError(409, 'CAPABILITY_UNAVAILABLE', 'This plan tier is not available');
    }
    const surcharge = prorate(offer.surchargePer30d, days);
    if ((input.capabilitySurcharge ?? 0) !== surcharge) {
      throw new StorefrontApiError(409, 'PRICE_CHANGED', 'Request a current quote');
    }
    return { code, surcharge };
  }

  function toPublicNumber(item: FakeInventoryItem): PublicNumber {
    return { id: item.id, number: item.masked, area: item.area, planDays: plans.map(p => p.days) };
  }

  function addPointEntry(kind: PointEntry['kind'], points: number, description: string, orderNo: string | null) {
    const u = requireUser();
    u.pointsBalance += points;
    pointLedger.unshift({
      id: createIdempotencyKey(),
      kind,
      points,
      balanceAfter: u.pointsBalance,
      description,
      orderNo,
      createdAt: new Date().toISOString(),
    });
  }

  return {
    site: {
      get: async (): Promise<StorefrontSite> => ({
        kind: 'OFFICIAL',
        shop: null,
        packs: true,
        shopBaseDomain: null,
        turnstileSiteKey: null,
        capabilities,
      }),
      openapi: async () => ({
        openapi: '3.1.0',
        info: { title: 'Westripa Storefront API (Offline Fake)', version: '1.0.0' },
        paths: {},
      }),
    },
    auth: {
      me: async () => ({ ...requireUser() }),
      login: async input => {
        user = {
          id: '00000000-0000-4000-8000-000000000001',
          email: input.email,
          displayName: input.email.split('@')[0] || 'Sandbox Buyer',
          isDemo: true,
          pointsBalance: user?.pointsBalance ?? (options.initialPoints ?? 2500),
          createdAt: new Date().toISOString(),
          role: 'USER',
          authKind: 'LOCAL',
          publicNo: 100001,
          agentId: null,
          ...(isDuplex ? { workspaceMode: 'RETAIL' as const, teamName: null, teamAgentId: null } : {}),
        };
        return { ...user };
      },
      register: async input => {
        user = {
          id: '00000000-0000-4000-8000-000000000001',
          email: input.email,
          displayName: input.displayName,
          isDemo: true,
          pointsBalance: options.initialPoints ?? 2500,
          createdAt: new Date().toISOString(),
          role: 'USER',
          authKind: 'LOCAL',
          publicNo: 100001,
          agentId: null,
          ...(isDuplex ? { workspaceMode: 'RETAIL' as const, teamName: null, teamAgentId: null } : {}),
        };
        return { ...user };
      },
      registerEmailCodeRequirement: async () => ({ required: false }),
      sendRegisterEmailCode: async () => ({ sent: true, expiresAt: isoAfter(10 * 60 * 1000), resendAfterSeconds: 60 }),
      sendEmailSignInCode: async () => {
        if (isDuplex) throw new StorefrontApiError(404, 'NOT_FOUND', 'Not found');
        return { sent: true, expiresAt: isoAfter(10 * 60 * 1000), resendAfterSeconds: 60 };
      },
      emailSignIn: async input => {
        if (isDuplex) throw new StorefrontApiError(404, 'NOT_FOUND', 'Not found');
        user = {
          id: '00000000-0000-4000-8000-000000000001',
          email: input.email,
          displayName: input.email.split('@')[0] || 'Sandbox Buyer',
          isDemo: true,
          pointsBalance: options.initialPoints ?? 2500,
          createdAt: new Date().toISOString(),
          role: 'USER',
          authKind: 'LOCAL',
          publicNo: 100001,
          agentId: null,
        };
        return { ...user };
      },
      forgotPassword: async () => ({ accepted: true }),
      resetPassword: async () => ({ changed: true }),
      logout: async () => {
        user = null;
        activeHold = null;
        return { loggedOut: true };
      },
      updateProfile: async input => {
        const u = requireUser();
        if ('displayName' in input) u.displayName = input.displayName;
        return { ...u };
      },
    },
    catalog: {
      summary: async () => ({
        countries: [{ id: 'us', name: 'United States', available: inventory.filter(i => !i.sold).length }],
        plans: plans.map(({ days, points }) => ({ days, points })),
        minPoints: plans[0]!.points,
        tiers: null,
      }),
      areas: async () => ({
        country: 'us',
        areas: Object.entries(areaMeta).map(([code, meta]) => ({
          code,
          state: meta.state,
          city: meta.city,
          available: inventory.filter(i => !i.sold && i.area === code).length,
        })),
      }),
      tiers: async () => ({ tiers: [], monthly: 999 }),
      pick: async input => {
        const match = inventory.find(i => !i.sold && (!input.area || i.area === input.area));
        if (!match) throw new StorefrontApiError(404, 'NUMBER_NOT_FOUND', 'No numbers available');
        return { numberId: match.id };
      },
      numbers: async params => ({
        items: inventory
          .filter(i => !i.sold && (!params?.area || i.area === params.area))
          .map(toPublicNumber),
        nextCursor: null,
      }),
      numberOffer: async numberId => {
        const item = inventory.find(i => i.id === numberId && !i.sold);
        if (!item) throw new StorefrontApiError(404, 'NUMBER_NOT_FOUND', 'Number not found');
        return { number: toPublicNumber(item), plans, quota: defaultQuota() };
      },
    },
    holds: {
      create: async input => {
        requireUser();
        const item = inventory.find(i => i.id === input.numberId && !i.sold);
        if (!item) throw new StorefrontApiError(409, 'NUMBER_TAKEN', 'Number is no longer available');
        activeHold = {
          id: createIdempotencyKey(),
          numberId: item.id,
          number: item.masked,
          area: item.area,
          expiresAt: isoAfter(10 * 60 * 1000),
          plans,
          quota: defaultQuota(),
          ...(capabilityOffers ? { capabilities: capabilityOffers } : {}),
        };
        return activeHold;
      },
      current: async () => {
        requireUser();
        return activeHold;
      },
      release: async holdId => {
        requireUser();
        if (activeHold?.id === holdId) {
          activeHold = null;
          return { released: true };
        }
        return { released: false };
      },
    },
    orders: {
      list: async () => {
        requireUser();
        return { items: [...orders], nextCursor: null };
      },
      detail: async orderId => {
        requireUser();
        const found = orders.find(o => o.id === orderId);
        if (!found) throw new StorefrontApiError(404, 'ORDER_NOT_FOUND', 'Order not found');
        return found;
      },
      rent: async (input, callOptions) =>
        runIdempotent(
          callOptions?.idempotencyKey,
          {
            kind: 'RENT',
            holdId: input.holdId,
            planDays: input.planDays,
            quoteVersion: input.quoteVersion,
            capability: input.capability,
            capabilitySurcharge: input.capabilitySurcharge,
          },
          () => {
            const u = requireUser();
            if (!activeHold || activeHold.id !== input.holdId) {
              throw new StorefrontApiError(404, 'HOLD_NOT_FOUND', 'Hold not found');
            }
            const plan = plans.find(p => p.days === input.planDays);
            if (!plan) throw new StorefrontApiError(409, 'PLAN_UNAVAILABLE', 'Plan unavailable');
            if (plan.quoteVersion !== input.quoteVersion) {
              throw new StorefrontApiError(409, 'PRICE_CHANGED', 'Request a current quote');
            }
            const chosenCap = chooseCapability(input, plan.days, 'RECEIVE');
            const totalPoints = plan.points + chosenCap.surcharge;
            if (u.pointsBalance < totalPoints) {
              throw new StorefrontApiError(409, 'INSUFFICIENT_POINTS', 'Insufficient balance');
            }
            const item = inventory.find(i => i.id === activeHold!.numberId);
            if (!item || item.sold) throw new StorefrontApiError(409, 'NUMBER_TAKEN', 'Number taken');
            item.sold = true;
            activeHold = null;

            const nowIso = new Date().toISOString();
            const expiresAt = isoAfter(plan.days * DAY_MS);
            const holdUntil = isoAfter((plan.days + 7) * DAY_MS);
            const leaseId = createIdempotencyKey();
            const orderNo = makeOrderNo(orderPrefix, seq++);
            addPointEntry('SPEND', -totalPoints, `Rent ${item.full} (${plan.days}d)`, orderNo);

            const lease: StorefrontLease = {
              id: leaseId,
              number: item.full,
              area: item.area,
              status: 'ACTIVE',
              startedAt: nowIso,
              expiresAt,
              holdUntil,
              renewable: true,
              quota: defaultQuota(),
              unread: 1,
              messageCount: 1,
              ...(isDuplex ? { capability: chosenCap.code } : {}),
              upstreamHealth: 'HEALTHY',
            };
            leases.unshift(lease);
            leaseMessages.set(leaseId, [
              {
                id: createIdempotencyKey(),
                sender: 'Westripa Demo',
                body: 'Your verification code is 482910. Valid for 10 minutes.',
                code: '482910',
                receivedAt: nowIso,
                readAt: null,
                contentExpiresAt: isoAfter(30 * DAY_MS),
              },
            ]);

            const order: StorefrontOrder = {
              id: createIdempotencyKey(),
              orderNo,
              kind: 'RENT',
              status: 'COMPLETED',
              number: item.full,
              leaseId,
              planDays: plan.days,
              packSize: null,
              points: totalPoints,
              createdAt: nowIso,
              expiresAt,
              failureReason: null,
            };
            orders.unshift(order);
            return order;
          },
        ),
    },
    leases: {
      list: async () => {
        requireUser();
        return [...leases];
      },
      detail: async (leaseId): Promise<LeaseDetail> => {
        requireUser();
        const lease = leases.find(l => l.id === leaseId);
        if (!lease) throw new StorefrontApiError(404, 'LEASE_NOT_FOUND', 'Lease not found');
        return {
          lease,
          periods: [{ orderNo: makeOrderNo(orderPrefix, 1), days: 30, startsAt: lease.startedAt, endsAt: lease.expiresAt }],
          packs: [],
          forwardingTargetCount: forwardTargets.filter(t => t.status === 'ACTIVE').length,
        };
      },
      renewalOptions: async leaseId => {
        requireUser();
        const lease = leases.find(l => l.id === leaseId);
        if (!lease) throw new StorefrontApiError(404, 'LEASE_NOT_FOUND', 'Lease not found');
        const base = Math.max(Date.now(), new Date(lease.expiresAt).getTime());
        return {
          renewable: lease.renewable,
          options: plans.map(p => ({ ...p, newExpiresAt: new Date(base + p.days * DAY_MS).toISOString() })),
          ...(capabilityOffers ? { capabilities: capabilityOffers, capability: lease.capability ?? 'RECEIVE' } : {}),
        };
      },
      renew: async (leaseId, input, callOptions) =>
        runIdempotent(
          callOptions?.idempotencyKey,
          {
            kind: 'RENEW',
            leaseId,
            planDays: input.planDays,
            quoteVersion: input.quoteVersion,
            capability: input.capability,
            capabilitySurcharge: input.capabilitySurcharge,
          },
          () => {
            const u = requireUser();
            const lease = leases.find(l => l.id === leaseId);
            if (!lease) throw new StorefrontApiError(404, 'LEASE_NOT_FOUND', 'Lease not found');
            const plan = plans.find(p => p.days === input.planDays);
            if (!plan) throw new StorefrontApiError(409, 'PLAN_UNAVAILABLE', 'Plan unavailable');
            if (plan.quoteVersion !== input.quoteVersion) {
              throw new StorefrontApiError(409, 'PRICE_CHANGED', 'Request a current quote');
            }
            // Match backend: preserve current capability tier when omitted on renewal.
            const chosenCap = chooseCapability(input, plan.days, lease.capability ?? 'RECEIVE');
            const total = plan.points + chosenCap.surcharge;
            if (u.pointsBalance < total) throw new StorefrontApiError(409, 'INSUFFICIENT_POINTS', 'Insufficient balance');
            const base = Math.max(Date.now(), new Date(lease.expiresAt).getTime());
            lease.expiresAt = new Date(base + plan.days * DAY_MS).toISOString();
            lease.holdUntil = new Date(base + (plan.days + 7) * DAY_MS).toISOString();
            if (isDuplex) lease.capability = chosenCap.code;
            const orderNo = makeOrderNo(orderPrefix, seq++);
            addPointEntry('SPEND', -total, `Renew ${lease.number} (${plan.days}d)`, orderNo);
            const order: StorefrontOrder = {
              id: createIdempotencyKey(),
              orderNo,
              kind: 'RENEW',
              status: 'COMPLETED',
              number: lease.number,
              leaseId: lease.id,
              planDays: plan.days,
              packSize: null,
              points: total,
              createdAt: new Date().toISOString(),
              expiresAt: lease.expiresAt,
              failureReason: null,
            };
            orders.unshift(order);
            return order;
          },
        ),
      holdOptions: async leaseId => {
        requireUser();
        const lease = leases.find(l => l.id === leaseId);
        if (!lease) throw new StorefrontApiError(404, 'LEASE_NOT_FOUND', 'Lease not found');
        const base = Math.max(Date.now(), new Date(lease.holdUntil).getTime());
        return {
          available: true,
          maxDays: 90,
          options: [{ days: 30, points: 299, quoteVersion: 1, newHoldUntil: new Date(base + 30 * DAY_MS).toISOString() }],
        };
      },
      extendHold: async (leaseId, input, callOptions) =>
        runIdempotent(
          callOptions?.idempotencyKey,
          { kind: 'HOLD_EXTEND', leaseId, planDays: input.planDays, quoteVersion: input.quoteVersion },
          () => {
            const u = requireUser();
            const lease = leases.find(l => l.id === leaseId);
            if (!lease) throw new StorefrontApiError(404, 'LEASE_NOT_FOUND', 'Lease not found');
            if (input.planDays !== 30) throw new StorefrontApiError(409, 'PLAN_UNAVAILABLE', 'Hold plan unavailable');
            if (input.quoteVersion !== 1) throw new StorefrontApiError(409, 'PRICE_CHANGED', 'Request a current quote');
            if (u.pointsBalance < 299) throw new StorefrontApiError(409, 'INSUFFICIENT_POINTS', 'Insufficient balance');
            const base = Math.max(Date.now(), new Date(lease.holdUntil).getTime());
            lease.holdUntil = new Date(base + input.planDays * DAY_MS).toISOString();
            const orderNo = makeOrderNo(orderPrefix, seq++);
            addPointEntry('SPEND', -299, `Hold ${lease.number} (${input.planDays}d)`, orderNo);
            const order: StorefrontOrder = {
              id: createIdempotencyKey(),
              orderNo,
              kind: 'HOLD_EXTEND',
              status: 'COMPLETED',
              number: lease.number,
              leaseId: lease.id,
              planDays: input.planDays,
              packSize: null,
              points: 299,
              createdAt: new Date().toISOString(),
              expiresAt: lease.holdUntil,
              failureReason: null,
            };
            orders.unshift(order);
            return order;
          },
        ),
      refreshQuota: async leaseId => {
        requireUser();
        const lease = leases.find(l => l.id === leaseId);
        if (!lease) throw new StorefrontApiError(404, 'LEASE_NOT_FOUND', 'Lease not found');
        lease.quota = defaultQuota();
        return lease.quota;
      },
    },
    messages: {
      inbox: async () => {
        requireUser();
        return leases.flatMap(l => (leaseMessages.get(l.id) ?? []).map(m => ({ ...m, leaseId: l.id, number: l.number })));
      },
      list: async leaseId => {
        requireUser();
        return { items: [...(leaseMessages.get(leaseId) ?? [])], nextCursor: null };
      },
      markRead: async (leaseId, ids) => {
        requireUser();
        const msgs = leaseMessages.get(leaseId) ?? [];
        const now = new Date().toISOString();
        let updated = 0;
        for (const msg of msgs) {
          if (!msg.readAt && (!ids || ids.includes(msg.id))) {
            msg.readAt = now;
            updated++;
          }
        }
        const lease = leases.find(l => l.id === leaseId);
        if (lease) lease.unread = msgs.filter(m => !m.readAt).length;
        return { updated };
      },
    },
    packs: {
      list: async () => [
        { size: 100, points: 200 },
        { size: 300, points: 500 },
        { size: 500, points: 800 },
      ],
      purchase: async (leaseId, input, callOptions) =>
        runIdempotent(
          callOptions?.idempotencyKey,
          { kind: 'SMS_PACK', leaseId, size: input.size },
          () => {
            const u = requireUser();
            const lease = leases.find(l => l.id === leaseId);
            if (!lease) throw new StorefrontApiError(404, 'LEASE_NOT_FOUND', 'Lease not found');
            const cost = input.size === 100 ? 200 : input.size === 300 ? 500 : 800;
            if (u.pointsBalance < cost) throw new StorefrontApiError(409, 'INSUFFICIENT_POINTS', 'Insufficient balance');
            const orderNo = makeOrderNo(orderPrefix, seq++);
            addPointEntry('SPEND', -cost, `SMS pack +${input.size}`, orderNo);
            const order: StorefrontOrder = {
              id: createIdempotencyKey(),
              orderNo,
              kind: 'SMS_PACK',
              status: 'COMPLETED',
              number: lease.number,
              leaseId: lease.id,
              planDays: null,
              packSize: input.size,
              points: cost,
              createdAt: new Date().toISOString(),
              expiresAt: null,
              failureReason: null,
            };
            orders.unshift(order);
            return order;
          },
        ),
    },
    wallet: {
      points: async () => {
        const u = requireUser();
        return { balance: u.pointsBalance, bonus: 0, items: [...pointLedger], nextCursor: null };
      },
      rechargeOverview: async () => {
        const u = requireUser();
        return {
          enabled: true,
          pointsBalance: u.pointsBalance,
          paymentMode: 'mock',
          stripeAvailable: true,
          stripeMinMinor: 1000,
          rules: {
            enabled: true,
            dailyMinor: 100000,
            currency: 'USD',
            fractionDigits: 2,
            minimumMinor: 500,
            maximumMinor: 50000,
            presetsMinor: [1000, 2000, 5000],
            exchangeAmountMinor: 1,
            exchangePoints: 1,
          },
        };
      },
      createRecharge: async input => {
        const u = requireUser();
        const key = requireIdempotencyKey(input.idempotencyKey);
        const scopedKey = `${u.id}:${key}`;
        const fingerprint = JSON.stringify({ amountMinor: input.amountMinor, paymentMethod: input.paymentMethod ?? 'STRIPE' });
        const existing = rechargeIdempotencyStore.get(scopedKey);
        if (existing) {
          if (existing.fingerprint !== fingerprint) {
            throw new StorefrontApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency key was already used with different recharge parameters');
          }
          return { ...existing.order };
        }
        const id = createIdempotencyKey();
        const rec: RechargeOrder = {
          id,
          orderNumber: `RC${Date.now()}`,
          currency: 'USD',
          fractionDigits: 2,
          amountMinor: input.amountMinor,
          points: input.amountMinor,
          status: 'PENDING',
          paymentMethod: input.paymentMethod ?? 'STRIPE',
          createdAt: new Date().toISOString(),
          paidAt: null,
          creditedAt: null,
          pmId: null,
          providerState: 'PENDING',
          redirectUrl: null,
        };
        rechargeOrders.set(id, rec);
        rechargeIdempotencyStore.set(scopedKey, { fingerprint, order: rec });
        return { ...rec };
      },
      rechargeOrder: async orderId => {
        requireUser();
        const rec = rechargeOrders.get(orderId);
        if (!rec) throw new StorefrontApiError(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
        return rec;
      },
      refreshRecharge: async orderId => {
        requireUser();
        const rec = rechargeOrders.get(orderId);
        if (!rec) throw new StorefrontApiError(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
        return rec;
      },
      cancelRecharge: async orderId => {
        requireUser();
        const rec = rechargeOrders.get(orderId);
        if (!rec) throw new StorefrontApiError(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
        rec.status = 'CANCELLED';
        return rec;
      },
      rechargeRecords: async () => {
        requireUser();
        const list = [...rechargeOrders.values()];
        return { data: list, pagination: { page: 1, pageSize: 20, totalItems: list.length, totalPages: 1 } };
      },
      mockRechargePay: async (orderId, input) => {
        requireUser();
        const rec = rechargeOrders.get(orderId);
        if (!rec) throw new StorefrontApiError(404, 'RECHARGE_ORDER_NOT_FOUND', 'Recharge order not found');
        if (input.state === 'completed' && rec.status === 'PENDING') {
          const now = new Date().toISOString();
          rec.status = 'SUCCEEDED';
          rec.paidAt = now;
          rec.creditedAt = now;
          addPointEntry('RECHARGE', rec.points, `Mock recharge ${rec.orderNumber}`, null);
        } else if (input.state === 'failed') {
          rec.status = 'FAILED';
        }
        return rec;
      },
    },
    forwarding: {
      targets: async () => {
        requireUser();
        return { items: [...forwardTargets], mode: 'mock', channels: ['EMAIL', 'WEBHOOK', 'TELEGRAM'] };
      },
      createTarget: async input => {
        requireUser();
        const target: ForwardTarget = {
          id: createIdempotencyKey(),
          channel: input.channel,
          destination: input.destination,
          scope: input.scope,
          leaseId: input.leaseId ?? null,
          contentMode: input.contentMode ?? 'CODE_ONLY',
          status: 'PENDING_VERIFY',
          verifiedAt: null,
          consecutiveFailures: 0,
          createdAt: new Date().toISOString(),
        };
        forwardTargets.unshift(target);
        return {
          target,
          secret: input.channel === 'WEBHOOK' ? 'whsec_fake_demo_secret' : null,
          verification: { expiresAt: isoAfter(15 * 60 * 1000), telegramUrl: null, mockCode: '123456', mockToken: null },
        };
      },
      updateTarget: async (targetId, input) => {
        requireUser();
        const target = forwardTargets.find(t => t.id === targetId);
        if (!target) throw new StorefrontApiError(404, 'NOT_FOUND', 'Target not found');
        if (input.contentMode) target.contentMode = input.contentMode;
        if (input.status) target.status = input.status;
        return target;
      },
      deleteTarget: async targetId => {
        requireUser();
        const idx = forwardTargets.findIndex(t => t.id === targetId);
        if (idx >= 0) forwardTargets.splice(idx, 1);
        return { disabled: idx >= 0 };
      },
      verifyTarget: async targetId => {
        requireUser();
        const target = forwardTargets.find(t => t.id === targetId);
        if (!target) throw new StorefrontApiError(404, 'NOT_FOUND', 'Target not found');
        target.status = 'ACTIVE';
        target.verifiedAt = new Date().toISOString();
        return target;
      },
      testTarget: async targetId => {
        requireUser();
        const target = forwardTargets.find(t => t.id === targetId);
        if (!target) throw new StorefrontApiError(404, 'NOT_FOUND', 'Target not found');
        return { target, verification: { expiresAt: isoAfter(15 * 60 * 1000), mockCode: '123456' } };
      },
      jobs: async () => {
        requireUser();
        return [...forwardJobs];
      },
    },
    developerKey: {
      get: async () => {
        requireUser();
        return { key: buyerKey };
      },
      create: async () => {
        requireUser();
        const secret = `ol_fake_${createIdempotencyKey().replaceAll('-', '')}`;
        buyerKey = { suffix: secret.slice(-6), createdAt: new Date().toISOString() };
        return { key: buyerKey, secret };
      },
      revoke: async () => {
        requireUser();
        const existed = Boolean(buyerKey);
        buyerKey = null;
        return { revoked: existed };
      },
    },
    referral: {
      overview: async () => {
        requireUser();
        return {
          enabled: true,
          code: 'DEMO2026',
          rule: { ratePercent: 10, rewardDays: 30, capPerFriend: 5000, settleDays: 7 },
          stats: { invited: 0, ordered: 0, earned: 0, pending: 0 },
        };
      },
      friends: async () => {
        requireUser();
        return { items: [], nextCursor: null };
      },
    },
  };
}
