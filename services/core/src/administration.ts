import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { type SessionRequest } from './authentication.js';
import { ApiFailure } from './http.js';

@Injectable()
export class AdminGuard implements CanActivate {
  canActivate(context: ExecutionContext) {
    if (context.switchToHttp().getRequest<SessionRequest>().user?.role !== 'ADMIN') {
      throw new ApiFailure(403, 'ADMIN_REQUIRED', 'Platform administrator access is required');
    }
    return true;
  }
}
