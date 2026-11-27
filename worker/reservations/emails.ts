/**
 * Transactional Table Reservation Email Notifications (Phase 6).
 *
 * Reuses the Phase 4 Resend + Sandbox Sink email pipeline:
 *   - Confirmation email (sent after atomic SQLite reservation succeeds)
 *   - Modification / Updated email
 *   - Cancellation email
 *   - Optional Reminder email
 *
 * Strictly transactional — NEVER subscribes guests to promotional emails and never sends
 * real customer emails in Sandbox (`delivered@resend.dev` / `sandbox_sink` safety guards).
 */

import { sha256Hex } from '../checkout/store';
import type { AppConfig, KVNamespaceBinding } from '../env';
import type { Logger } from '../lib/log';
import { maskEmail, RESEND_API_URL } from '../notifications/service';
import { recordSandboxEmailPreview } from '../notifications/sandboxEmailLog';
import type {
  ReservationNotificationKind,
  ReservationOutboxMessage,
  ReservationRecord,
} from './types';

const KEY_RES_OUTBOX = (ref: string, kind: ReservationNotificationKind) =>
  `aom:res:outbox:${ref}:${kind}`;

const memResOutbox = new Map<string, ReservationOutboxMessage>();

export function clearReservationEmailOutbox(): void {
  memResOutbox.clear();
}

export async function loadReservationOutbox(
  kv: KVNamespaceBinding | undefined,
  reference: string,
): Promise<Partial<Record<ReservationNotificationKind, ReservationOutboxMessage>>> {
  const kinds: ReservationNotificationKind[] = [
    'reservation_confirmed',
    'reservation_updated',
    'reservation_cancelled',
    'reservation_reminder',
  ];
  const result: Partial<Record<ReservationNotificationKind, ReservationOutboxMessage>> = {};
  for (const kind of kinds) {
    const key = KEY_RES_OUTBOX(reference, kind);
    const cached = memResOutbox.get(key);
    if (cached) {
      result[kind] = cached;
      continue;
    }
    if (kv) {
      const raw = await kv.get(key);
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as ReservationOutboxMessage;
          memResOutbox.set(key, parsed);
          result[kind] = parsed;
        } catch {
          /* ignore */
        }
      }
    }
  }
  return result;
}

async function saveReservationOutbox(
  kv: KVNamespaceBinding | undefined,
  msg: ReservationOutboxMessage,
): Promise<void> {
  const key = KEY_RES_OUTBOX(msg.reference, msg.kind);
  memResOutbox.set(key, msg);
  if (kv) {
    await kv.put(key, JSON.stringify(msg), { expirationTtl: 60 * 60 * 24 * 30 });
  }
  await recordSandboxEmailPreview(kv, {
    id: `${msg.reference}:${msg.kind}`,
    category: msg.kind,
    reference: msg.reference,
    toMasked: msg.toMasked,
    from: msg.from,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    provider: msg.provider,
    sentAt: msg.sentAt,
  });
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderReservationEmail(opts: {
  kind: ReservationNotificationKind;
  reservation: ReservationRecord;
  address: string;
  directionsUrl?: string | null;
  contactEmail: string;
  manageUrl?: string;
}): { subject: string; html: string; text: string } {
  const { kind, reservation, address, directionsUrl, contactEmail, manageUrl } = opts;
  const partyLabel = `${reservation.partySize} ${reservation.partySize === 1 ? 'guest' : 'guests'}`;

  let subject: string;
  let eyebrow: string;
  let headline: string;
  let intro: string;

  switch (kind) {
    case 'reservation_confirmed':
      subject = `Table Confirmed · ${reservation.locationName} · ${reservation.date} at ${reservation.localTime} (${reservation.reference})`;
      eyebrow = 'Table Reservation Confirmed';
      headline = `We've saved a seat for you, ${reservation.guestName}.`;
      intro = `Your table at ${reservation.locationName} is officially reserved. We can't wait to whisk something lovely for you.`;
      break;
    case 'reservation_updated':
      subject = `Reservation Updated · ${reservation.locationName} · ${reservation.date} at ${reservation.localTime} (${reservation.reference})`;
      eyebrow = 'Reservation Updated';
      headline = `Your reservation has been updated, ${reservation.guestName}.`;
      intro = `Here are your updated table details for ${reservation.locationName}.`;
      break;
    case 'reservation_cancelled':
      subject = `Reservation Cancelled · ${reservation.locationName} (${reservation.reference})`;
      eyebrow = 'Reservation Cancelled';
      headline = `Your reservation has been cancelled.`;
      intro = `We've cancelled your table for ${reservation.date} at ${reservation.localTime} and released the seats. We hope to see you soon!`;
      break;
    case 'reservation_reminder':
      subject = `See You Soon · ${reservation.locationName} · ${reservation.date} at ${reservation.localTime}`;
      eyebrow = 'Upcoming Reservation Reminder';
      headline = `Looking forward to seeing you, ${reservation.guestName}.`;
      intro = `Just a gentle reminder of your upcoming table at ${reservation.locationName}.`;
      break;
  }

  const sandboxBanner = reservation.isPlaceholderConfig
    ? `<p style="margin:0 0 18px;padding:10px 14px;border-radius:12px;background:#F5DDDE;color:#302B28;font-size:12.5px;"><strong>Sandbox Preview:</strong> This reservation was created using development placeholder hours &amp; table inventory.</p>`
    : '';

  const requestsHtml = reservation.specialRequests
    ? `<tr><td style="padding:8px 0;color:#6E625B;font-size:13px;">Special requests</td><td style="padding:8px 0;text-align:right;font-weight:500;">${escapeHtml(reservation.specialRequests)}</td></tr>`
    : '';

  const manageCtaHtml =
    manageUrl && kind !== 'reservation_cancelled'
      ? `<p style="margin:24px 0 0;">
          <a href="${escapeHtml(manageUrl)}" style="display:inline-block;background:#3A5A40;color:#FFF9F1;text-decoration:none;padding:13px 26px;border-radius:999px;font-size:14.5px;font-weight:500;">Manage, Modify or Cancel Reservation</a>
          ${directionsUrl ? `&nbsp;&nbsp;<a href="${escapeHtml(directionsUrl)}" style="display:inline-block;border:1px solid #302B28;color:#302B28;text-decoration:none;padding:12px 22px;border-radius:999px;font-size:14.5px;font-weight:500;">Get Directions</a>` : ''}
        </p>`
      : '';

  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;padding:28px 16px;background:#FFF9F1;color:#302B28;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" style="max-width:580px;background:#FFFFFF;border-radius:24px;overflow:hidden;border:1px solid rgba(48,43,40,0.08);" cellspacing="0" cellpadding="0">
          <tr>
            <td style="background:#3A5A40;color:#FFF9F1;padding:28px 32px;">
              <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.22em;text-transform:uppercase;color:#F5DDDE;">Art of Matcha · ${escapeHtml(eyebrow)}</p>
              <h1 style="margin:0;font-family:Georgia,serif;font-size:28px;font-weight:500;line-height:1.15;">${escapeHtml(headline)}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 32px;">
              ${sandboxBanner}
              <p style="margin:0 0 20px;font-size:15.5px;line-height:1.6;">${escapeHtml(intro)}</p>
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-top:1px solid rgba(48,43,40,0.12);border-bottom:1px solid rgba(48,43,40,0.12);font-size:14.5px;">
                <tr><td style="padding:8px 0;color:#6E625B;font-size:13px;">Reference</td><td style="padding:8px 0;text-align:right;font-family:monospace;font-weight:600;">${escapeHtml(reservation.reference)}</td></tr>
                <tr><td style="padding:8px 0;color:#6E625B;font-size:13px;">Location</td><td style="padding:8px 0;text-align:right;font-weight:500;">${escapeHtml(reservation.locationName)}</td></tr>
                <tr><td style="padding:8px 0;color:#6E625B;font-size:13px;">Date &amp; Time</td><td style="padding:8px 0;text-align:right;font-weight:500;">${escapeHtml(reservation.date)} · ${escapeHtml(reservation.localTime)} (${escapeHtml(reservation.timezone)})</td></tr>
                <tr><td style="padding:8px 0;color:#6E625B;font-size:13px;">Party Size</td><td style="padding:8px 0;text-align:right;font-weight:500;">${escapeHtml(partyLabel)}</td></tr>
                <tr><td style="padding:8px 0;color:#6E625B;font-size:13px;">Assigned Table</td><td style="padding:8px 0;text-align:right;font-weight:500;">${escapeHtml(reservation.tableLabel)}</td></tr>
                <tr><td style="padding:8px 0;color:#6E625B;font-size:13px;">Status</td><td style="padding:8px 0;text-align:right;font-weight:600;text-transform:capitalize;">${escapeHtml(reservation.status)}</td></tr>
                ${requestsHtml}
              </table>
              ${manageCtaHtml}
              <p style="margin:24px 0 0;font-size:13px;line-height:1.6;color:#6E625B;">
                <strong>Address:</strong> ${escapeHtml(address)}<br />
                <strong>Questions?</strong> Email <a href="mailto:${escapeHtml(contactEmail)}" style="color:#3A5A40;">${escapeHtml(contactEmail)}</a>.<br />
                This is a transactional reservation email and does not enroll you in promotional marketing.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textLines = [
    `ART OF MATCHA — ${eyebrow.toUpperCase()}`,
    '',
    headline,
    intro,
    '',
    `Reference: ${reservation.reference}`,
    `Location: ${reservation.locationName}`,
    `Date & Time: ${reservation.date} at ${reservation.localTime} (${reservation.timezone})`,
    `Party Size: ${partyLabel}`,
    `Table: ${reservation.tableLabel}`,
    `Status: ${reservation.status}`,
    ...(reservation.specialRequests ? [`Special requests: ${reservation.specialRequests}`] : []),
    ...(manageUrl && kind !== 'reservation_cancelled' ? ['', `Manage / Modify / Cancel: ${manageUrl}`] : []),
    ...(directionsUrl && kind !== 'reservation_cancelled' ? [`Get Directions: ${directionsUrl}`] : []),
    '',
    `Address: ${address}`,
    `Questions: ${contactEmail}`,
    'This is a transactional reservation notice (separate from promotional emails).',
  ];

  return { subject, html, text: textLines.join('\n') };
}

export async function sendReservationEmail(opts: {
  config: AppConfig;
  kv?: KVNamespaceBinding;
  fetch: typeof fetch;
  kind: ReservationNotificationKind;
  reservation: ReservationRecord;
  address: string;
  directionsUrl?: string | null;
  contactEmail: string;
  manageUrl?: string;
  eventSuffix?: string;
  log?: Logger;
}): Promise<{ status: 'sent' | 'skipped' | 'failed'; messageId?: string }> {
  const { config, kv, kind, reservation, address, directionsUrl, contactEmail, manageUrl } = opts;
  if (config.email.mode === 'disabled') {
    return { status: 'skipped' };
  }

  const rendered = renderReservationEmail({
    kind,
    reservation,
    address,
    directionsUrl,
    contactEmail,
    manageUrl,
  });
  const suffix = opts.eventSuffix ? `-${opts.eventSuffix}` : '';
  const idempotencyKey = `aom-res-${reservation.reference}-${kind}${suffix}`;

  if (config.email.mode === 'sandbox_sink') {
    const digest = await sha256Hex(`sbx-res:${idempotencyKey}`);
    const messageId = `sbx_res_${digest.slice(0, 16)}`;
    await saveReservationOutbox(kv, {
      reference: reservation.reference,
      kind,
      toMasked: maskEmail(reservation.guestEmail),
      from: config.email.from,
      replyTo: contactEmail,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      provider: 'sandbox_sink',
      providerMessageId: messageId,
      idempotencyKey,
      sentAt: new Date().toISOString(),
    });
    return { status: 'sent', messageId };
  }

  // EMAIL_MODE === 'resend': Sandbox safety guard prevents emailing real addresses in Sandbox
  const outboundTo =
    config.square.environment === 'sandbox' && !reservation.guestEmail.endsWith('@resend.dev')
      ? 'delivered@resend.dev'
      : reservation.guestEmail;

  try {
    const res = await opts.fetch(RESEND_API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.email.resendApiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        from: config.email.from,
        to: [outboundTo],
        reply_to: contactEmail,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        tags: [
          { name: 'category', value: kind },
          { name: 'location', value: reservation.locationId },
          { name: 'environment', value: config.square.environment },
        ],
      }),
    });
    const data = (await res.json().catch(() => null)) as { id?: string } | null;
    if (res.ok && data?.id) {
      return { status: 'sent', messageId: data.id };
    }
    opts.log?.warn('reservation_email_failed', {
      reference: reservation.reference,
      kind,
      status: res.status,
    });
    return { status: 'failed' };
  } catch (e) {
    opts.log?.warn('reservation_email_network_error', {
      reference: reservation.reference,
      kind,
      errorName: (e as Error)?.name,
    });
    return { status: 'failed' };
  }
}
