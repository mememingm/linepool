import { OwnlineQuotaRefresh } from './quota-refresh.js';
import { EpusdtProvider } from '../payment/epusdt.js';
import {
  ConfigurableAggregateGateway,
  ManualBankTransferGateway,
  PaymentGatewayRegistry,
  PayssionGatewayAdapter,
} from '../payment/gateway.js';
import { StripeProvider } from '../payment/stripe.js';
import type { Provider, Type } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import type { Environment } from '../environment.js';
import { isLeaseFamily } from '../lease-family.js';
import { OwnlineAdmin } from './admin.js';
import { OwnlineAdminController, OwnlineAdminSessionController } from './admin-controller.js';
import { OwnlineCatalog } from './catalog.js';
import { OwnlineCatalogController, OwnlineHoldsController, OwnlineLeasesController, OwnlineOrdersController, OwnlinePointsController } from './commerce-controller.js';
import { OwnlineHolds } from './holds.js';
import { OwnlineLeases } from './leases.js';
import { OwnlineMaintenance } from './maintenance.js';
import { OwnlineSmsRetention } from './sms-retention.js';
import { OwnlineOrdering } from './ordering.js';
import { OwnlineDelivery, OwnlineDeliverySweep } from './delivery.js';
import { OwnlineMessageController, OwnlineMessaging, OwnlinePackController } from './message-controller.js';
import { OwnlinePackSweep, OwnlineQuotaService, OwnlineQuotaSweep, OwnlineSmsPacks } from './quota.js';
import { MockOwnlinePcProvider } from './pc-mock.js';
import { OwnlinePcProvider } from './pc-provider.js';
import { OwnlineAgentShopController, OwnlineAdminShopController, OwnlinePublicShopController } from './shop-controller.js';
import { OwnlineShops } from './shops.js';
import { OwnlineAccountController, OwnlinePcController } from './site-controller.js';
import { OwnlineStock } from './stock.js';
import { OwnlineAdminStockController, OwnlineStockController } from './stock-controller.js';
import { OwnlineAgentInventory } from './agent-inventory.js';
import { OwnlineAgentInventoryController } from './agent-inventory-controller.js';
import { OwnlineNumberPurchases } from './number-purchases.js';
import { OwnlineNumberPurchaseController } from './number-purchase-controller.js';
import { OwnlineHostGuard, OwnlineScopes } from './scope.js';
import { OwnlineAgentBuyers, OwnlineListings, OwnlineShopDomains, OwnlineShopPlans } from './selfserve.js';
import { OwnlineAgentRevenueController, OwnlineAgentRevenueService } from './agent-revenue.js';
import { OwnlineAdminHostingContributionController, OwnlineHostingContribution } from './hosting-contribution.js';
import { OwnlineAdminShopPaymentController, OwnlineAgentShopPaymentController, OwnlineShopPayments } from './shop-payments.js';
import { OwnlineAdminSelfServeController, OwnlineAgentSelfServeController, OwnlineSiteController } from './selfserve-controller.js';
import { Recharge } from '../recharge.js';
import { Workspace } from '../workspace.js';
import { createPayssionProvider, type PayssionProvider } from '../payment/payssion.js';
import { OwnlineRecharge, OWNLINE_PAYMENT_REGISTRY, OWNLINE_PAYSSION_PROVIDER, OWNLINE_STRIPE_PROVIDER, type OwnlineStripeGateway } from './recharge.js';
import { OwnlineRechargeController, OwnlineRechargeNotifyController, OwnlineAdminRechargeController } from './recharge-controller.js';
import { OwnlineForwarding } from './forwarding.js';
import { OwnlineForwardWorker } from './forward-worker.js';
import { OwnlineConnectionWatch } from './connection-watch.js';
import { OwnlineForwardController, OwnlineForwardMockController } from './forward-controller.js';
import { OwnlineHoldPlans } from './hold-plans.js';
import { OwnlineHoldController, OwnlineAgentHoldPlansController, OwnlineAdminHoldPlansController } from './hold-controller.js';
import { OwnlinePcWebhooks } from './pc-webhooks.js';
import { OwnlineReferralRegisterInterceptor, OwnlineReferralSweep, OwnlineReferrals } from './referral.js';
import { OwnlineReferralController } from './referral-controller.js';
import { OwnlineCampaigns } from './campaigns.js';
import { OwnlineAdminFeedbackController, OwnlineFeedback, OwnlineFeedbackController } from './feedback.js';
import { OwnlineAdminCampaignController, OwnlineCampaignController, OwnlineSignalInterceptor } from './campaign-controller.js';
import { OwnlineBuyerKeys, OwnlineBuyerKeyController, OwnlineBuyerNumbersController } from './developer.js';
import { OwnlinePcWebhookReceiver, OwnlinePcAppWebhookReceiver, OwnlineAdminPcWebhookController, OwnlineAgentPcWebhookController } from './pc-webhook-controller.js';
import { OwnlineAnalytics } from './analytics.js';
import { OwnlineAnalyticsRetention } from './analytics-retention.js';
import { OwnlineAnalyticsContextInterceptor } from './analytics-context.js';
import { OwnlineAuthAnalyticsInterceptor } from './auth-analytics.js';
import { OwnlineAnalyticsController, OwnlineAdminAnalyticsController } from './analytics-controller.js';
import { OwnlineAnalyticsReport } from './analytics-report.js';
import { OwnlineAppAnalyticsReport } from './analytics-app-report.js';
import { OwnlineAnalyticsInsights } from './analytics-insights.js';
import { OwnlineAppDownloadController, OwnlineAppDownloads } from './app-download.js';
import { DuplexMessagesController, DuplexOutboundService, DuplexPublicMmsMediaController, DuplexSendWorker } from '../duplex/outbound.js';
import { DuplexVoiceController, DuplexVoiceService } from '../duplex/voice.js';
import { DuplexAdminController, DuplexAdminService } from '../duplex/admin.js';
import { DuplexTelegramBot } from '../duplex/telegram-bot.js';
import { DuplexTelegramWebhookController } from '../duplex/telegram-bot-controller.js';
import { DuplexAgentConsoleController, DuplexAgentConsoleService } from '../duplex/agent-console.js';
import { DuplexAdminTeamController, DuplexAgentTeamController, DuplexTeamService } from '../duplex/team.js';
import { DuplexBatchJobController, DuplexBatchJobService, DuplexBatchJobWorker } from '../duplex/batch-jobs.js';
import { DuplexCopilotController } from '../duplex/copilot/controller.js';
import { createCopilotProvider, DUPLEX_COPILOT_PROVIDER } from '../duplex/copilot/provider.js';
import { DuplexCopilotService } from '../duplex/copilot/service.js';
import { DuplexAgentAutopilotController, DuplexEmployeeAutopilotController } from '../duplex/autopilot/controller.js';
import { AutopilotLlmRouter } from '../duplex/autopilot/llm-router.js';
import { DuplexAutopilotService } from '../duplex/autopilot/service.js';
import { AutopilotTelegramAlerts } from '../duplex/autopilot/telegram-alerts.js';
import { DuplexAutopilotWorker } from '../duplex/autopilot/worker.js';
import { DuplexInternalHostingController, DuplexUsimboxHostingController, DuplexUsimboxHostingService, DuplexUsimboxHostingWorker } from '../duplex/usimbox-hosting.js';
import {
  DuplexAdminOfficialTeamController,
  DuplexLeaseHandoverController,
  DuplexOfficialTeamController,
  DuplexOfficialTeamService,
  DuplexOfficialTeamWorker,
} from '../duplex/official-team.js';
import {
  DuplexAdminVoucherController,
  DuplexVoucherController,
  DuplexVoucherService,
} from '../duplex/vouchers.js';
import {
  DuplexAdminAiGovernanceController,
  DuplexAiGovernanceController,
  DuplexAiGovernanceService,
} from '../duplex/ai-governance.js';

/**
 * OwnLine business module set for the ownline/duplex lease family; RuntimeModule registers it only for this family.
 * OwnLine stays receive-only. Duplex adds sending (duplex/outbound.ts), registered only when the site is duplex.
 */
function mockSandbox(environment: Environment) {
  return isLeaseFamily(environment.siteId) && environment.values.PC_MODE === 'mock'
    && environment.values.LOCAL_SANDBOX && environment.values.NODE_ENV !== 'production';
}

export function ownlineProviders(environment: Environment): Provider[] {
  const commerce: Provider[] = [OwnlineCatalog, OwnlineHolds, OwnlineOrdering, OwnlineLeases, OwnlineMaintenance,
    OwnlineShops, OwnlineAdmin, OwnlineMessaging, OwnlineDelivery, OwnlineDeliverySweep, OwnlineAgentInventory,
    OwnlineScopes, OwnlineShopPlans, OwnlineListings, OwnlineAgentBuyers, OwnlineShopDomains,
    OwnlineForwarding, OwnlineHoldPlans, OwnlinePcWebhooks, OwnlineReferrals, OwnlineAgentRevenueService, OwnlineHostingContribution, OwnlineShopPayments, OwnlineNumberPurchases, OwnlineCampaigns, OwnlineFeedback,
    OwnlineAnalytics, OwnlineAnalyticsReport, OwnlineAppAnalyticsReport, OwnlineAnalyticsInsights, OwnlineAppDownloads,
    ...(environment.isWorker ? [OwnlineForwardWorker, OwnlineReferralSweep, OwnlineSmsRetention, OwnlineConnectionWatch, OwnlineAnalyticsRetention] : []),
    ...(environment.isApi ? [OwnlineBuyerKeys, Workspace, Recharge, OwnlineRecharge, OwnlineQuotaRefresh, {
      provide: OWNLINE_PAYSSION_PROVIDER,
      useFactory: () => {
        const config = environment.values;
        if (config.PAYMENT_MODE === 'mock') return createPayssionProvider({ mode: 'mock' });
        if (config.PAYMENT_PROVIDER === 'epusdt') return new EpusdtProvider({
          baseUrl: config.EPUSDT_BASE_URL ?? '', pid: config.EPUSDT_PID ?? '', secretKey: config.EPUSDT_SECRET_KEY ?? '',
          notifyUrl: config.EPUSDT_NOTIFY_URL ?? '', redirectUrl: config.EPUSDT_REDIRECT_URL || undefined,
          network: config.EPUSDT_NETWORK, token: config.EPUSDT_TOKEN, currency: config.EPUSDT_CURRENCY,
          paymentHosts: config.EPUSDT_PAYMENT_HOSTS ?? [],
        });
        return createPayssionProvider({
          mode: 'real', apiKey: config.PAYSSION_API_KEY ?? '', secretKey: config.PAYSSION_SECRET_KEY ?? '',
          baseUrl: config.PAYSSION_BASE_URL ?? '', pmId: config.PAYSSION_PM_ID ?? '',
          redirectHosts: config.PAYSSION_REDIRECT_HOSTS ?? [], returnUrl: config.PAYMENT_RETURN_URL ?? '',
        });
      },
    }, {
      provide: OWNLINE_STRIPE_PROVIDER,
      useFactory: (): OwnlineStripeGateway => {
        const config = environment.values;
        if (config.PAYMENT_MODE !== 'real' || !config.STRIPE_SECRET_KEY || !config.STRIPE_WEBHOOK_SECRET) return { provider: null };
        try {
          return {
            provider: new StripeProvider({
              secretKey: config.STRIPE_SECRET_KEY,
              webhookSecret: config.STRIPE_WEBHOOK_SECRET,
              siteOrigin: config.OWNLINE_PUBLIC_BASE_URL ?? config.WEB_ORIGIN,
              allowHttpLoopback: config.NODE_ENV !== 'production',
            }),
          };
        } catch {
          console.error('Lease-family Stripe configuration is invalid; card payments stay off');
          return { provider: null };
        }
      },
    }, {
      provide: OWNLINE_PAYMENT_REGISTRY,
      inject: [OWNLINE_PAYSSION_PROVIDER, OWNLINE_STRIPE_PROVIDER],
      useFactory: (primaryProvider: PayssionProvider, stripeGateway: OwnlineStripeGateway) => {
        const config = environment.values;
        const publicBase = config.OWNLINE_PUBLIC_BASE_URL ?? config.WEB_ORIGIN;
        const supportEmail = environment.siteId === 'duplex' ? 'support@noonping.com' : 'support@getownline.com';
        const registry = new PaymentGatewayRegistry();
        registry
          .register(new PayssionGatewayAdapter(
            config.PAYMENT_PROVIDER === 'epusdt' ? 'CRYPTO_USDT' : 'OVERSEAS_AGGREGATE',
            config.PAYMENT_PROVIDER === 'epusdt' ? 'USDT (TRC-20)' : 'Overseas Aggregate Gateway',
            primaryProvider,
            () => config.PAYMENT_MODE === 'mock' || Boolean(config.EPUSDT_BASE_URL || config.PAYSSION_API_KEY),
          ))
          .register(new ConfigurableAggregateGateway('CN_QR_AGGREGATE', 'Domestic QR Aggregate (Lantu / Hupijiao)', {
            enabled: process.env.OWNLINE_CN_QR_ENABLED === 'true',
            providerName: process.env.OWNLINE_CN_QR_PROVIDER ?? 'lantu',
            endpointUrl: process.env.OWNLINE_CN_QR_BASE_URL,
            merchantId: process.env.OWNLINE_CN_QR_MCH_ID,
            secretKey: process.env.OWNLINE_CN_QR_SECRET,
            currency: 'CNY',
          }))
          .register(new ConfigurableAggregateGateway('OVERSEAS_AGGREGATE', 'Overseas Aggregate (Antom / Payssion)', {
            enabled: process.env.OWNLINE_OVERSEAS_AGG_ENABLED === 'true',
            providerName: process.env.OWNLINE_OVERSEAS_AGG_PROVIDER ?? 'antom',
            endpointUrl: process.env.OWNLINE_OVERSEAS_AGG_BASE_URL,
            merchantId: process.env.OWNLINE_OVERSEAS_AGG_MCH_ID,
            secretKey: process.env.OWNLINE_OVERSEAS_AGG_SECRET,
            currency: 'USD',
          }))
          .register(new ManualBankTransferGateway(true, supportEmail, `${publicBase}/refund`));
        if (stripeGateway.provider) {
          registry.register(new PayssionGatewayAdapter(
            'LEGACY_CARD',
            'Legacy Card Gateway',
            stripeGateway.provider,
            () => Boolean(config.OWNLINE_STRIPE_ENABLED),
          ));
        }
        return registry;
      },
    }] : []),
    // Resolves the request host to a shop scope before every other guard (OriginGuard reads the result).
    ...(environment.isApi ? [{ provide: APP_GUARD, useClass: OwnlineHostGuard },
      { provide: APP_INTERCEPTOR, useClass: OwnlineAnalyticsContextInterceptor },
      { provide: APP_INTERCEPTOR, useClass: OwnlineAuthAnalyticsInterceptor },
      { provide: APP_INTERCEPTOR, useClass: OwnlineReferralRegisterInterceptor },
      { provide: APP_INTERCEPTOR, useClass: OwnlineSignalInterceptor }] : [])];
  if (environment.siteId === 'duplex') {
    commerce.push(
      DuplexOutboundService,
      DuplexVoiceService,
      DuplexAdminService,
      DuplexTelegramBot,
      DuplexAgentConsoleService,
      DuplexTeamService,
      {
        provide: DUPLEX_COPILOT_PROVIDER,
        useFactory: () => createCopilotProvider({
          mode: environment.values.COPILOT_MODE,
          baseUrl: environment.values.COPILOT_BASE_URL,
          apiKey: environment.values.COPILOT_API_KEY,
          modelFast: environment.values.COPILOT_MODEL_FAST,
          modelSmart: environment.values.COPILOT_MODEL_SMART,
          timeoutMs: environment.values.COPILOT_TIMEOUT_MS,
          visionProtocol: environment.values.COPILOT_VISION_PROTOCOL,
          visionBaseUrl: environment.values.COPILOT_VISION_BASE_URL,
          visionApiKey: environment.values.COPILOT_VISION_API_KEY,
          visionModel: environment.values.COPILOT_VISION_MODEL,
        }),
      },
      DuplexCopilotService,
      DuplexBatchJobService,
      AutopilotLlmRouter,
      AutopilotTelegramAlerts,
      DuplexAutopilotService,
      DuplexUsimboxHostingService,
      DuplexOfficialTeamService,
      DuplexVoucherService,
      DuplexAiGovernanceService,
      ...(environment.isWorker ? [DuplexSendWorker, DuplexBatchJobWorker, DuplexUsimboxHostingWorker, DuplexOfficialTeamWorker] : []),
      ...(environment.runsAutopilotWorker ? [DuplexAutopilotWorker] : []),
    );
  }
  if (!mockSandbox(environment)) return commerce;
  return [...commerce, { provide: OwnlinePcProvider, useClass: MockOwnlinePcProvider }, OwnlineStock,
    OwnlineQuotaService, OwnlineSmsPacks, OwnlineQuotaSweep, OwnlinePackSweep];
}

export function ownlineControllers(environment: Environment): Type<unknown>[] {
  const isDuplex = environment.siteId === 'duplex';
  const controllers: Type<unknown>[] = [OwnlineAccountController, OwnlinePcController, OwnlineAdminSessionController,
    OwnlineCatalogController, OwnlineHoldsController, OwnlineOrdersController, OwnlineLeasesController, OwnlinePointsController,
    OwnlineMessageController,
    OwnlineAdminController, OwnlineAdminShopController, OwnlinePublicShopController,
    OwnlineAgentInventoryController, OwnlineSiteController, OwnlineAdminSelfServeController,
    OwnlineRechargeController, OwnlineRechargeNotifyController, OwnlineAdminRechargeController, OwnlineForwardController,
    OwnlineHoldController, OwnlineAdminHoldPlansController,
    OwnlinePcWebhookReceiver, OwnlinePcAppWebhookReceiver, OwnlineAdminPcWebhookController, OwnlineAgentPcWebhookController,
    OwnlineReferralController, OwnlineBuyerKeyController, OwnlineBuyerNumbersController,
    OwnlineNumberPurchaseController,
    OwnlineCampaignController, OwnlineAdminCampaignController, OwnlineFeedbackController, OwnlineAdminFeedbackController, OwnlineAnalyticsController, OwnlineAdminAnalyticsController,
    OwnlineAppDownloadController,
    // OwnLine-only white-label admin & agent controllers are strictly disabled on NoonPing (self-operated only).
    ...(!isDuplex ? [OwnlineAdminHostingContributionController, OwnlineAdminShopPaymentController, OwnlineAgentShopController, OwnlineAgentSelfServeController, OwnlineAgentHoldPlansController, OwnlineAgentRevenueController, OwnlineAgentShopPaymentController] : []),
    ...(environment.values.OWNLINE_FORWARD_MODE === 'mock' ? [OwnlineForwardMockController] : [])];
  if (isDuplex) controllers.push(DuplexMessagesController, DuplexPublicMmsMediaController, DuplexVoiceController, DuplexAdminController, DuplexAgentConsoleController, DuplexAgentTeamController, DuplexAdminTeamController, DuplexCopilotController, DuplexBatchJobController, DuplexTelegramWebhookController, DuplexAgentAutopilotController, DuplexEmployeeAutopilotController, DuplexUsimboxHostingController, DuplexInternalHostingController, DuplexOfficialTeamController, DuplexLeaseHandoverController, DuplexAdminOfficialTeamController, DuplexVoucherController, DuplexAdminVoucherController, DuplexAiGovernanceController, DuplexAdminAiGovernanceController);
  return mockSandbox(environment) ? [...controllers, OwnlineStockController, OwnlineAdminStockController, OwnlinePackController] : controllers;
}
