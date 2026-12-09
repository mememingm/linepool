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
    const installId = visitorId ? undefined : request.get('X-Install-Id');
    if (request.ownlineScope?.kind !== 'OFFICIAL' || (!visitorId && !installId)) return next.handle();
    return next.handle().pipe(mergeMap(async (result: { data: User }) => {
      const user = result?.data;
      if (user && user.role === 'USER' && user.authKind === 'LOCAL' && !user.agentId) {
        const invite: unknown = signup ? request.cookies?.[INVITE_COOKIE] : undefined;
        const invited = typeof invite === 'string' && /^[a-z0-9]{4,16}$/i.test(invite.trim());
        const recorded = visitorId
          ? this.recordAuth(user.id, visitorId, signup, invited)
          : this.recordAppAuth(user.id, installId!, signup, invited);
        await recorded.catch(error => {
          console.error('OwnLine auth analytics failed', { type: error instanceof Error ? error.name : 'unknown' });
        });
      }
      return result;
    }));
  }

  /** App sign-in: the request context already names the install (076/084), so record() attributes it to the app. */
  private async recordAppAuth(userId: string, installId: string, signup: boolean, invited: boolean) {
    await this.analytics.linkInstall(userId, installId);
    if (signup) {
      await this.analytics.record('signup', userId, { invited, method: 'password' }, { key: userId });
    } else {
      await this.analytics.record('login', userId, { method: 'password' });
    }
  }

  private async recordAuth(userId: string, visitorId: string, signup: boolean, invited: boolean) {
    await this.analytics.linkVisitor(userId, visitorId);
    if (signup) {
      await this.analytics.record('signup', userId, { invited, method: 'password' }, { visitorId, key: userId });
    } else {
      await this.analytics.record('login', userId, { method: 'password' }, { visitorId });
    }
  }
}
