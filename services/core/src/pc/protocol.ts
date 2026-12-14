export type OutboundStatus = 'PENDING' | 'SUBMITTING' | 'QUEUED' | 'SENDING' | 'SENT' | 'UNCERTAIN' | 'DELIVERED' | 'UNDELIVERABLE' | 'FAILED';

/** An observed upstream SMS task, including the identity checked before accepting it locally. */
export type PcSmsResult = {
  providerMessageId: string;
  status: OutboundStatus;
  occurredAt: Date;
  errorCode: string | null;
  externalNumberId: string;
  senderNumber: string | null;
  recipient: string;
  content: string;
};

export type PcMmsMediaType = 'image_text' | 'audio' | 'video';

export type PcMmsAttachment = {
  mediaId: string;
  fileName: string;
  contentType: string;
  bytes: number;
  downloadPath?: string;
};

/** An observed upstream MMS outbound task returned by `/api/app/v1/mms/send` or `/api/app/v1/mms/outbound/:id`. */
export type PcMmsResult = PcSmsResult & {
  subject: string | null;
  mediaType: PcMmsMediaType;
  attachments: PcMmsAttachment[];
};
