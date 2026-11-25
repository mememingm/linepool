import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import type { User } from '@linepool/contracts';
import { mergeMap, type Observable } from 'rxjs';
import { AuthController } from '../controllers.js';
import { OwnlineAnalytics } from './analytics.js';
import { INVITE_COOKIE } from './referral.js';
import type { OwnlineScopedRequest } from './scope.js';

@Injectable()
export class OwnlineAuthAnalyticsInterceptor implements NestInterceptor {
  constructor(private readonly analytics: OwnlineAnalytics) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getClass() !== AuthController) return next.handle();
    const handler = context.getHandler();
    const signup = handler === AuthController.prototype.register;
    if (!signup && handler !== AuthController.prototype.login) return next.handle();

    const request = context.switchToHttp().getRequest<OwnlineScopedRequest>();
    const visitorId = request.get('X-Visitor-Id');
    if (request.ownlineScope?.kind !== 'OFFICIAL' || !visitorId) return next.handle();
    return next.handle().pipe(mergeMap(async (result: { data: User }) => {
      const user = result.data;
      if (user.role !== 'USER' || user.authKind !== 'LOCAL' || user.agentId) return result;
      await this.analytics.linkVisitor(user.id, visitorId);
      if (signup) {
        const invite: unknown = request.cookies?.[INVITE_COOKIE];
        const invited = typeof invite === 'string' && /^[a-z0-9]{4,16}$/i.test(invite.trim());
        await this.analytics.record('signup', user.id, { invited }, { visitorId, key: user.id });
      } else {
        await this.analytics.record('login', user.id, { method: 'password' }, { visitorId });
      }
      return result;
    }));
  }
}
