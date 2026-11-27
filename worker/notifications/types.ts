/**
 * Customer Notification & Transactional Email Types (Phase 4).
 */

export type OrderNotificationKind = 'order_confirmed' | 'order_ready';

export type NotificationDeliveryStatus =
  | 'none'
  | 'pending'
  | 'sent'
  | 'delivered'
  | 'failed'
  | 'skipped';

export interface NotificationRecord {
  id: string;
  orderNo: string;
  squareOrderId: string;
  kind: OrderNotificationKind;
  status: NotificationDeliveryStatus;
  provider: 'resend' | 'sandbox_sink' | 'disabled';
  providerMessageId?: string;
  idempotencyKey: string;
  /** Masked recipient for diagnostics (e.g. "m***@example.com") — never raw PII. */
  recipientMasked: string;
  subject: string;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  sentAt?: string;
  lastErrorCode?: string;
  lastErrorMessage?: string;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

export interface SandboxOutboxMessage {
  record: NotificationRecord;
  from: string;
  replyTo: string;
  toMasked: string;
  rendered: RenderedEmail;
}

export interface OrderNotificationSummary {
  confirmationEmail: {
    status: NotificationDeliveryStatus;
    provider?: 'resend' | 'sandbox_sink' | 'disabled';
    sentAt?: string;
    providerMessageId?: string;
  };
  readyEmail: {
    status: NotificationDeliveryStatus;
    provider?: 'resend' | 'sandbox_sink' | 'disabled';
    sentAt?: string;
    providerMessageId?: string;
  };
}
