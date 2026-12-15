/**
 * Standalone TypeScript contracts for Westripa Storefront API v1.
 * Zero dependency on backend internal packages (`@westripa/contracts` / NestJS).
 */

export type TenantSiteId = 'ownline' | 'duplex';

export interface TenantProductSupport {
  twoWaySms: boolean;
  mms: boolean;
  sipVoice: boolean;
  aiCopilot: boolean;
  b2bTeam: boolean;
}

export interface TenantCapabilities {
  siteId: TenantSiteId;
  brandName: 'OwnLine' | 'NoonPing';
  twoWaySms: boolean;
  mms: boolean;
  sipVoice: boolean;
  aiCopilot: boolean;
  b2bTeam: boolean;
  whiteLabelShops: boolean;
  emailSignIn: boolean;
  smsPacks: boolean;
  referral: boolean;
  forwarding: boolean;
  developerApiKey: boolean;
  productSupport: TenantProductSupport;
}

export type ShopTheme = 'teal' | 'ink' | 'amber' | 'rose' | 'violet' | 'slate';

export interface ShopBrand {
  slug: string;
  name: string;
  intro: string;
  contact: string;
  footer: string;
  theme: ShopTheme;
  brandColor: string | null;
  logoUrl: string | null;
  faviconUrl: string | null;
}

export type StorefrontSite =
  | {
      kind: 'OFFICIAL';
      shop: ShopBrand | null;
      packs?: boolean;
      shopBaseDomain?: string | null;
      turnstileSiteKey?: string | null;
      capabilities: TenantCapabilities;
    }
  | {
      kind: 'SHOP';
      shop: ShopBrand;
      packs?: boolean;
      turnstileSiteKey?: string | null;
      capabilities: TenantCapabilities;
    }
  | {
      kind: 'REDIRECT';
      location: string;
      capabilities: TenantCapabilities;
    }
  | {
      kind: 'UNKNOWN';
      capabilities: TenantCapabilities;
    };

export type WorkspaceMode = 'RETAIL' | 'TEAM_OWNER' | 'TEAM_MEMBER';

export interface StorefrontUser {
  id: string;
  email: string;
  displayName: string;
  isDemo: boolean;
  pointsBalance: number;
  createdAt: string;
  role: 'USER' | 'ADMIN';
  authKind: 'LOCAL' | 'PINCLODE';
  publicNo?: number;
  agentId: string | null;
  workspaceMode?: WorkspaceMode;
  teamName?: string | null;
  teamAgentId?: string | null;
}

export interface LoginInput {
  email: string;
  password: string;
  turnstileToken?: string;
}

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
  emailCode?: string;
  turnstileToken?: string;
}

export interface EmailCodeInput {
  email: string;
  turnstileToken?: string;
}

export interface EmailCodeSentResult {
  sent: boolean;
  expiresAt: string;
  resendAfterSeconds: number;
}

export interface PasswordResetResult {
  changed: boolean;
}

export interface EmailSignInInput {
  email: string;
  emailCode: string;
  claimGuest?: true;
}

export interface ForgotPasswordInput {
  email: string;
  turnstileToken?: string;
}

export interface ResetPasswordInput {
  token: string;
  newPassword: string;
}

export type ProfileUpdateInput =
  | { displayName: string }
  | { field: 'displayName'; displayName: string }
  | { field: 'email'; email: string; currentPassword: string }
  | { field: 'phoneNumber'; phoneNumber: string; currentPassword: string }
  | { field: 'password'; newPassword: string; currentPassword: string };

export type CapabilityCode = 'RECEIVE' | 'SEND' | 'MMS' | 'MMS_VOICE' | 'VOICE';

export interface CapabilityOffer {
  code: CapabilityCode;
  surchargePer30d: number;
  purchasable: boolean;
}

export interface NumberQuota {
  state: 'OK' | 'EXHAUSTED' | 'UNKNOWN';
  total: number | null;
  remaining: number | null;
  updatedAt: string | null;
  source: 'mock' | 'pc';
}

export interface NumberPlan {
  days: number;
  points: number;
  quoteVersion: number;
  firstDays?: number | null;
  addDays?: number | null;
}

export interface SmsPack {
  size: 100 | 300 | 500;
  points: number | null;
}

export interface CatalogArea {
  code: string;
  state: string;
  city: string;
  available: number;
}

export interface CatalogSummary {
  countries: Array<{ id: 'us'; name: string; available: number }>;
  plans: Array<{ days: number; points: number }>;
  minPoints: number | null;
  tiers?: Array<{ minDays: number; maxDays: number; points: number }> | null;
}

export interface CatalogAreas {
  country: 'us';
  areas: CatalogArea[];
}

export interface CatalogTierStock {
  tiers: Array<{ minDays: number; maxDays: number; points: number; available: number }>;
  monthly: number | null;
}

export interface CatalogPickInput {
  minDays: number;
  maxDays: number;
  area?: string;
}

export interface PublicNumber {
  id: string;
  number: string;
  area: string;
  planDays: number[];
  firstDays?: number | null;
  fromPoints?: number | null;
}

export interface NumbersPage {
  items: PublicNumber[];
  nextCursor: string | null;
}

export interface NumberOffer {
  number: PublicNumber;
  plans: NumberPlan[];
  quota: NumberQuota;
}

export interface NumberHold {
  id: string;
  numberId: string;
  number: string;
  area: string;
  expiresAt: string;
  plans: NumberPlan[];
  quota: NumberQuota;
  capabilities?: CapabilityOffer[];
}

export interface RentInput {
  holdId: string;
  planDays: number;
  quoteVersion: number;
  capability?: CapabilityCode;
  capabilitySurcharge?: number;
}

export type OrderKind = 'RENT' | 'RENEW' | 'SMS_PACK' | 'HOLD_EXTEND' | 'ADMIN_SWAP';
export type OrderStatus = 'COMPLETED' | 'PENDING' | 'FAILED';

export interface StorefrontOrder {
  id: string;
  orderNo: string;
  kind: OrderKind;
  status: OrderStatus;
  number: string;
  leaseId: string | null;
  planDays: number | null;
  packSize: 100 | 300 | 500 | null;
  points: number;
  createdAt: string;
  expiresAt: string | null;
  failureReason: string | null;
}

export interface OrdersPage {
  items: StorefrontOrder[];
  nextCursor: string | null;
}

export type UpstreamHealth = 'HEALTHY' | 'MISSING' | 'OFFLINE' | 'EXPIRED' | 'CONFLICT';
export type LeaseStatus = 'ACTIVE' | 'HELD' | 'RELEASED';

export interface StorefrontLease {
  id: string;
  number: string;
  area: string;
  status: LeaseStatus;
  startedAt: string;
  expiresAt: string;
  holdUntil: string;
  renewable: boolean;
  quota: NumberQuota;
  unread: number;
  messageCount: number;
  capability?: CapabilityCode;
  upstreamHealth?: UpstreamHealth;
  sourceMissing?: boolean;
  resourceStatus?: string;
}

export interface LeasePeriod {
  orderNo: string;
  days: number;
  startsAt: string;
  endsAt: string;
}

export interface LeasePackPurchase {
  id: string;
  orderNo: string;
  size: 100 | 300 | 500;
  status: 'PENDING' | 'APPLIED' | 'FAILED';
  createdAt: string;
}

export interface LeaseDetail {
  lease: StorefrontLease;
  periods: LeasePeriod[];
  packs: LeasePackPurchase[];
  forwardingTargetCount: number;
}

export interface RenewalOptions {
  renewable: boolean;
  options: Array<NumberPlan & { newExpiresAt: string }>;
  capabilities?: CapabilityOffer[];
  capability?: CapabilityCode;
}

export interface RenewInput {
  planDays: number;
  quoteVersion: number;
  capability?: CapabilityCode;
  capabilitySurcharge?: number;
}

export interface HoldOptions {
  available: boolean;
  maxDays: number;
  options: Array<NumberPlan & { newHoldUntil: string }>;
}

export interface HoldExtendInput {
  planDays: number;
  quoteVersion: number;
}

export interface LeaseMessage {
  id: string;
  sender: string;
  body: string;
  code: string | null;
  receivedAt: string;
  readAt: string | null;
  contentExpiresAt?: string;
}

export interface InboxMessage extends LeaseMessage {
  leaseId: string;
  number: string;
}

export interface MessagesPage {
  items: LeaseMessage[];
  nextCursor: string | null;
}

export type PointEntryKind = 'GRANT' | 'SPEND' | 'REFUND' | 'OTHER' | 'RECHARGE' | 'REFERRAL';

export interface PointEntry {
  id: string;
  kind: PointEntryKind;
  points: number;
  balanceAfter: number;
  description: string;
  orderNo: string | null;
  createdAt: string;
}

export interface PointsLedger {
  balance: number;
  bonus: number;
  items: PointEntry[];
  nextCursor: string | null;
  summary?: {
    received: number;
    spent: number;
    dailySpent: Array<{ day: string; points: number }>;
  };
}

export type RechargePaymentMethod = 'USDT' | 'STRIPE' | 'WECHAT_PAY';
export type RechargeStatus =
  | 'PENDING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELLED'
  | 'CHECKING'
  | 'PAID_UNCREDITED'
  | 'PAID'
  | 'REFUNDING'
  | 'REFUNDED';

export interface CardFeeRate {
  percentBps: number;
  fixedMinor: number;
}

export interface CardFee {
  creditMinor: number;
  feeMinor: number;
  chargedMinor: number;
}

export interface RechargeRules {
  enabled: boolean;
  dailyMinor: number | null;
  currency: string;
  fractionDigits: number;
  minimumMinor: number;
  maximumMinor: number;
  presetsMinor: number[];
  exchangeAmountMinor: number | null;
  exchangePoints: number | null;
}

export interface RechargeOverview {
  enabled: boolean;
  pointsBalance: number;
  rules: RechargeRules | null;
  paymentMode: 'mock' | 'real';
  ownPaymentPage?: boolean;
  stripeAvailable?: boolean;
  stripeFee?: CardFeeRate;
  stripeMinMinor?: number;
  wechatPayAvailable?: boolean;
  wechatPayFee?: CardFeeRate;
  wechatPayMinMinor?: number;
}

export interface RechargeCreateInput {
  amountMinor: number;
  idempotencyKey: string;
  paymentMethod?: RechargePaymentMethod;
}

export interface RechargeRecord {
  id: string;
  orderNumber: string;
  currency: string;
  fractionDigits: number;
  amountMinor: number;
  points: number;
  status: RechargeStatus;
  paymentMethod: string | null;
  createdAt: string;
  paidAt: string | null;
  creditedAt: string | null;
}

export interface RechargeOrder extends RechargeRecord {
  pmId: string | null;
  providerState: string | null;
  redirectUrl: string | null;
  payment?: {
    network: string;
    token: string;
    address: string;
    amount: string;
    expiresAt: string | null;
  } | null;
  cardFee?: CardFee | null;
  stripeMethod?: 'card' | 'wechat_pay' | null;
}

export interface Pagination {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface RechargeRecordsPage {
  data: RechargeRecord[];
  pagination: Pagination;
}

export type ForwardChannel = 'EMAIL' | 'TELEGRAM' | 'WEBHOOK' | 'FEISHU' | 'WECOM';
export type ForwardContentMode = 'CODE_ONLY' | 'FULL' | 'EVENT';

export interface ForwardTarget {
  id: string;
  channel: ForwardChannel;
  destination: string;
  scope: 'ALL' | 'LEASE';
  leaseId: string | null;
  contentMode: ForwardContentMode;
  status: 'PENDING_VERIFY' | 'ACTIVE' | 'PAUSED' | 'DISABLED';
  verifiedAt: string | null;
  consecutiveFailures: number;
  createdAt: string;
}

export interface ForwardTargetsResponse {
  items: ForwardTarget[];
  mode: 'mock' | 'real';
  channels?: ForwardChannel[];
}

export interface ForwardTargetInput {
  channel: ForwardChannel;
  destination: string;
  scope: 'ALL' | 'LEASE';
  leaseId?: string | null;
  contentMode?: ForwardContentMode;
}

export interface ForwardTargetUpdateInput {
  contentMode?: ForwardContentMode;
  status?: 'ACTIVE' | 'PAUSED';
}

export interface ForwardCreateResponse {
  target: ForwardTarget;
  secret: string | null;
  verification: {
    expiresAt: string;
    telegramUrl: string | null;
    mockCode: string | null;
    mockToken: string | null;
  };
}

export interface ForwardTestResponse {
  target: ForwardTarget;
  verification: {
    expiresAt: string;
    mockCode: string | null;
    telegramUrl?: string | null;
  } | null;
}

export interface ForwardJob {
  id: string;
  targetId: string;
  messageId: string;
  channel: ForwardChannel;
  destination: string;
  status: 'PENDING' | 'SENT' | 'RETRYING' | 'FAILED' | 'SKIPPED';
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface BuyerKeyInfo {
  suffix: string;
  createdAt: string;
}

export interface BuyerKeyState {
  key: BuyerKeyInfo | null;
}

export interface BuyerKeyCreated {
  key: BuyerKeyInfo;
  secret: string;
}

export interface ReferralOverview {
  enabled: boolean;
  code: string | null;
  rule: {
    ratePercent: number;
    rewardDays: number | null;
    capPerFriend: number | null;
    settleDays: number;
  };
  stats: {
    invited: number;
    ordered: number;
    earned: number;
    pending: number;
  };
}

export interface ReferralFriend {
  id: string;
  name: string;
  joinedAt: string;
  firstOrderAt: string | null;
  spentPoints: number;
  earnedPoints: number;
  rewardUntil: string | null;
}

export interface ReferralFriendsPage {
  items: ReferralFriend[];
  nextCursor: string | null;
}

export interface RequestCallOptions {
  signal?: AbortSignal;
  idempotencyKey?: string;
}

/**
 * Money-moving commerce operations require an explicit caller-managed `idempotencyKey`
 * bound to one user intent and reused across retries to prevent double charges.
 */
export interface IdempotentCallOptions {
  signal?: AbortSignal;
  idempotencyKey: string;
}

export interface StorefrontClient {
  site: {
    get: (options?: RequestCallOptions) => Promise<StorefrontSite>;
    openapi: (options?: RequestCallOptions) => Promise<Record<string, unknown>>;
  };
  auth: {
    me: (options?: RequestCallOptions) => Promise<StorefrontUser>;
    login: (input: LoginInput, options?: RequestCallOptions) => Promise<StorefrontUser>;
    register: (input: RegisterInput, options?: RequestCallOptions) => Promise<StorefrontUser>;
    registerEmailCodeRequirement: (options?: RequestCallOptions) => Promise<{ required: boolean }>;
    sendRegisterEmailCode: (input: EmailCodeInput, options?: RequestCallOptions) => Promise<EmailCodeSentResult>;
    sendEmailSignInCode: (input: EmailCodeInput, options?: RequestCallOptions) => Promise<EmailCodeSentResult>;
    emailSignIn: (input: EmailSignInInput, options?: RequestCallOptions) => Promise<StorefrontUser>;
    forgotPassword: (input: ForgotPasswordInput, options?: RequestCallOptions) => Promise<{ accepted: boolean }>;
    resetPassword: (input: ResetPasswordInput, options?: RequestCallOptions) => Promise<PasswordResetResult>;
    logout: (options?: RequestCallOptions) => Promise<{ loggedOut: boolean }>;
    updateProfile: (input: ProfileUpdateInput, options?: RequestCallOptions) => Promise<StorefrontUser>;
  };
  catalog: {
    summary: (options?: RequestCallOptions) => Promise<CatalogSummary>;
    areas: (params?: { country?: 'us' }, options?: RequestCallOptions) => Promise<CatalogAreas>;
    tiers: (params?: { area?: string }, options?: RequestCallOptions) => Promise<CatalogTierStock>;
    pick: (input: CatalogPickInput, options?: RequestCallOptions) => Promise<{ numberId: string }>;
    numbers: (
      params?: { country?: 'us'; area?: string; digits?: string; cursor?: string | null; limit?: number },
      options?: RequestCallOptions,
    ) => Promise<NumbersPage>;
    numberOffer: (numberId: string, options?: RequestCallOptions) => Promise<NumberOffer>;
  };
  holds: {
    create: (input: { numberId: string }, options?: RequestCallOptions) => Promise<NumberHold>;
    current: (options?: RequestCallOptions) => Promise<NumberHold | null>;
    release: (holdId: string, options?: RequestCallOptions) => Promise<{ released: boolean }>;
  };
  orders: {
    list: (params?: { cursor?: string | null; limit?: number }, options?: RequestCallOptions) => Promise<OrdersPage>;
    detail: (orderId: string, options?: RequestCallOptions) => Promise<StorefrontOrder>;
    rent: (input: RentInput, options: IdempotentCallOptions) => Promise<StorefrontOrder>;
  };
  leases: {
    list: (options?: RequestCallOptions) => Promise<StorefrontLease[]>;
    detail: (leaseId: string, options?: RequestCallOptions) => Promise<LeaseDetail>;
    renewalOptions: (leaseId: string, options?: RequestCallOptions) => Promise<RenewalOptions>;
    renew: (leaseId: string, input: RenewInput, options: IdempotentCallOptions) => Promise<StorefrontOrder>;
    holdOptions: (leaseId: string, options?: RequestCallOptions) => Promise<HoldOptions>;
    extendHold: (leaseId: string, input: HoldExtendInput, options: IdempotentCallOptions) => Promise<StorefrontOrder>;
    refreshQuota: (leaseId: string, options?: RequestCallOptions) => Promise<unknown>;
  };
  messages: {
    inbox: (options?: RequestCallOptions) => Promise<InboxMessage[]>;
    list: (
      leaseId: string,
      params?: { cursor?: string | null; limit?: number },
      options?: RequestCallOptions,
    ) => Promise<MessagesPage>;
    markRead: (leaseId: string, ids?: string[], options?: RequestCallOptions) => Promise<{ updated: number }>;
  };
  packs: {
    list: (options?: RequestCallOptions) => Promise<SmsPack[]>;
    purchase: (leaseId: string, input: { size: 100 | 300 | 500 }, options: IdempotentCallOptions) => Promise<StorefrontOrder>;
  };
  wallet: {
    points: (
      params?: { cursor?: string | null; limit?: number; kind?: PointEntryKind; tz?: string },
      options?: RequestCallOptions,
    ) => Promise<PointsLedger>;
    rechargeOverview: (options?: RequestCallOptions) => Promise<RechargeOverview>;
    createRecharge: (input: RechargeCreateInput, options?: RequestCallOptions) => Promise<RechargeOrder>;
    rechargeOrder: (orderId: string, options?: RequestCallOptions) => Promise<RechargeOrder>;
    refreshRecharge: (orderId: string, options?: RequestCallOptions) => Promise<RechargeOrder>;
    cancelRecharge: (orderId: string, options?: RequestCallOptions) => Promise<RechargeOrder>;
    rechargeRecords: (
      params?: { page?: number; pageSize?: number; status?: RechargeStatus | '' },
      options?: RequestCallOptions,
    ) => Promise<RechargeRecordsPage>;
    mockRechargePay: (
      orderId: string,
      input: { state: 'completed' | 'failed' },
      options?: RequestCallOptions,
    ) => Promise<RechargeOrder>;
  };
  forwarding: {
    targets: (options?: RequestCallOptions) => Promise<ForwardTargetsResponse>;
    createTarget: (input: ForwardTargetInput, options?: RequestCallOptions) => Promise<ForwardCreateResponse>;
    updateTarget: (targetId: string, input: ForwardTargetUpdateInput, options?: RequestCallOptions) => Promise<ForwardTarget>;
    deleteTarget: (targetId: string, options?: RequestCallOptions) => Promise<{ disabled: boolean }>;
    verifyTarget: (targetId: string, input: { code: string }, options?: RequestCallOptions) => Promise<ForwardTarget>;
    testTarget: (targetId: string, options?: RequestCallOptions) => Promise<ForwardTestResponse>;
    jobs: (options?: RequestCallOptions) => Promise<ForwardJob[]>;
  };
  developerKey: {
    get: (options?: RequestCallOptions) => Promise<BuyerKeyState>;
    create: (options?: RequestCallOptions) => Promise<BuyerKeyCreated>;
    revoke: (options?: RequestCallOptions) => Promise<{ revoked: boolean }>;
  };
  referral: {
    overview: (options?: RequestCallOptions) => Promise<ReferralOverview>;
    friends: (params?: { cursor?: string | null; limit?: number }, options?: RequestCallOptions) => Promise<ReferralFriendsPage>;
  };
}
