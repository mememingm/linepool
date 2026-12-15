import type { NestExpressApplication } from '@nestjs/platform-express';
import { json, raw, type ErrorRequestHandler, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { Environment } from '../environment.js';
import { OwnlineScopes, normalizeHost } from './scope.js';
import { payssionNotificationBody, stripeWebhookBody } from '../payment/notification-body.js';

/** Use the same host routing and CORS policy for the API runtime and its HTTP integration harness. */
export function configureOwnlineHttp(app: NestExpressApplication) {
  const siteId = app.get(Environment).siteId;
  app.use('/api/ownline/recharge/notify', payssionNotificationBody);
  app.use('/api/ownline/recharge/epusdt/notify', payssionNotificationBody);
  // Stripe signs `${t}.${exact body bytes}`; never let a JSON parser touch it first.
  app.use('/api/ownline/recharge/stripe/webhook', stripeWebhookBody);
  // PinClode signs timestamp + "." + the exact body bytes; keep them raw for HMAC verification.
  app.use('/api/ownline/webhooks/pingcode', raw({ type: () => true, limit: '64kb' }));
  app.use('/api/ownline/webhooks/pingcode-app', raw({ type: () => true, limit: '64kb' }));
  if (siteId === 'ownline') {
    // HeroSMS Protocol API: JSON whatever the Content-Type, gzip/deflate bodies inflated (body-parser's default), and a
    // malformed body answered in HeroSMS's own error format instead of the API error envelope.
    // Wrapped in a named handler: Nest skips its own global JSON parser when it finds a layer called `jsonParser`.
    const herosmsJson = json({ type: () => true, limit: '64kb', inflate: true });
    const herosmsJsonBody: RequestHandler = (request, response, next) => herosmsJson(request, response, next);
    app.use('/api/partners/herosms', herosmsJsonBody);
    const herosmsBodyError: ErrorRequestHandler = (_error, _request, response, _next) => {
      response.status(400).type('application/json').end(JSON.stringify({ status: 'ERROR', error: 'INVALID_JSON' }));
    };
    app.use('/api/partners/herosms', herosmsBodyError);
  }
  if (siteId === 'duplex') {
    // Outbound MMS image/media base64 upload (capped at 5MB binary ~= 7MB base64); other routes stay on default JSON limit.
    const mmsUploadJson = json({ limit: '8mb' });
    app.use('/api/duplex/leases', (req: Request, res: Response, next: NextFunction) =>
      (req.method === 'POST' && req.path.endsWith('/mms-media') ? mmsUploadJson(req, res, next) : next()));
  }
  const scopes = app.get(OwnlineScopes);
  const hostIndependentPaths: Record<string, true> = {
    '/api/health': true, '/api/ownline/site': true, '/api/storefront/v1/site': true, '/api/ownline/domains/tls-check': true,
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
      || path === '/api/ownline/recharge/stripe/webhook') { callback(null, options(false)); return; }
    void scopes.resolve(normalizeHost(request.hostname)).then(scope => {
      const allowed = (scope.kind === 'OFFICIAL' || scope.kind === 'SHOP') && origin === scopes.originFor(scope.host);
      callback(null, options(allowed ? origin : false));
    }).catch(() => callback(null, options(false)));
  });
}
