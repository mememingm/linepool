import { z } from 'zod';
import {
  apiErrorSchema,
  emailSignInCodeInputSchema,
  emailSignInInputSchema,
  forgotPasswordInputSchema,
  loginInputSchema,
  paginationSchema,
  registerEmailCodeInputSchema,
  registerInputSchema,
  resetPasswordInputSchema,
  userSchema,
} from '@westripa/contracts';
import {
  ownlineAccountProfileInputSchema,
  ownlineAreasSchema,
  ownlineBuyerKeyCreatedSchema,
  ownlineBuyerKeyRevokedSchema,
  ownlineBuyerKeyStateSchema,
  ownlineCatalogSummarySchema,
  ownlineForwardCreateSchema,
  ownlineForwardJobsSchema,
  ownlineForwardTargetInputSchema,
  ownlineForwardTargetSchema,
  ownlineForwardTargetUpdateInputSchema,
  ownlineForwardTargetsSchema,
  ownlineForwardTestSchema,
  ownlineForwardVerifyInputSchema,
  ownlineHoldExtendInputSchema,
  ownlineHoldInputSchema,
  ownlineHoldOptionsSchema,
  ownlineHoldReleaseSchema,
  ownlineHoldSchema,
  ownlineInboxMessageSchema,
  ownlineLeaseDetailSchema,
  ownlineLeasesSchema,
  ownlineMarkReadInputSchema,
  ownlineMarkReadResultSchema,
  ownlineMessagesPageSchema,
  ownlineNumberOfferSchema,
  ownlineNumbersPageSchema,
  ownlineOrderSchema,
  ownlineOrdersPageSchema,
  ownlinePackInputSchema,
  ownlinePacksSchema,
  ownlinePickInputSchema,
  ownlinePickSchema,
  ownlinePointsSchema,
  ownlineRechargeCreateInputSchema,
  ownlineRechargeMockPayInputSchema,
  ownlineRechargeOrderSchema,
  ownlineRechargeOverviewSchema,
  ownlineRechargeRecordSchema,
  ownlineRenewInputSchema,
  ownlineRenewalOptionsSchema,
  ownlineRentInputSchema,
  ownlineSiteSchema,
  ownlineTierStockSchema,
} from '@westripa/contracts/ownline';
import { tenantCapabilitiesSchema } from './capabilities.js';

type JsonObject = Record<string, unknown>;

const storefrontSiteResponseSchema = z.object({
  data: ownlineSiteSchema.and(z.object({ capabilities: tenantCapabilitiesSchema })),
});

const referralOverviewSchema = z.object({
  enabled: z.boolean(),
  code: z.string().nullable(),
  rule: z.object({
    ratePercent: z.number().positive(),
    rewardDays: z.number().int().positive().nullable(),
    capPerFriend: z.number().int().positive().nullable(),
    settleDays: z.number().int().nonnegative(),
  }),
  stats: z.object({
    invited: z.number().int().nonnegative(),
    ordered: z.number().int().nonnegative(),
    earned: z.number().int().nonnegative(),
    pending: z.number().int().nonnegative(),
  }),
});

const referralFriendsPageSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    name: z.string(),
    joinedAt: z.string(),
    firstOrderAt: z.string().nullable(),
    spentPoints: z.number().int().nonnegative(),
    earnedPoints: z.number().int().nonnegative(),
    rewardUntil: z.string().nullable(),
  })),
  nextCursor: z.string().nullable(),
});

function toSchema(schema: z.ZodType): JsonObject {
  const json = z.toJSONSchema(schema, { unrepresentable: 'any' }) as JsonObject;
  delete json.$schema;
  return json;
}

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
const dataEnvelope = (schemaName: string) => ({
  type: 'object',
  required: ['data'],
  properties: { data: ref(schemaName) },
});
const nullableDataEnvelope = (schemaName: string) => ({
  type: 'object',
  required: ['data'],
  properties: { data: { anyOf: [ref(schemaName), { type: 'null' }] } },
});
const jsonContent = (schema: JsonObject) => ({ 'application/json': { schema } });

const errorResponses = {
  '400': { description: 'Validation error', content: jsonContent(ref('ApiError')) },
  '401': { description: 'Authentication required', content: jsonContent(ref('ApiError')) },
  '403': { description: 'Forbidden', content: jsonContent(ref('ApiError')) },
  '404': { description: 'Resource or feature unavailable', content: jsonContent(ref('ApiError')) },
  '409': { description: 'Business conflict (e.g. NUMBER_TAKEN, PRICE_CHANGED)', content: jsonContent(ref('ApiError')) },
  '429': { description: 'Rate limited', content: jsonContent(ref('ApiError')) },
};

type OpSpec = {
  tag: string;
  operationId: string;
  summary: string;
  auth?: boolean;
  idempotency?: boolean;
  successStatus?: '200' | '201';
  parameters?: JsonObject[];
  requestBody?: string;
  responseSchema?: JsonObject;
};

function op(spec: OpSpec): JsonObject {
  const params: JsonObject[] = [...(spec.parameters ?? [])];
  if (spec.idempotency) {
    params.push({
      name: 'Idempotency-Key',
      in: 'header',
      required: true,
      description: 'Client-generated idempotency key (UUID recommended) bound to one business operation and reused across retries.',
      schema: { type: 'string', minLength: 8, maxLength: 128 },
    });
  }
  const status = spec.successStatus ?? '200';
  const result: JsonObject = {
    tags: [spec.tag],
    operationId: spec.operationId,
    summary: spec.summary,
    ...(spec.auth ? { security: [{ cookieAuth: [] }] } : {}),
    ...(params.length ? { parameters: params } : {}),
    ...(spec.requestBody ? {
      requestBody: { required: true, content: jsonContent(ref(spec.requestBody)) },
    } : {}),
    responses: {
      [status]: {
        description: status === '201' ? 'Created' : 'Success',
        content: jsonContent(spec.responseSchema ?? { type: 'object' }),
      },
      ...errorResponses,
    },
  };
  return result;
}

const pathId = (name = 'id', description = 'Resource UUID'): JsonObject => ({
  name, in: 'path', required: true, description, schema: { type: 'string', format: 'uuid' },
});
const queryStr = (name: string, description: string, required = false): JsonObject => ({
  name, in: 'query', required, description, schema: { type: 'string' },
});
const queryInt = (name: string, description: string, minimum = 1, maximum = 100): JsonObject => ({
  name, in: 'query', required: false, description, schema: { type: 'integer', minimum, maximum },
});

/**
 * Generates the OpenAPI 3.1.0 specification for the versioned Storefront API v1.
 * Built directly from the live Zod contracts so docs and SDK never drift from runtime validation.
 */
export function buildStorefrontOpenApiDocument(
  serverUrl = '/api/storefront/v1',
  cookieName = 'ownline_session',
): JsonObject {
  const schemas: Record<string, JsonObject> = {
    ApiError: toSchema(apiErrorSchema),
    TenantCapabilities: toSchema(tenantCapabilitiesSchema),
    StorefrontSiteResponse: toSchema(storefrontSiteResponseSchema),
    User: toSchema(userSchema),
    LoginInput: toSchema(loginInputSchema),
    RegisterInput: toSchema(registerInputSchema),
    RegisterEmailCodeInput: toSchema(registerEmailCodeInputSchema),
    EmailSignInCodeInput: toSchema(emailSignInCodeInputSchema),
    EmailSignInInput: toSchema(emailSignInInputSchema),
    ForgotPasswordInput: toSchema(forgotPasswordInputSchema),
    ResetPasswordInput: toSchema(resetPasswordInputSchema),
    ProfileUpdateInput: toSchema(ownlineAccountProfileInputSchema),
    CatalogSummary: toSchema(ownlineCatalogSummarySchema),
    CatalogAreas: toSchema(ownlineAreasSchema),
    CatalogTierStock: toSchema(ownlineTierStockSchema),
    CatalogPickInput: toSchema(ownlinePickInputSchema),
    CatalogPickResult: toSchema(ownlinePickSchema),
    NumbersPage: toSchema(ownlineNumbersPageSchema),
    NumberOffer: toSchema(ownlineNumberOfferSchema),
    HoldInput: toSchema(ownlineHoldInputSchema),
    Hold: toSchema(ownlineHoldSchema),
    HoldRelease: toSchema(ownlineHoldReleaseSchema),
    RentInput: toSchema(ownlineRentInputSchema),
    Order: toSchema(ownlineOrderSchema),
    OrdersPage: toSchema(ownlineOrdersPageSchema),
    LeasesList: toSchema(ownlineLeasesSchema),
    LeaseDetail: toSchema(ownlineLeaseDetailSchema),
    RenewalOptions: toSchema(ownlineRenewalOptionsSchema),
    RenewInput: toSchema(ownlineRenewInputSchema),
    HoldOptions: toSchema(ownlineHoldOptionsSchema),
    HoldExtendInput: toSchema(ownlineHoldExtendInputSchema),
    InboxMessages: toSchema(z.array(ownlineInboxMessageSchema)),
    MessagesPage: toSchema(ownlineMessagesPageSchema),
    MarkReadInput: toSchema(ownlineMarkReadInputSchema),
    MarkReadResult: toSchema(ownlineMarkReadResultSchema),
    SmsPacks: toSchema(ownlinePacksSchema),
    SmsPackInput: toSchema(ownlinePackInputSchema),
    PointsLedger: toSchema(ownlinePointsSchema),
    RechargeOverview: toSchema(ownlineRechargeOverviewSchema),
    RechargeCreateInput: toSchema(ownlineRechargeCreateInputSchema),
    RechargeOrder: toSchema(ownlineRechargeOrderSchema),
    RechargeMockPayInput: toSchema(ownlineRechargeMockPayInputSchema),
    RechargeRecordsPage: toSchema(z.object({ data: z.array(ownlineRechargeRecordSchema), pagination: paginationSchema })),
    ForwardTargets: toSchema(ownlineForwardTargetsSchema),
    ForwardTargetInput: toSchema(ownlineForwardTargetInputSchema),
    ForwardTargetUpdateInput: toSchema(ownlineForwardTargetUpdateInputSchema),
    ForwardVerifyInput: toSchema(ownlineForwardVerifyInputSchema),
    ForwardTarget: toSchema(ownlineForwardTargetSchema),
    ForwardCreateResult: toSchema(ownlineForwardCreateSchema),
    ForwardTestResult: toSchema(ownlineForwardTestSchema),
    ForwardJobs: toSchema(ownlineForwardJobsSchema),
    BuyerKeyState: toSchema(ownlineBuyerKeyStateSchema),
    BuyerKeyCreated: toSchema(ownlineBuyerKeyCreatedSchema),
    BuyerKeyRevoked: toSchema(ownlineBuyerKeyRevokedSchema),
    ReferralOverview: toSchema(referralOverviewSchema),
    ReferralFriendsPage: toSchema(referralFriendsPageSchema),
    AcceptedResult: { type: 'object', required: ['accepted'], properties: { accepted: { type: 'boolean' } } },
    EmailCodeSentResult: {
      type: 'object',
      required: ['sent', 'expiresAt', 'resendAfterSeconds'],
      properties: {
        sent: { type: 'boolean' },
        expiresAt: { type: 'string', format: 'date-time' },
        resendAfterSeconds: { type: 'integer', minimum: 0 },
      },
    },
    PasswordResetResult: { type: 'object', required: ['changed'], properties: { changed: { type: 'boolean' } } },
    LoggedOutResult: { type: 'object', required: ['loggedOut'], properties: { loggedOut: { type: 'boolean' } } },
    DisabledResult: { type: 'object', required: ['disabled'], properties: { disabled: { type: 'boolean' } } },
    EmailCodeRequirement: { type: 'object', required: ['required'], properties: { required: { type: 'boolean' } } },
  };

  return {
    openapi: '3.1.0',
    info: {
      title: 'Westripa Storefront API',
      version: '1.0.0',
      description: 'Plug-and-play C-side storefront and buyer portal API for GetOwnLine, NoonPing, and future standalone storefronts.',
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        cookieAuth: {
          type: 'apiKey',
          in: 'cookie',
          name: cookieName,
          description: 'HttpOnly SameSite=Lax session cookie (`ownline_session` on SITE_ID=ownline; `duplex_session` on SITE_ID=duplex). Browser storefronts should serve behind a same-origin reverse proxy forwarding `/api/*` with the registered domain Host header.',
        },
      },
      schemas,
    },
    paths: {
      '/site': {
        get: op({
          tag: 'Site',
          operationId: 'getSite',
          summary: 'Resolve active storefront host brand and TenantCapabilities',
          responseSchema: ref('StorefrontSiteResponse'),
        }),
      },
      '/openapi.json': {
        get: op({
          tag: 'Site',
          operationId: 'getOpenApiSpec',
          summary: 'Fetch the live OpenAPI 3.1.0 document for Storefront API v1',
          responseSchema: { type: 'object' },
        }),
      },
      '/auth/me': {
        get: op({ tag: 'Auth', operationId: 'getMe', summary: 'Get authenticated buyer session', auth: true, responseSchema: dataEnvelope('User') }),
      },
      '/auth/login': {
        post: op({ tag: 'Auth', operationId: 'login', summary: 'Sign in with email/username and password', requestBody: 'LoginInput', responseSchema: dataEnvelope('User') }),
      },
      '/auth/register': {
        post: op({ tag: 'Auth', operationId: 'register', summary: 'Create a buyer account', successStatus: '201', requestBody: 'RegisterInput', responseSchema: dataEnvelope('User') }),
      },
      '/auth/register/email-code': {
        get: op({ tag: 'Auth', operationId: 'getRegisterEmailCodeRequirement', summary: 'Check whether registration requires an email verification code', responseSchema: dataEnvelope('EmailCodeRequirement') }),
        post: op({ tag: 'Auth', operationId: 'sendRegisterEmailCode', summary: 'Send registration verification code', requestBody: 'RegisterEmailCodeInput', responseSchema: dataEnvelope('EmailCodeSentResult') }),
      },
      '/auth/email-signin/code': {
        post: op({ tag: 'Auth', operationId: 'sendEmailSignInCode', summary: 'Send one-time email sign-in code (OwnLine only)', requestBody: 'EmailSignInCodeInput', responseSchema: dataEnvelope('EmailCodeSentResult') }),
      },
      '/auth/email-signin': {
        post: op({ tag: 'Auth', operationId: 'emailSignIn', summary: 'Sign in or register via one-time email code (OwnLine only)', requestBody: 'EmailSignInInput', responseSchema: dataEnvelope('User') }),
      },
      '/auth/forgot-password': {
        post: op({ tag: 'Auth', operationId: 'forgotPassword', summary: 'Request password recovery email', requestBody: 'ForgotPasswordInput', responseSchema: dataEnvelope('AcceptedResult') }),
      },
      '/auth/reset-password': {
        post: op({ tag: 'Auth', operationId: 'resetPassword', summary: 'Complete password recovery with token', requestBody: 'ResetPasswordInput', responseSchema: dataEnvelope('PasswordResetResult') }),
      },
      '/auth/logout': {
        post: op({ tag: 'Auth', operationId: 'logout', summary: 'Revoke current session cookie', auth: true, responseSchema: dataEnvelope('LoggedOutResult') }),
      },
      '/auth/profile': {
        patch: op({ tag: 'Auth', operationId: 'updateProfile', summary: 'Update display name, phone, or password', auth: true, requestBody: 'ProfileUpdateInput', responseSchema: dataEnvelope('User') }),
      },
      '/catalog/summary': {
        get: op({ tag: 'Catalog', operationId: 'getCatalogSummary', summary: 'Get storefront catalog inventory summary and pricing tiers', responseSchema: dataEnvelope('CatalogSummary') }),
      },
      '/catalog/areas': {
        get: op({
          tag: 'Catalog',
          operationId: 'listCatalogAreas',
          summary: 'List US area codes with available numbers',
          parameters: [queryStr('country', 'Country code (us)')],
          responseSchema: dataEnvelope('CatalogAreas'),
        }),
      },
      '/catalog/tiers': {
        get: op({
          tag: 'Catalog',
          operationId: 'listCatalogTiers',
          summary: 'List PC-aligned first-period duration tiers with stock counts',
          parameters: [queryStr('area', 'Optional 3-digit US area code')],
          responseSchema: dataEnvelope('CatalogTierStock'),
        }),
      },
      '/catalog/pick': {
        post: op({ tag: 'Catalog', operationId: 'pickCatalogNumber', summary: 'Pick a sellable number in a duration tier (and optional area)', requestBody: 'CatalogPickInput', responseSchema: dataEnvelope('CatalogPickResult') }),
      },
      '/catalog/numbers': {
        get: op({
          tag: 'Catalog',
          operationId: 'listCatalogNumbers',
          summary: 'List masked available numbers for self-pick',
          parameters: [
            queryStr('country', 'Country code (us)'),
            queryStr('area', '3-digit area code'),
            queryStr('digits', 'Optional 1–7 lucky digits filter'),
            queryStr('cursor', 'Pagination cursor'),
            queryInt('limit', 'Page size (1-100)', 1, 100),
          ],
          responseSchema: dataEnvelope('NumbersPage'),
        }),
      },
      '/catalog/numbers/{id}': {
        get: op({ tag: 'Catalog', operationId: 'getNumberOffer', summary: 'Get sellable plans and quota for a specific number', parameters: [pathId()], responseSchema: dataEnvelope('NumberOffer') }),
      },
      '/holds': {
        post: op({ tag: 'Holds', operationId: 'createHold', summary: 'Temporarily lock a number before checkout', auth: true, successStatus: '201', requestBody: 'HoldInput', responseSchema: dataEnvelope('Hold') }),
      },
      '/holds/current': {
        get: op({ tag: 'Holds', operationId: 'getCurrentHold', summary: 'Get the signed-in buyer current active hold', auth: true, responseSchema: nullableDataEnvelope('Hold') }),
      },
      '/holds/{id}': {
        delete: op({ tag: 'Holds', operationId: 'releaseHold', summary: 'Release a held number', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('HoldRelease') }),
      },
      '/orders': {
        get: op({
          tag: 'Orders',
          operationId: 'listOrders',
          summary: 'List buyer orders',
          auth: true,
          parameters: [queryStr('cursor', 'Pagination cursor'), queryInt('limit', 'Page size', 1, 100)],
          responseSchema: dataEnvelope('OrdersPage'),
        }),
        post: op({ tag: 'Orders', operationId: 'rentNumber', summary: 'Rent a held number using wallet balance', auth: true, idempotency: true, successStatus: '201', requestBody: 'RentInput', responseSchema: dataEnvelope('Order') }),
      },
      '/orders/{id}': {
        get: op({ tag: 'Orders', operationId: 'getOrder', summary: 'Get order detail', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('Order') }),
      },
      '/leases': {
        get: op({ tag: 'Leases', operationId: 'listLeases', summary: 'List buyer rented numbers', auth: true, responseSchema: dataEnvelope('LeasesList') }),
      },
      '/leases/{id}': {
        get: op({ tag: 'Leases', operationId: 'getLease', summary: 'Get lease detail, paid periods, and packs', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('LeaseDetail') }),
      },
      '/leases/{id}/renewal-options': {
        get: op({ tag: 'Leases', operationId: 'getRenewalOptions', summary: 'List renewal durations and capability tiers for a lease', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('RenewalOptions') }),
      },
      '/leases/{id}/renewals': {
        post: op({ tag: 'Leases', operationId: 'renewLease', summary: 'Renew a lease using wallet balance (preserves current capability tier when omitted)', auth: true, idempotency: true, successStatus: '201', parameters: [pathId()], requestBody: 'RenewInput', responseSchema: dataEnvelope('Order') }),
      },
      '/leases/{id}/hold-options': {
        get: op({ tag: 'Leases', operationId: 'getHoldOptions', summary: 'List paid retention options for a lease', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('HoldOptions') }),
      },
      '/leases/{id}/hold-extensions': {
        post: op({ tag: 'Leases', operationId: 'extendLeaseHold', summary: 'Extend number retention window', auth: true, idempotency: true, successStatus: '201', parameters: [pathId()], requestBody: 'HoldExtendInput', responseSchema: dataEnvelope('Order') }),
      },
      '/leases/{id}/quota/refresh': {
        post: op({ tag: 'Leases', operationId: 'refreshLeaseQuota', summary: 'Refresh upstream cached SMS quota for a lease', auth: true, parameters: [pathId()], responseSchema: { type: 'object' } }),
      },
      '/inbox': {
        get: op({ tag: 'Messages', operationId: 'getInbox', summary: 'List recent visible messages across all buyer leases', auth: true, responseSchema: dataEnvelope('InboxMessages') }),
      },
      '/leases/{id}/messages': {
        get: op({
          tag: 'Messages',
          operationId: 'listLeaseMessages',
          summary: 'List visible received messages for a lease',
          auth: true,
          parameters: [pathId(), queryStr('cursor', 'Pagination cursor'), queryInt('limit', 'Page size', 1, 100)],
          responseSchema: dataEnvelope('MessagesPage'),
        }),
      },
      '/leases/{id}/messages/read': {
        post: op({ tag: 'Messages', operationId: 'markLeaseMessagesRead', summary: 'Mark lease messages as read', auth: true, parameters: [pathId()], requestBody: 'MarkReadInput', responseSchema: dataEnvelope('MarkReadResult') }),
      },
      '/sms-packs': {
        get: op({ tag: 'SmsPacks', operationId: 'listSmsPacks', summary: 'List sandbox SMS quota packs (mock mode only)', auth: true, responseSchema: dataEnvelope('SmsPacks') }),
      },
      '/leases/{id}/sms-packs': {
        post: op({ tag: 'SmsPacks', operationId: 'purchaseSmsPack', summary: 'Purchase a sandbox SMS quota pack', auth: true, idempotency: true, successStatus: '201', parameters: [pathId()], requestBody: 'SmsPackInput', responseSchema: dataEnvelope('Order') }),
      },
      '/points': {
        get: op({
          tag: 'Wallet',
          operationId: 'listPointsLedger',
          summary: 'Get wallet balance and ledger history',
          auth: true,
          parameters: [
            queryStr('cursor', 'Pagination cursor'),
            queryInt('limit', 'Page size', 1, 100),
            queryStr('kind', 'Optional ledger entry kind filter'),
            queryStr('tz', 'Optional IANA timezone for summary'),
          ],
          responseSchema: dataEnvelope('PointsLedger'),
        }),
      },
      '/recharge': {
        get: op({ tag: 'Wallet', operationId: 'getRechargeOverview', summary: 'Get available recharge methods, rules, and surcharge rates', auth: true, responseSchema: dataEnvelope('RechargeOverview') }),
      },
      '/recharge/orders': {
        post: op({ tag: 'Wallet', operationId: 'createRechargeOrder', summary: 'Create a Stripe / WeChat Pay / USDT wallet top-up order', auth: true, successStatus: '201', requestBody: 'RechargeCreateInput', responseSchema: dataEnvelope('RechargeOrder') }),
      },
      '/recharge/orders/{id}': {
        get: op({ tag: 'Wallet', operationId: 'getRechargeOrder', summary: 'Get recharge order status and checkout details', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('RechargeOrder') }),
      },
      '/recharge/orders/{id}/refresh': {
        post: op({ tag: 'Wallet', operationId: 'refreshRechargeOrder', summary: 'Poll upstream payment status for a pending recharge', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('RechargeOrder') }),
      },
      '/recharge/orders/{id}/cancel': {
        post: op({ tag: 'Wallet', operationId: 'cancelRechargeOrder', summary: 'Cancel an unpaid recharge order', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('RechargeOrder') }),
      },
      '/recharge/records': {
        get: op({
          tag: 'Wallet',
          operationId: 'listRechargeRecords',
          summary: 'List buyer recharge records',
          auth: true,
          parameters: [queryInt('page', 'Page number', 1, 100000), queryInt('pageSize', 'Page size', 1, 100), queryStr('status', 'Optional status filter')],
          responseSchema: ref('RechargeRecordsPage'),
        }),
      },
      '/recharge/orders/{id}/mock-pay': {
        post: op({ tag: 'Wallet', operationId: 'mockPayRechargeOrder', summary: 'Complete or fail a mock recharge order (mock mode only)', auth: true, parameters: [pathId()], requestBody: 'RechargeMockPayInput', responseSchema: dataEnvelope('RechargeOrder') }),
      },
      '/forwarding/targets': {
        get: op({ tag: 'Forwarding', operationId: 'listForwardTargets', summary: 'List verified code forwarding destinations', auth: true, responseSchema: dataEnvelope('ForwardTargets') }),
        post: op({ tag: 'Forwarding', operationId: 'createForwardTarget', summary: 'Create a code forwarding target', auth: true, successStatus: '201', requestBody: 'ForwardTargetInput', responseSchema: dataEnvelope('ForwardCreateResult') }),
      },
      '/forwarding/targets/{id}': {
        patch: op({ tag: 'Forwarding', operationId: 'updateForwardTarget', summary: 'Update forwarding mode or pause/resume target', auth: true, parameters: [pathId()], requestBody: 'ForwardTargetUpdateInput', responseSchema: dataEnvelope('ForwardTarget') }),
        delete: op({ tag: 'Forwarding', operationId: 'deleteForwardTarget', summary: 'Disable a forwarding target', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('DisabledResult') }),
      },
      '/forwarding/targets/{id}/verify': {
        post: op({ tag: 'Forwarding', operationId: 'verifyForwardTarget', summary: 'Verify a forwarding target with its 6-digit code', auth: true, parameters: [pathId()], requestBody: 'ForwardVerifyInput', responseSchema: dataEnvelope('ForwardTarget') }),
      },
      '/forwarding/targets/{id}/test': {
        post: op({ tag: 'Forwarding', operationId: 'testForwardTarget', summary: 'Send a test verification/code delivery to a forwarding target', auth: true, parameters: [pathId()], responseSchema: dataEnvelope('ForwardTestResult') }),
      },
      '/forwarding/jobs': {
        get: op({ tag: 'Forwarding', operationId: 'listForwardJobs', summary: 'List recent forwarding delivery attempts', auth: true, responseSchema: dataEnvelope('ForwardJobs') }),
      },
      '/developer/key': {
        get: op({ tag: 'Developer', operationId: 'getDeveloperKey', summary: 'Get buyer personal API key metadata', auth: true, responseSchema: dataEnvelope('BuyerKeyState') }),
        post: op({ tag: 'Developer', operationId: 'createDeveloperKey', summary: 'Create a buyer personal API key (secret returned once)', auth: true, successStatus: '201', responseSchema: dataEnvelope('BuyerKeyCreated') }),
        delete: op({ tag: 'Developer', operationId: 'revokeDeveloperKey', summary: 'Revoke buyer personal API key', auth: true, responseSchema: dataEnvelope('BuyerKeyRevoked') }),
      },
      '/referral': {
        get: op({ tag: 'Referral', operationId: 'getReferralOverview', summary: 'Get buyer referral program overview (official host only)', auth: true, responseSchema: dataEnvelope('ReferralOverview') }),
      },
      '/referral/friends': {
        get: op({
          tag: 'Referral',
          operationId: 'listReferralFriends',
          summary: 'List invited friends and rewards (official host only)',
          auth: true,
          parameters: [queryStr('cursor', 'Pagination cursor'), queryInt('limit', 'Page size', 1, 100)],
          responseSchema: dataEnvelope('ReferralFriendsPage'),
        }),
      },
    },
  };
}
