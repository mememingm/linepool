import { createHash, createHmac } from 'node:crypto';
import https from 'node:https';

export type TencentSesConfig = {
  secretId: string;
  secretKey: string;
  token?: string;
  region: string;
  endpoint: string;
  from: string;
  templateId: number;
  resetTemplateId?: number;
  forwardTemplateId?: number;
};

export type SesFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

const SES_SERVICE = 'ses';
const SES_VERSION = '2020-10-02';
const SES_ACTION = 'SendEmail';
const CONTENT_TYPE = 'application/json; charset=utf-8';
const SOCKET_TIMEOUT_MS = 8_000;
const TOTAL_DEADLINE_MS = 10_000;
const MAX_RESPONSE_BYTES = 65_536;

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function normalizeErrorCode(raw: string | undefined): string {
  const cleaned = (raw ?? 'UNKNOWN').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').toUpperCase();
  return (cleaned || 'UNKNOWN').slice(0, 100);
}

function makeSesError(code: string): Error {
  const err = new Error(`Tencent SES failed: ${code}`);
  err.name = 'TencentSesError';
  (err as Error & { code?: string }).code = normalizeErrorCode(code);
  return err;
}

export function formatFromAddress(alias: string | undefined, email: string): string {
  // Tencent SES requires `Alias <address>` with a space before `<` and forbids `:` in the alias.
  const clean = (alias ?? '')
    .replace(/[:<>@"\\;\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  return clean ? `${clean} <${email}>` : email;
}

/** Keeps forwarded SMS summary within Tencent SES's 800-byte TemplateData limit and strips third-party URLs. */
export function sanitizeForwardDetail(raw: string): string {
  const withoutUrls = raw.replace(/https?:\/\/\S+/gi, '[链接请在官网查看]');
  const singleLine = withoutUrls
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .join(' · ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!singleLine) return '收到一条新短信，请登录官网查看';
  return singleLine.length > 160 ? `${singleLine.slice(0, 157)}...` : singleLine;
}

export function signTc3Request(params: {
  secretId: string;
  secretKey: string;
  service: string;
  host: string;
  contentType?: string;
  payload: string;
  timestamp: number;
}) {
  const contentType = params.contentType ?? CONTENT_TYPE;
  const host = params.host.trim().toLowerCase();
  const canonicalHeaders = `content-type:${contentType.toLowerCase()}\nhost:${host}\n`;
  const signedHeaders = 'content-type;host';
  const canonicalRequest = [
    'POST',
    '/',
    '',
    canonicalHeaders,
    signedHeaders,
    sha256Hex(params.payload),
  ].join('\n');

  const date = new Date(params.timestamp * 1000).toISOString().slice(0, 10);
  const credentialScope = `${date}/${params.service}/tc3_request`;
  const stringToSign = [
    'TC3-HMAC-SHA256',
    String(params.timestamp),
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const secretDate = hmacSha256(`TC3${params.secretKey}`, date);
  const secretService = hmacSha256(secretDate, params.service);
  const secretSigning = hmacSha256(secretService, 'tc3_request');
  const signature = createHmac('sha256', secretSigning).update(stringToSign, 'utf8').digest('hex');
  const authorization = `TC3-HMAC-SHA256 Credential=${params.secretId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return { authorization, date, signedHeaders, signature };
}

function readField(values: Record<string, unknown>, rawEnv: NodeJS.ProcessEnv, key: string): string {
  const fromValues = values[key];
  if (typeof fromValues === 'string') return fromValues.trim();
  if (typeof fromValues === 'number' && Number.isFinite(fromValues)) return String(fromValues);
  const fromRaw = rawEnv[key];
  return typeof fromRaw === 'string' ? fromRaw.trim() : '';
}

function parseOptionalTemplateId(raw: string, envName: string): number | undefined {
  if (!raw) return undefined;
  const parsed = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${envName} must be a positive integer`);
  }
  return parsed;
}

/**
 * Reads and validates Tencent Cloud SES configuration.
 * Returns `null` when all required fields are unset, or throws if only partially configured.
 */
export function resolveTencentSesConfig(
  values: Record<string, unknown>,
  rawEnv: NodeJS.ProcessEnv = process.env,
): TencentSesConfig | null {
  const secretId = readField(values, rawEnv, 'TENCENT_SES_SECRET_ID');
  const secretKey = readField(values, rawEnv, 'TENCENT_SES_SECRET_KEY');
  const token = readField(values, rawEnv, 'TENCENT_SES_TOKEN') || undefined;
  const from = readField(values, rawEnv, 'TENCENT_SES_FROM');
  const rawTemplateId = readField(values, rawEnv, 'TENCENT_SES_TEMPLATE_ID');
  const rawResetTemplateId = readField(values, rawEnv, 'TENCENT_SES_RESET_TEMPLATE_ID');
  const rawForwardTemplateId = readField(values, rawEnv, 'TENCENT_SES_FORWARD_TEMPLATE_ID');
  const region = readField(values, rawEnv, 'TENCENT_SES_REGION') || 'ap-hongkong';
  const rawEndpoint = readField(values, rawEnv, 'TENCENT_SES_ENDPOINT');

  const anyConfigured = Boolean(secretId || secretKey || from || rawTemplateId || rawResetTemplateId || rawForwardTemplateId);
  if (!anyConfigured) return null;

  if (!secretId || !secretKey || !from || !rawTemplateId) {
    throw new Error(
      'Tencent SES requires TENCENT_SES_SECRET_ID, TENCENT_SES_SECRET_KEY, TENCENT_SES_FROM and TENCENT_SES_TEMPLATE_ID together',
    );
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) {
    throw new Error('TENCENT_SES_FROM must be a valid email address');
  }
  const templateId = parseOptionalTemplateId(rawTemplateId, 'TENCENT_SES_TEMPLATE_ID')!;
  const resetTemplateId = parseOptionalTemplateId(rawResetTemplateId, 'TENCENT_SES_RESET_TEMPLATE_ID');
  const forwardTemplateId = parseOptionalTemplateId(rawForwardTemplateId, 'TENCENT_SES_FORWARD_TEMPLATE_ID');
  if (!/^[a-z0-9-]{2,40}$/.test(region)) {
    throw new Error('TENCENT_SES_REGION must be a valid Tencent Cloud region identifier');
  }
  const endpoint = (rawEndpoint || `ses.${region}.tencentcloudapi.com`).toLowerCase();
  if (!/^[a-z0-9.-]{3,253}$/.test(endpoint) || endpoint.startsWith('.') || endpoint.endsWith('.')) {
    throw new Error('TENCENT_SES_ENDPOINT must be a valid hostname');
  }

  return { secretId, secretKey, token, region, endpoint, from, templateId, resetTemplateId, forwardTemplateId };
}

export class TencentSesSender {
  constructor(
    private readonly config: TencentSesConfig,
    private readonly fetcher?: SesFetch,
  ) {}

  get resetTemplateId(): number | undefined { return this.config.resetTemplateId; }
  get forwardTemplateId(): number | undefined { return this.config.forwardTemplateId; }

  async sendVerificationCode(input: {
    to: string;
    siteName: string;
    subject: string;
    code: string;
  }): Promise<{ messageId: string; requestId?: string }> {
    return this.sendTemplate({
      to: input.to,
      siteName: input.siteName,
      subject: input.subject,
      templateId: this.config.templateId,
      templateData: { code: input.code },
    });
  }

  async sendTemplate(input: {
    to: string;
    siteName: string;
    subject: string;
    templateId: number;
    templateData: Record<string, string>;
  }): Promise<{ messageId: string; requestId?: string }> {
    const payload = JSON.stringify({
      FromEmailAddress: formatFromAddress(input.siteName, this.config.from),
      Destination: [input.to.trim()],
      Subject: input.subject,
      Template: {
        TemplateID: input.templateId,
        TemplateData: JSON.stringify(input.templateData),
      },
      TriggerType: 1,
    });

    const timestamp = Math.floor(Date.now() / 1000);
    const { authorization } = signTc3Request({
      secretId: this.config.secretId,
      secretKey: this.config.secretKey,
      service: SES_SERVICE,
      host: this.config.endpoint,
      contentType: CONTENT_TYPE,
      payload,
      timestamp,
    });

    let statusCode: number;
    let responseBody: string;
    if (this.fetcher) {
      const headers: Record<string, string> = {
        Authorization: authorization,
        'Content-Type': CONTENT_TYPE,
        'X-TC-Action': SES_ACTION,
        'X-TC-Version': SES_VERSION,
        'X-TC-Timestamp': String(timestamp),
        'X-TC-Region': this.config.region,
      };
      if (this.config.token) headers['X-TC-Token'] = this.config.token;

      try {
        const response = await this.fetcher(`https://${this.config.endpoint}/`, {
          method: 'POST',
          headers,
          body: payload,
          signal: AbortSignal.timeout(TOTAL_DEADLINE_MS),
        });
        statusCode = response.status;
        responseBody = await response.text();
      } catch (error) {
        if ((error as { name?: string })?.name === 'TencentSesError') throw error;
        if ((error as { name?: string })?.name === 'TimeoutError' || (error as { name?: string })?.name === 'AbortError') {
          throw makeSesError('REQUEST_DEADLINE_EXCEEDED');
        }
        throw makeSesError('NETWORK_ERROR');
      }

      if (Buffer.byteLength(responseBody, 'utf8') > MAX_RESPONSE_BYTES) {
        throw makeSesError('RESPONSE_TOO_LARGE');
      }
    } else {
      const bodyBytes = Buffer.from(payload, 'utf8');
      const headers: Record<string, string | number> = {
        Authorization: authorization,
        'Content-Type': CONTENT_TYPE,
        'Content-Length': bodyBytes.byteLength,
        Host: this.config.endpoint,
        'X-TC-Action': SES_ACTION,
        'X-TC-Version': SES_VERSION,
        'X-TC-Timestamp': String(timestamp),
        'X-TC-Region': this.config.region,
      };
      if (this.config.token) headers['X-TC-Token'] = this.config.token;

      ({ statusCode, responseBody } = await new Promise<{ statusCode: number; responseBody: string }>((resolve, reject) => {
        const req = https.request(
          {
            protocol: 'https:',
            hostname: this.config.endpoint,
            port: 443,
            method: 'POST',
            path: '/',
            headers,
          },
          res => {
            const chunks: Buffer[] = [];
            let total = 0;
            res.on('data', (chunk: Buffer) => {
              total += chunk.byteLength;
              if (total > MAX_RESPONSE_BYTES) {
                req.destroy(makeSesError('RESPONSE_TOO_LARGE'));
                return;
              }
              chunks.push(chunk);
            });
            res.on('end', () => {
              resolve({
                statusCode: res.statusCode ?? 0,
                responseBody: Buffer.concat(chunks).toString('utf8'),
              });
            });
            res.on('error', () => reject(makeSesError('NETWORK_ERROR')));
          },
        );

        req.setTimeout(SOCKET_TIMEOUT_MS, () => req.destroy(makeSesError('SOCKET_TIMEOUT')));
        const deadline = setTimeout(() => {
          const timeoutErr = makeSesError('REQUEST_DEADLINE_EXCEEDED');
          req.destroy(timeoutErr);
          reject(timeoutErr);
        }, TOTAL_DEADLINE_MS);
        deadline.unref();

        req.on('close', () => clearTimeout(deadline));
        req.on('error', err => {
          reject((err as { name?: string })?.name === 'TencentSesError' ? err : makeSesError('NETWORK_ERROR'));
        });
        req.end(bodyBytes);
      }));
    }

    type SesApiResponse = {
      Response?: {
        MessageId?: string;
        RequestId?: string;
        Error?: { Code?: string; Message?: string };
      };
    };
    let parsed: SesApiResponse | null = null;
    try {
      parsed = JSON.parse(responseBody) as SesApiResponse;
    } catch {
      throw makeSesError(`INVALID_JSON_HTTP_${statusCode}`);
    }

    const apiError = parsed?.Response?.Error;
    if (apiError) {
      throw makeSesError(apiError.Code ?? 'API_ERROR');
    }
    if (statusCode < 200 || statusCode >= 300) {
      throw makeSesError(`HTTP_${statusCode}`);
    }
    const messageId = parsed?.Response?.MessageId;
    if (!messageId) {
      throw makeSesError('MISSING_MESSAGE_ID');
    }
    return { messageId, requestId: parsed?.Response?.RequestId };
  }
}
