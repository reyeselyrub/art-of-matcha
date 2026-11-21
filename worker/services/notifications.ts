/**
 * Customer notifications — PLANNED. Interface only; nothing is sent.
 *
 * Square already emails receipts for paid orders; this service covers the rest (order ready for
 * pickup, reservation confirmed, newsletter confirmation). Provider to be chosen (e.g. an email
 * API with a verified sending domain). Credentials will be Worker secrets validated in env.ts.
 */

export type NotificationTemplate = 'order_received' | 'order_ready' | 'reservation_confirmed' | 'newsletter_confirm';

export interface NotificationMessage {
  template: NotificationTemplate;
  to: { email?: string; phone?: string };
  /** Template variables — must not include payment data. */
  data: Record<string, string | number>;
}

export interface NotificationService {
  send(message: NotificationMessage, idempotencyKey: string): Promise<{ id: string }>;
}
