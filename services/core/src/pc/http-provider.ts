import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { PcCapability } from '@linepool/contracts';
import { Environment } from '../environment.js';
import { isLeaseFamily } from '../lease-family.js';
import { mapPingCodeInbound, normalizePhone, pingCodeMmsOutboundSchema, pingCodeNumberSchema, pingCodePageSchema, pingCodeSmsQuota, pingCodeSmsSchema } from '../providers/pingcode-adapter.js';
import type { AuthState, MockSnapshotProgress, MockTokens, PcResource } from './model.js';
import type { PcMmsMediaType, PcMmsResult, PcSmsResult } from './protocol.js';
import { siteCapabilities } from './site.js';

const time = z.iso.datetime({ offset: true });
const tokensSchema = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1), expiresAt: time, refreshExpiresAt: time });
const identitySchema = tokensSchema.extend({ subject: z.string().min(1).max(200), username: z.string().min(1).max(500), applicationCode: z.string() });
const numbersPageSchema = z.object({ data: z.array(pingCodeNumberSchema), page: pingCodePageSchema });
export class PcHttpFailure extends Error {
  /** [retryAfterSeconds]: PinClode's Retry-After on a 429, when it sent one. */
  constructor(readonly outcome: 'REJECTED' | 'UNKNOWN', readonly reason: string, readonly status?: number, readonly retryAfterSeconds?: number) { super(reason); }
}
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
export class PcHttpSnapshotFailure extends PcHttpFailure {
  constructor(readonly snapshot: MockSnapshotProgress, failure: PcHttpFailure) { super(failure.outcome, failure.reason, failure.status); }
}

/** PinClode application credentials are server-only and never sent through a redirect. */
@Injectable()
export class PcHttpProvider {
  private activeRequests = 0;
  private readonly waiters: Array<() => void> = [];
  private globalCooldownUntil = 0;
  constructor(private readonly environment: Environment) {}
  private async acquireSlot(): Promise<void> {
    const max = this.environment.values.PC_HTTP_MAX_CONCURRENT;
    while (true) {
      const waitMs = this.globalCooldownUntil - Date.now();
      if (waitMs > 0) {
        await sleep(Math.min(waitMs, 30_000));
        continue;
      }
      if (this.activeRequests < max) {
        this.activeRequests += 1;
        return;
      }
      await new Promise<void>(resolve => this.waiters.push(resolve));
    }
  }
  private releaseSlot(): void {
    this.activeRequests = Math.max(0, this.activeRequests - 1);
    const next = this.waiters.shift();
    if (next) next();
  }
  private noteRateLimit(retryAfterSeconds?: number): void {
    const pauseSec = Math.min(Math.max(retryAfterSeconds ?? 3, 2), 30);
    const until = Date.now() + pauseSec * 1000;
    if (until > this.globalCooldownUntil) this.globalCooldownUntil = until;
  }
  get capabilities(): PcCapability[] {
    return siteCapabilities(this.environment.siteId, this.environment.values.PC_NUMBER_CAPABILITIES);
  }
  private endpoint(path: string, query?: Record<string, string>, baseUrl = this.environment.values.PC_BASE_URL) {
    if (this.environment.values.PC_MODE !== 'real' || !baseUrl) throw new PcHttpFailure('REJECTED', 'PC_REAL_UNAVAILABLE');
    const url = new URL(`${baseUrl.replace(/\/+$/, '')}${path}`);
    for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
    return url;
  }
  authorizeUrl(state: string, verifier: string) {
    return this.endpoint('/app-login', { client_id: this.environment.values.PC_APPLICATION_ID,
      redirect_uri: this.environment.values.PC_AUTH_CALLBACK_URL, state,
      code_challenge: createHash('sha256').update(verifier, 'ascii').digest('base64url'), code_challenge_method: 'S256' }).toString();
  }
  private parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const result = schema.safeParse(value);
    if (!result.success) throw new PcHttpFailure('UNKNOWN', 'PC_RESPONSE_INVALID');
    return result.data;
  }
  private async request(path: string, options: {
    token?: string; body?: unknown; query?: Record<string, string>; idempotencyKey?: string; accepted?: number[]; baseUrl?: string;
  } = {}) {
    const url = this.endpoint(path, options.query, options.baseUrl);
    await this.acquireSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (options.token) headers.Authorization = `Bearer ${options.token}`;
      if (options.body !== undefined) headers['Content-Type'] = 'application/json';
      if (options.idempotencyKey) headers['Idempotency-Key'] = options.idempotencyKey;
      const response = await fetch(url, { method: options.body === undefined ? 'GET' : 'POST', headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }), redirect: 'error', signal: controller.signal });
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = []; let size = 0;
      if (reader) {
        try {
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            size += part.value.byteLength;
            if (size > 2 * 1024 * 1024) { await reader.cancel(); throw new PcHttpFailure('UNKNOWN', 'PC_RESPONSE_TOO_LARGE', response.status); }
            chunks.push(part.value);
          }
        } finally { reader.releaseLock(); }
      }
      if (response.status === 429) {
        // Rate limited: check before JSON.parse so non-JSON proxy/WAF 429 bodies still trigger global cooldown.
        const retry = Number(response.headers.get('retry-after'));
        const retryAfter = Number.isFinite(retry) && retry > 0 ? Math.min(retry, 300) : undefined;
        this.noteRateLimit(retryAfter);
        throw new PcHttpFailure('UNKNOWN', 'PC_RATE_LIMITED', 429, retryAfter);
      }
      const rawText = Buffer.concat(chunks).toString('utf8');
      if (response.status === 204 || (!rawText.trim() && (options.accepted ?? [200]).includes(response.status))) {
        return null;
      }
      let body: unknown;
      try { body = JSON.parse(rawText); }
      catch { throw new PcHttpFailure('UNKNOWN', 'PC_RESPONSE_INVALID', response.status); }
      if (!(options.accepted ?? [200]).includes(response.status)) {
        const error = z.object({ error: z.object({ code: z.string().regex(/^[A-Z][A-Z0-9_]{0,119}$/) }) }).safeParse(body);
        throw new PcHttpFailure(response.status >= 400 && response.status < 500 && response.status !== 408 ? 'REJECTED' : 'UNKNOWN',
          error.success ? error.data.error.code : 'PC_REQUEST_FAILED', response.status);
      }
      return body;
    } catch (failure) {
      if (failure instanceof PcHttpFailure) throw failure;
      throw new PcHttpFailure('UNKNOWN', 'PC_TRANSPORT_UNKNOWN');
    } finally {
      clearTimeout(timer);
      this.releaseSlot();
    }
  }
  private credentials() { return { clientId: this.environment.values.PC_APPLICATION_ID, clientSecret: this.environment.values.PC_CLIENT_SECRET }; }
  private tokens(value: z.infer<typeof tokensSchema>): MockTokens {
    const accessExpiresAt = new Date(value.expiresAt), refreshExpiresAt = new Date(value.refreshExpiresAt);
    if (accessExpiresAt.getTime() <= Date.now() || refreshExpiresAt.getTime() <= Date.now()) throw new PcHttpFailure('REJECTED', 'PC_TOKEN_EXPIRED');
    return { accessToken: value.accessToken, refreshToken: value.refreshToken, accessExpiresAt, refreshExpiresAt };
  }
  async exchange(state: AuthState, code: string) {
    if (!state.code_verifier) throw new PcHttpFailure('REJECTED', 'PC_PKCE_MISSING');
    const identity = this.parse(identitySchema, await this.request('/api/public/v1/application-sso/exchange', {
      body: { ...this.credentials(), code, redirectUri: state.callback_url, codeVerifier: state.code_verifier } }));
    if (identity.applicationCode !== state.application_id || state.issuer !== this.environment.values.PC_ISSUER) throw new PcHttpFailure('REJECTED', 'PC_IDENTITY_MISMATCH');
    const status = this.parse(z.object({ active: z.boolean() }), await this.request('/api/public/v1/application-sso/status', {
      body: { ...this.credentials(), subject: identity.subject } }));
    if (!status.active) throw new PcHttpFailure('REJECTED', 'PC_APPLICATION_NOT_ENABLED');
    return { fixture: { subject: identity.subject, external_account_id: identity.subject, display_name: identity.username,
      owner_kind: state.purpose === 'SELF_SERVICE' ? 'SELF_SERVICE' as const : 'AGENT' as const, capabilities: this.capabilities }, tokens: this.tokens(identity) };
  }
  /**
   * 一键买号托管 (`/api/app/v1/number-purchases/...`) with a connection's application token. The body is returned
   * as-is for the caller to validate; a non-accepted status throws PcHttpFailure with PinClode's error code.
   */
  async numberPurchase(accessToken: string, path: string, options: { body?: unknown; query?: Record<string, string>; idempotencyKey?: string; accepted?: number[] } = {}) {
    if (!/^\/(?:plans|quotes|orders(?:\/[A-Za-z0-9_-]{1,64})?)$/.test(path)) throw new PcHttpFailure('REJECTED', 'PC_PURCHASE_PATH_INVALID');
    return this.request(`/api/app/v1/number-purchases${path}`, { token: accessToken, ...options });
  }
  async refresh(refreshToken: string) {
    return this.tokens(this.parse(tokensSchema, await this.request('/api/public/v1/application-sso/refresh', {
      body: { ...this.credentials(), refreshToken } })));
  }
  async snapshot(accessToken: string, _externalAccountId: string, extendClaim: () => Promise<void>) {
    const progress: MockSnapshotProgress = { complete: false, pageSize: 100, successfulPages: 0, fetchedCount: 0, failedPage: null, pages: [] };
    const resources: PcResource[] = []; const cursors = new Set<string>(); let cursor: string | null = null;
    try {
      do {
        await extendClaim();
        // A snapshot must see every page, and a large account needs many in a row: on a rate limit wait as PinClode
        // asks and retry the same page, instead of throwing away the pages already read.
        let raw: unknown;
        for (let attempt = 0; ; attempt++) {
          try {
            raw = await this.request('/api/app/v1/numbers', { token: accessToken, query: { limit: '100', ...(cursor ? { cursor } : {}) } });
            break;
          } catch (failure) {
            if (!(failure instanceof PcHttpFailure) || failure.status !== 429 || attempt >= 5) throw failure;
            await sleep(Math.min(Math.max(failure.retryAfterSeconds ?? 5, 2), 30) * 1000);
            await extendClaim();
          }
        }
        const page: z.output<typeof numbersPageSchema> = this.parse(numbersPageSchema, raw);
        for (const number of page.data) {
          // Lease-family sites sell only ACTIVE numbers (READY = not yet activated, cannot receive SMS); other sites keep READY.
          const available = number.status === 'ACTIVE' || (number.status === 'READY' && !isLeaseFamily(this.environment.siteId));
          if (!number.phoneNumber && available) throw new PcHttpFailure('UNKNOWN', 'PC_RESOURCE_PHONE_MISSING');
          resources.push({ external_number_id: String(number.id), phone_number: number.phoneNumber ? normalizePhone(number.phoneNumber) : null,
            region_id: this.environment.values.PC_NUMBER_REGION!, external_project_id: null, platform_id: null,
            capabilities: this.capabilities, source_available: available,
            resource_expires_at: number.expiresAt ? new Date(number.expiresAt) : null, sms_quota: pingCodeSmsQuota(number.usage),
            mms_supported: typeof number.mmsSupported === 'boolean' ? number.mmsSupported : null,
            voice_supported: typeof number.voiceSupported === 'boolean' ? number.voiceSupported : (typeof number.voiceEnabled === 'boolean' ? number.voiceEnabled : null) });
        }
        const next: string | null = page.page.hasMore ? page.page.nextCursor! : null;
        progress.pages.push({ cursor, nextCursor: next, fetchedCount: page.data.length, status: 'SUCCEEDED' });
        progress.successfulPages++; progress.fetchedCount += page.data.length;
        if (next && cursors.has(next)) throw new PcHttpFailure('UNKNOWN', 'PC_CURSOR_REPEATED');
        if (next) cursors.add(next);
        cursor = next;
      } while (cursor !== null);
      progress.complete = true;
      return { resources, progress };
    } catch (failure) {
      progress.failedPage = progress.successfulPages + 1;
      progress.pages.push({ cursor, nextCursor: null, fetchedCount: 0, status: 'FAILED' });
      throw new PcHttpSnapshotFailure(progress, failure instanceof PcHttpFailure ? failure : new PcHttpFailure('UNKNOWN', 'PC_SNAPSHOT_FAILED'));
    }
  }
  /** One number's SMS quota from PinClode's cached `usage` (null when PinClode has no reading yet). */
  async numberSmsQuota(accessToken: string, externalNumberId: string) {
    if (!/^[0-9]{1,20}$/.test(externalNumberId)) throw new PcHttpFailure('REJECTED', 'PC_NUMBER_ID_INVALID');
    const number = this.parse(pingCodeNumberSchema, await this.request(`/api/app/v1/numbers/${externalNumberId}`, { token: accessToken }));
    if (String(number.id) !== externalNumberId) throw new PcHttpFailure('UNKNOWN', 'PC_NUMBER_IDENTITY_INVALID');
    return pingCodeSmsQuota(number.usage);
  }
  private smsBaseUrl() {
    return isLeaseFamily(this.environment.siteId) ? this.environment.values.OWNLINE_PC_SMS_BASE_URL : undefined;
  }
  async messages(accessToken: string, input: { cursor?: string; createdAfter?: string }) {
    const result = this.parse(z.object({ data: z.array(pingCodeSmsSchema), page: pingCodePageSchema }),
      await this.request('/api/app/v1/sms', {
        token: accessToken, query: { limit: '100', direction: 'INBOUND', ...input },
        baseUrl: this.smsBaseUrl(),
      }));
    return { messages: result.data.filter(sms => sms.direction === 'INBOUND').map(sms => mapPingCodeInbound(sms)), page: result.page };
  }
  private sms(value: unknown): PcSmsResult {
    const sms = this.parse(pingCodeSmsSchema, value);
    if (sms.direction !== 'OUTBOUND' || sms.status === 'RECEIVED' || !/^OUT-[0-9]+$/.test(sms.id) || !sms.phoneNumber) throw new PcHttpFailure('UNKNOWN', 'PC_OUTBOUND_IDENTITY_INVALID');
    return { providerMessageId: sms.id, status: sms.status, occurredAt: new Date(sms.occurredAt), errorCode: sms.errorCode ?? null,
      externalNumberId: String(sms.numberId), senderNumber: normalizePhone(sms.phoneNumber), recipient: normalizePhone(sms.counterparty), content: sms.content };
  }
  async send(accessToken: string, request: { phoneNumber: string; to: string; content: string }, idempotencyKey: string): Promise<PcSmsResult> {
    if (!idempotencyKey || idempotencyKey.length > 120 || /[\r\n]/.test(idempotencyKey)) throw new PcHttpFailure('REJECTED', 'PC_IDEMPOTENCY_KEY_INVALID');
    const result = this.sms(await this.request('/api/app/v1/sms/send', {
      token: accessToken, body: request, idempotencyKey, accepted: [200, 202], baseUrl: this.smsBaseUrl(),
    }));
    if (result.senderNumber !== normalizePhone(request.phoneNumber)
      || result.recipient !== normalizePhone(request.to) || result.content !== request.content) throw new PcHttpFailure('UNKNOWN', 'PC_OUTBOUND_IDENTITY_INVALID');
    return result;
  }
  async lookup(accessToken: string, providerMessageId: string): Promise<PcSmsResult> {
    if (!/^OUT-[0-9]+$/.test(providerMessageId)) throw new PcHttpFailure('REJECTED', 'PC_OUTBOUND_ID_INVALID');
    const result = this.sms(await this.request(`/api/app/v1/sms/outbound/${encodeURIComponent(providerMessageId)}`, {
      token: accessToken, baseUrl: this.smsBaseUrl(),
    }));
    if (result.providerMessageId !== providerMessageId) throw new PcHttpFailure('UNKNOWN', 'PC_OUTBOUND_IDENTITY_INVALID');
    return result;
  }
  private mms(value: unknown): PcMmsResult {
    const mms = this.parse(pingCodeMmsOutboundSchema, value);
    if (!/^OUT-[0-9]+$/.test(mms.id) || !mms.phoneNumber) throw new PcHttpFailure('UNKNOWN', 'PC_OUTBOUND_IDENTITY_INVALID');
    return {
      providerMessageId: mms.id,
      status: mms.status,
      occurredAt: new Date(mms.occurredAt),
      errorCode: mms.errorCode ?? null,
      externalNumberId: String(mms.numberId),
      senderNumber: normalizePhone(mms.phoneNumber),
      recipient: normalizePhone(mms.counterparty),
      content: mms.content,
      subject: mms.subject ?? null,
      mediaType: mms.mediaType,
      attachments: mms.attachments,
    };
  }
  /** PinClode Application API: send MMS via public mediaUrls (`POST /api/app/v1/mms/send`). */
  async sendMms(
    accessToken: string,
    request: { phoneNumber: string; to: string; subject?: string; content?: string; mediaType?: PcMmsMediaType; mediaUrls?: string[] },
    idempotencyKey: string,
  ): Promise<PcMmsResult> {
    if (!idempotencyKey || idempotencyKey.length > 120 || /[\r\n]/.test(idempotencyKey)) throw new PcHttpFailure('REJECTED', 'PC_IDEMPOTENCY_KEY_INVALID');
    if (!request.content?.trim() && (!request.mediaUrls || request.mediaUrls.length === 0)) {
      throw new PcHttpFailure('REJECTED', 'PC_MMS_EMPTY');
    }
    const result = this.mms(await this.request('/api/app/v1/mms/send', {
      token: accessToken, body: request, idempotencyKey, accepted: [200, 202], baseUrl: this.smsBaseUrl(),
    }));
    if (result.senderNumber !== normalizePhone(request.phoneNumber) || result.recipient !== normalizePhone(request.to)) {
      throw new PcHttpFailure('UNKNOWN', 'PC_OUTBOUND_IDENTITY_INVALID');
    }
    return result;
  }
  /** PinClode Application API: poll MMS outbound status & attachments (`GET /api/app/v1/mms/outbound/:id`). */
  async lookupMms(accessToken: string, providerMessageId: string): Promise<PcMmsResult> {
    if (!/^OUT-[0-9]+$/.test(providerMessageId)) throw new PcHttpFailure('REJECTED', 'PC_OUTBOUND_ID_INVALID');
    const result = this.mms(await this.request(`/api/app/v1/mms/outbound/${encodeURIComponent(providerMessageId)}`, {
      token: accessToken, baseUrl: this.smsBaseUrl(),
    }));
    if (result.providerMessageId !== providerMessageId) throw new PcHttpFailure('UNKNOWN', 'PC_OUTBOUND_IDENTITY_INVALID');
    return result;
  }
  /** PinClode Application API: download inbound MMS media bytes using webhook `downloadPath`. */
  async downloadMmsMedia(accessToken: string, downloadPath: string): Promise<{ bytes: Buffer; contentType: string }> {
    if (!downloadPath.startsWith('/') || downloadPath.startsWith('//') || downloadPath.includes('\\') || downloadPath.includes('..')) {
      throw new PcHttpFailure('REJECTED', 'PC_MMS_DOWNLOAD_PATH_INVALID');
    }
    const base = new URL(this.smsBaseUrl() ?? this.environment.values.PC_BASE_URL ?? '');
    const basePath = base.pathname.replace(/\/+$/, '');
    const resolvedPath = basePath && downloadPath.startsWith('/api/') ? `${basePath}${downloadPath}` : downloadPath;
    const url = new URL(resolvedPath, base.origin);
    const apiPath = basePath && url.pathname.startsWith(`${basePath}/`) ? url.pathname.slice(basePath.length) : url.pathname;
    if (url.origin !== base.origin || !/^\/api\/[A-Za-z0-9/_\-.%]+$/.test(apiPath)) {
      throw new PcHttpFailure('REJECTED', 'PC_MMS_DOWNLOAD_PATH_INVALID');
    }
    await this.acquireSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${accessToken}` },
        redirect: 'error',
        signal: controller.signal,
      });
      if (!response.ok) {
        if (response.status === 429) {
          const retry = Number(response.headers.get('retry-after'));
          const retryAfter = Number.isFinite(retry) && retry > 0 ? Math.min(retry, 300) : undefined;
          this.noteRateLimit(retryAfter);
          throw new PcHttpFailure('UNKNOWN', 'PC_RATE_LIMITED', 429, retryAfter);
        }
        throw new PcHttpFailure(response.status >= 400 && response.status < 500 ? 'REJECTED' : 'UNKNOWN', 'PC_MMS_DOWNLOAD_FAILED', response.status);
      }
      const buf = Buffer.from(await response.arrayBuffer());
      if (buf.byteLength > 10 * 1024 * 1024) throw new PcHttpFailure('UNKNOWN', 'PC_RESPONSE_TOO_LARGE', response.status);
      return { bytes: buf, contentType: response.headers.get('content-type') ?? 'application/octet-stream' };
    } catch (failure) {
      if (failure instanceof PcHttpFailure) throw failure;
      throw new PcHttpFailure('UNKNOWN', 'PC_TRANSPORT_UNKNOWN');
    } finally {
      clearTimeout(timer);
      this.releaseSlot();
    }
  }

  // ---------------------------------------------------------------- Voice & SIP Application API (/api/app/v1/voice)
  async voiceNumberByPhone(accessToken: string, phoneNumber: string) {
    return this.request('/api/app/v1/voice/numbers/by-phone', {
      token: accessToken,
      query: { phoneNumber: normalizePhone(phoneNumber) },
    });
  }
  async voiceClients(accessToken: string, externalNumberId: string) {
    if (!/^[0-9]{1,20}$/.test(externalNumberId)) throw new PcHttpFailure('REJECTED', 'PC_NUMBER_ID_INVALID');
    return this.request(`/api/app/v1/voice/numbers/${externalNumberId}/clients`, { token: accessToken });
  }
  async voiceBindClient(
    accessToken: string,
    externalNumberId: string,
    body: { clientId: string; label?: string; sipUsername?: string; inbound?: boolean; outbound?: boolean; rotateCredentials?: boolean },
  ) {
    if (!/^[0-9]{1,20}$/.test(externalNumberId)) throw new PcHttpFailure('REJECTED', 'PC_NUMBER_ID_INVALID');
    if (!/^[a-zA-Z0-9._-]{1,64}$/.test(body.clientId)) throw new PcHttpFailure('REJECTED', 'PC_VOICE_CLIENT_ID_INVALID');
    return this.request(`/api/app/v1/voice/numbers/${externalNumberId}/clients`, { token: accessToken, body });
  }
  async voiceClientAction(accessToken: string, externalNumberId: string, clientId: string, action: 'suspend' | 'resume' | 'revoke') {
    if (!/^[0-9]{1,20}$/.test(externalNumberId)) throw new PcHttpFailure('REJECTED', 'PC_NUMBER_ID_INVALID');
    if (!/^[a-zA-Z0-9._-]{1,64}$/.test(clientId)) throw new PcHttpFailure('REJECTED', 'PC_VOICE_CLIENT_ID_INVALID');
    return this.request(`/api/app/v1/voice/numbers/${externalNumberId}/clients/${encodeURIComponent(clientId)}/${action}`, {
      token: accessToken,
      body: {},
    });
  }
  async voiceQueryCalls(
    accessToken: string,
    externalNumberId: string,
    body: { from?: string; to?: string; limit?: number; cursor?: string },
  ) {
    if (!/^[0-9]{1,20}$/.test(externalNumberId)) throw new PcHttpFailure('REJECTED', 'PC_NUMBER_ID_INVALID');
    return this.request(`/api/app/v1/voice/numbers/${externalNumberId}/calls/query`, { token: accessToken, body });
  }
  async voiceCallQuality(accessToken: string, callId: string) {
    if (!/^[a-zA-Z0-9._-]{1,120}$/.test(callId)) throw new PcHttpFailure('REJECTED', 'PC_VOICE_CALL_ID_INVALID');
    return this.request(`/api/app/v1/voice/calls/${encodeURIComponent(callId)}/quality`, { token: accessToken });
  }

  // ---------------------------------------------------------------- Port-Write LPA Hosting API (/api/app/v1/port-writes)
  /** Checks available slot capacity across the authorized account's PC-configured resource pools/grants. */
  async portWriteCapacity(accessToken: string, query?: { grantId?: string; resourcePoolId?: string }) {
    const params: Record<string, string> = {};
    if (query?.grantId) params.grantId = query.grantId;
    if (query?.resourcePoolId) params.resourcePoolId = query.resourcePoolId;
    return this.request('/api/app/v1/port-writes/capacity', {
      token: accessToken,
      ...(Object.keys(params).length ? { query: params } : {}),
    });
  }
  /** Submits an LPA code for asynchronous eUICC write-in and hosting under the authorized PinClode account. */
  async portWriteSubmit(
    accessToken: string,
    body: {
      lpaCode: string;
      iccid?: string;
      externalOrderId: string;
      grantId?: string | number;
      resourcePoolId?: string | number;
      hostingBundleCode?: string;
      hostingCapabilities?: string[];
    },
    idempotencyKey: string,
  ) {
    if (!idempotencyKey || idempotencyKey.length > 120 || /[\r\n]/.test(idempotencyKey)) {
      throw new PcHttpFailure('REJECTED', 'PC_IDEMPOTENCY_KEY_INVALID');
    }
    if (!body.lpaCode || body.lpaCode.length > 4000) {
      throw new PcHttpFailure('REJECTED', 'PC_LPA_CODE_INVALID');
    }
    return this.request('/api/app/v1/port-writes/orders', {
      token: accessToken,
      body,
      idempotencyKey,
      accepted: [200, 201, 202],
    });
  }
  /** Polls an asynchronous port-write hosting order (returns numberId/phoneNumber on DELIVERED, lpaConsumed on FAILED). */
  async portWriteOrder(accessToken: string, orderId: string) {
    if (!/^[A-Za-z0-9._:-]{1,64}$/.test(orderId)) throw new PcHttpFailure('REJECTED', 'PC_WRITE_ORDER_ID_INVALID');
    return this.request(`/api/app/v1/port-writes/orders/${encodeURIComponent(orderId)}`, { token: accessToken });
  }
  /** Stops hosting / releases the eUICC slot so the user can take back or reissue the eSIM on their phone. */
  async portWriteRelease(accessToken: string, orderId: string) {
    if (!/^[A-Za-z0-9._:-]{1,64}$/.test(orderId)) throw new PcHttpFailure('REJECTED', 'PC_WRITE_ORDER_ID_INVALID');
    return this.request(`/api/app/v1/port-writes/orders/${encodeURIComponent(orderId)}/release`, {
      token: accessToken,
      body: {},
      accepted: [200, 202, 204],
    });
  }
}
