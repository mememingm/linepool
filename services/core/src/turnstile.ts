import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { Environment } from './environment.js';
import { ApiFailure } from './http.js';

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const VERIFY_TIMEOUT_MS = 8000;

function normalizeHost(raw: string | undefined): string {
  if (!raw) return '';
  const first = raw.split(',')[0]?.trim().toLowerCase() ?? '';
  // Strip IPv6 brackets or :port suffix
  if (first.startsWith('[')) return first.replace(/^\[|\](\:\d+)?$/g, '');
  return first.replace(/:\d+$/, '');
}

function requestHost(request: Request): string {
  // Never trust raw X-Forwarded-Host (spoofable if nginx doesn't overwrite it); prefer Express hostname / Host header.
  const host = typeof request.headers.host === 'string' ? request.headers.host : undefined;
  return normalizeHost(request.hostname || host);
}

/**
 * Cloudflare Turnstile server-side verification for public web auth forms.
 * Disabled when TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY are unset; skips native mobile app requests
 * and custom external agent domains not covered by the configured widget hosts.
 */
@Injectable()
export class TurnstileVerifier {
  constructor(private readonly environment: Environment) {}

  get siteKey(): string { return this.environment.values.TURNSTILE_SITE_KEY; }
  get secretKey(): string { return this.environment.values.TURNSTILE_SECRET_KEY; }
  get isConfigured(): boolean { return Boolean(this.siteKey && this.secretKey); }

  private allowedHosts(): string[] {
    const values = this.environment.values;
    if (values.TURNSTILE_ALLOWED_HOSTS.length > 0) return values.TURNSTILE_ALLOWED_HOSTS;
    const hosts = new Set<string>();
    try { hosts.add(new URL(values.WEB_ORIGIN).hostname.toLowerCase()); } catch { /* ignore */ }
    for (const h of values.OWNLINE_OFFICIAL_HOSTS) hosts.add(normalizeHost(h));
    for (const h of values.OWNLINE_SHOP_BASE_DOMAINS) hosts.add(normalizeHost(h));
    hosts.delete('');
    return [...hosts];
  }

  private isHostCovered(host: string): boolean {
    if (!host) return false;
    return this.allowedHosts().some(allowed => host === allowed || host.endsWith(`.${allowed}`));
  }

  isNativeAppRequest(request: Request): boolean {
    return Boolean(request.headers['x-app-platform'] || request.headers['x-device-id']);
  }

  /** Stricter native-app check requiring all three headers sent by the Flutter client. */
  isFullNativeAppRequest(request: Request): boolean {
    const platform = String(request.headers['x-app-platform'] ?? '').trim().toLowerCase();
    const deviceId = String(request.headers['x-device-id'] ?? '').trim();
    const installId = String(request.headers['x-install-id'] ?? '').trim();
    return (platform === 'android' || platform === 'ios')
      && /^[ar]-[A-Za-z0-9_-]{8,128}$/.test(deviceId)
      && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(installId);
  }

  /** Returns the public Turnstile site key for this request's host, or null when Turnstile is off for this host. */
  siteKeyFor(request: Request): string | null {
    if (!this.isConfigured) return null;
    return this.isHostCovered(requestHost(request)) ? this.siteKey : null;
  }

  async verify(request: Request, token: string | undefined, options?: { allowNativeAppBypass?: boolean; requireFullNativeHeaders?: boolean }): Promise<void> {
    if (!this.isConfigured) return;
    const strict = options?.allowNativeAppBypass === false;
    if (!strict) {
      if (!this.isHostCovered(requestHost(request))) return;
      if (options?.requireFullNativeHeaders ? this.isFullNativeAppRequest(request) : this.isNativeAppRequest(request)) return;
    }
    const trimmed = token?.trim();
    if (!trimmed) {
      throw new ApiFailure(400, 'TURNSTILE_REQUIRED', 'Please complete the human verification');
    }
    const body = new URLSearchParams({ secret: this.secretKey, response: trimmed });
    const ip = request.ip?.trim();
    if (ip) body.set('remoteip', ip);
    let response: Response;
    try {
      response = await fetch(VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      });
    } catch (error) {
      console.error('Turnstile siteverify request failed', { type: error instanceof Error ? error.name : 'unknown' });
      throw new ApiFailure(503, 'TURNSTILE_UNAVAILABLE', 'Verification service is temporarily unavailable, please retry');
    }
    const payload = await response.json().catch(() => null) as { success?: boolean; 'error-codes'?: string[]; hostname?: string } | null;
    const verifiedHost = normalizeHost(payload?.hostname);
    const hostOk = !verifiedHost || this.isHostCovered(verifiedHost);
    if (!response.ok || !payload?.success || !hostOk) {
      console.warn('Turnstile verification rejected', { status: response.status, codes: payload?.['error-codes'] ?? [], hostname: payload?.hostname ?? null, hostOk });
      throw new ApiFailure(400, 'TURNSTILE_FAILED', 'Human verification failed, please try again');
    }
  }
}
