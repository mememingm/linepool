import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { OwnlineAnalytics } from './analytics.js';
import type { OwnlineScopedRequest } from './scope.js';

/**
 * Makes the official-web attribution of a request available to every service it calls (rental, recharge, campaigns).
 * Registered before the other OwnLine interceptors so their post-success handlers run inside the same context.
 */
@Injectable()
export class OwnlineAnalyticsContextInterceptor implements NestInterceptor {
  constructor(private readonly analytics: OwnlineAnalytics) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const request = context.switchToHttp().getRequest<OwnlineScopedRequest>();
    return new Observable(subscriber => this.analytics.runRequest(request, () => {
      const subscription = next.handle().subscribe(subscriber);
      return () => subscription.unsubscribe();
    }));
  }
}
