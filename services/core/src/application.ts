import { Module, type DynamicModule, type Provider } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { Authentication, SessionGuard } from './authentication.js';
import { PasswordRecovery } from './password-recovery.js';
import { RegistrationEmail } from './registration-email.js';
import { TurnstileVerifier } from './turnstile.js';
import { AuthController, PasswordRecoveryController, HealthController } from './controllers.js';
import { Database } from './database.js';
import { Environment } from './environment.js';
import { OriginGuard } from './http.js';
import { AdminGuard } from './administration.js';
import { BusinessThrottlerGuard } from './business-throttler.js';
import { WebhookInbox } from './providers/webhook-inbox.js';
import { PcAuthorization, MockPcProvider, PcHttpProvider, PcConnections, PcWorker, PcAuthController, PcAdminController } from './pc/index.js';
import { ownlineControllers, ownlineProviders } from './ownline/module.js';
import { isLeaseFamily } from './lease-family.js';

/** Site and process role are deployment configuration; no request can select a module or database. */
@Module({})
export class RuntimeModule {
  static forRoot(environment: Environment, database: Database): DynamicModule {
    const leaseFamily = isLeaseFamily(environment.siteId) && environment.isModuleEnabled('NUMBER_LEASE');
    const providers: Provider[] = [
      { provide: Environment, useValue: environment },
      { provide: Database, useValue: database },
      Authentication, SessionGuard, PasswordRecovery, RegistrationEmail, TurnstileVerifier, AdminGuard, WebhookInbox, PcHttpProvider,
    ];
    if (leaseFamily) providers.push(...ownlineProviders(environment));
    if (environment.isWorker) {
      if (leaseFamily) providers.push(MockPcProvider, PcWorker);
      return { module: RuntimeModule, providers };
    }
    providers.push(PcAuthorization, MockPcProvider, PcConnections,
      { provide: APP_GUARD, useClass: OriginGuard },
      { provide: APP_GUARD, useClass: BusinessThrottlerGuard });
    return {
      module: RuntimeModule,
      // Global per-account (or per-IP before login) budget; local sandboxes run several polling tabs at once.
      imports: [ThrottlerModule.forRoot([{ ttl: 60000, limit: environment.values.LOCAL_SANDBOX && environment.values.NODE_ENV !== 'production' ? 600 : 120 }])],
      controllers: [
        AuthController, PasswordRecoveryController, HealthController,
        PcAuthController, PcAdminController,
        ...(leaseFamily ? ownlineControllers(environment) : []),
      ],
      providers,
    };
  }
}
