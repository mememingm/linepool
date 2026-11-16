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
