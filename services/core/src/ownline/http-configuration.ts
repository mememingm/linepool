import type { NestExpressApplication } from '@nestjs/platform-express';
import { json, raw, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { OwnlineScopes, normalizeHost } from './scope.js';
import { payssionNotificationBody, stripeWebhookBody } from '../payment/notification-body.js';

/** Use the same host routing and CORS policy for the API runtime and its HTTP integration harness. */
export function configureOwnlineHttp(app: NestExpressApplication) {
  app.use('/api/ownline/recharge/notify', payssionNotificationBody);
  app.use('/api/ownline/recharge/epusdt/notify', payssionNotificationBody);
  // Stripe signs `${t}.${exact body bytes}`; never let a JSON parser touch it first.
  app.use('/api/ownline/recharge/stripe/webhook', stripeWebhookBody);
  // PinClode signs timestamp + "." + the exact body bytes; keep them raw for HMAC verification.
  app.use('/api/ownline/webhooks/pingcode', raw({ type: () => true, limit: '64kb' }));
  app.use('/api/ownline/webhooks/pingcode-app', raw({ type: () => true, limit: '64kb' }));
  // USIMBox -> NoonPing internal bridge routes sign timestamp + ".POST." + path + "." + exact body bytes.
  app.use('/api/internal/hosting/sync-plan', raw({ type: () => true, limit: '32kb' }));
  app.use('/api/internal/hosting/revoke-request', raw({ type: () => true, limit: '32kb' }));
  app.use('/api/internal/hosting/revoke-cancel', raw({ type: () => true, limit: '32kb' }));
  // Outbound MMS image/media base64 upload (capped at 5MB binary ~= 7MB base64); other routes stay on default JSON limit.
  const mmsUploadJson = json({ limit: '8mb' });
  app.use('/api/duplex/leases', (req: Request, res: Response, next: NextFunction) =>
    (req.method === 'POST' && req.path.endsWith('/mms-media') ? mmsUploadJson(req, res, next) : next()));
  const scopes = app.get(OwnlineScopes);
  const hostIndependentPaths: Record<string, true> = {
    '/api/health': true, '/api/ownline/site': true, '/api/ownline/domains/tls-check': true,
    '/api/duplex/telegram/webhook': true, '/api/internal/hosting/sync-plan': true,
    '/api/internal/hosting/revoke-request': true, '/api/internal/hosting/revoke-cancel': true,
  };
  const routeHost: RequestHandler = (request, response, next) => {
    void scopes.resolve(normalizeHost(request.hostname)).then(scope => {
      const requestPath = (request.originalUrl ?? request.url).split('?')[0]!.replace(/\/+$/, '') || '/';
      if (scope.kind === 'REDIRECT') {
        response.setHeader('Cache-Control', 'no-store');
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.status(404).type('text/plain').end('Not found');
          return;
        }
        response.redirect(301, `${scope.location}${request.originalUrl ?? request.url}`);
        return;
      }
      if (scope.kind === 'UNKNOWN' && !Object.hasOwn(hostIndependentPaths, requestPath)) {
        response.setHeader('Cache-Control', 'no-store');
        response.status(404).type('text/plain').end('Not found');
        return;
      }
      next();
    }).catch(next);
  };
  app.use(routeHost);
  app.enableCors((request: Request, callback) => {
    const origin = request.headers.origin;
    const options = (allowedOrigin: string | false) => ({
      origin: allowedOrigin, credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Idempotency-Key', 'X-Visitor-Id', 'X-Install-Id'],
    });
    if (!origin) { callback(null, options(false)); return; }
    const path = (request.originalUrl ?? request.url).split('?')[0]!.replace(/\/+$/, '');
    if (path === '/api/ownline/recharge/notify' || path === '/api/ownline/recharge/epusdt/notify'
      || path === '/api/ownline/recharge/stripe/webhook' || path === '/api/internal/hosting/sync-plan'
      || path === '/api/internal/hosting/revoke-request' || path === '/api/internal/hosting/revoke-cancel') {
      callback(null, options(false)); return;
    }
    void scopes.resolve(normalizeHost(request.hostname)).then(scope => {
      const allowed = (scope.kind === 'OFFICIAL' || scope.kind === 'SHOP') && origin === scopes.originFor(scope.host);
      callback(null, options(allowed ? origin : false));
    }).catch(() => callback(null, options(false)));
  });
}
