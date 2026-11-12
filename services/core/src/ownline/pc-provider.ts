import { Injectable } from '@nestjs/common';
import type { OwnlineQuota } from '@linepool/contracts/ownline';

export type OwnlinePurchaseInput = { country: 'us'; areaCode?: string; quantity: number };
export type OwnlinePurchaseStatus = {
  status: 'PROCESSING' | 'SUCCEEDED' | 'FAILED';
  delivered: number;
  failureReason: string | null;
};
export type OwnlineTopUpResult = {
  providerRef: string;
  status: 'PENDING' | 'APPLIED' | 'FAILED';
  failureReason: string | null;
};

/** Provider boundary for OwnLine's receive-only whole-number service. All numbers are internal UUIDs. */
@Injectable()
export abstract class OwnlinePcProvider {
  abstract purchase(connectionId: string, input: OwnlinePurchaseInput, idempotencyKey: string):
    Promise<{ providerOrderId: string; status: 'PROCESSING' }>;
  abstract purchaseStatus(connectionId: string, providerOrderId: string): Promise<OwnlinePurchaseStatus>;
  abstract quota(connectionId: string, numberId: string): Promise<OwnlineQuota>;
  abstract topUp(connectionId: string, numberId: string, size: 100 | 300 | 500, idempotencyKey: string):
    Promise<OwnlineTopUpResult>;
}
