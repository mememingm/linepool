import { raw, type Request } from 'express';

export type PayssionNotificationRequest = Request & { rawBody?: Buffer };

/** Mount before JSON/form parsers so duplicate fields remain visible to signature verification. */
export const payssionNotificationBody = raw({
  type: () => true,
  limit: '16kb',
  verify(request, _response, body) {
    (request as PayssionNotificationRequest).rawBody = body;
  },
});

/** Stripe events (a full Checkout Session or Charge) are larger than gateway callbacks. */
export const stripeWebhookBody = raw({
  type: () => true,
  limit: '512kb',
  verify(request, _response, body) {
    (request as PayssionNotificationRequest).rawBody = body;
  },
});
