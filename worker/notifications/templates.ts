/**
 * Branded Art of Matcha Transactional Email Templates (Phase 4 — Step 2, Step 3, Step 5).
 *
 * Generates both HTML and plain-text bodies for:
 *   1. `order_confirmed` — Sent only after payment is verified (`paymentVerified === true`).
 *   2. `order_ready`     — Sent only after an authorized staff member or verified POS/KDS update
 *                          marks the paid order `PREPARED` (`ready_for_pickup`).
 *
 * Security:
 *   All dynamic strings (customer name, notes, item names, modifiers) are strictly HTML-escaped.
 *   No sensitive card or payment instrument details are ever included.
 */

import type { CheckoutSessionRecord } from '../checkout/types';
import type { OrderNotificationKind, RenderedEmail } from './types';

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const formatCents = (cents: number): string => '$' + (cents / 100).toFixed(2);

export interface EmailTemplateContext {
  session: CheckoutSessionRecord;
  customerFullName: string;
  locationDisplayName: string;
  locationArea: string;
  directionsUrl?: string | null;
  trackingUrl?: string;
  contactEmail: string;
}

export function renderOrderEmail(
  kind: OrderNotificationKind,
  ctx: EmailTemplateContext,
): RenderedEmail {
  if (kind === 'order_confirmed') {
    return renderConfirmationEmail(ctx);
  }
  return renderReadyForPickupEmail(ctx);
}

function renderConfirmationEmail(ctx: EmailTemplateContext): RenderedEmail {
  const { session, customerFullName, locationDisplayName, locationArea, directionsUrl, trackingUrl, contactEmail } = ctx;
  const subject = `Art of Matcha — Order Confirmed (${session.orderNo})`;

  const linesText = session.lines
    .map(
      (l) =>
        `  • ${l.qty} × ${l.name} (${l.variationName})${l.optionsSummary ? ` — ${l.optionsSummary}` : ''}: ${formatCents(l.lineTotal)}`,
    )
    .join('\n');

  const totalsText = [
    `Subtotal: ${formatCents(session.subtotal)}`,
    ...(session.discount > 0 ? [`Discount: -${formatCents(session.discount)}`] : []),
    `Sales Tax: ${formatCents(session.tax)}`,
    `Total Paid: ${formatCents(session.total)} ${session.currency}`,
  ].join('\n');

  const text = [
    'ART OF MATCHA — ORDER CONFIRMED',
    '',
    `Thank you, ${customerFullName}!`,
    'Your payment has been verified and your pickup order is now in our barista preparation queue.',
    '',
    `Order Number: ${session.orderNo}`,
    `Pickup Location: ${locationDisplayName} (${locationArea})`,
    `Pickup Time: ${session.pickup.displayTime}`,
    ...(session.pickup.notes ? [`Barista Notes: ${session.pickup.notes}`] : []),
    '',
    'ORDERED ITEMS',
    linesText,
    '',
    totalsText,
    '',
    ...(directionsUrl ? [`Get Directions: ${directionsUrl}`] : []),
    ...(trackingUrl ? [`Track Order Status: ${trackingUrl}`] : []),
    '',
    `Questions about your pickup? Reply to this email or contact us at ${contactEmail}.`,
    'Art of Matcha Café',
  ].join('\n');

  const linesHtml = session.lines
    .map(
      (l) => `
        <tr>
          <td style="padding:10px 0;border-bottom:1px solid #E8DFD5;color:#302B28;font-size:15px;">
            <strong>${l.qty} &times; ${escapeHtml(l.name)}</strong>
            <div style="font-size:13px;color:#655D58;margin-top:2px;">${escapeHtml(l.optionsSummary || 'As made')}</div>
          </td>
          <td style="padding:10px 0;border-bottom:1px solid #E8DFD5;text-align:right;color:#302B28;font-size:15px;white-space:nowrap;">
            ${formatCents(l.lineTotal)}
          </td>
        </tr>`,
    )
    .join('');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#FFF9F1;font-family:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#302B28;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FFF9F1;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#F5DDDE;border-radius:28px;padding:36px 32px;">
          <tr>
            <td>
              <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#3A5A40;font-weight:600;">
                Art of Matcha &middot; Pickup Confirmation
              </p>
              <h1 style="margin:0 0 12px;font-family:'Cormorant Garamond',Georgia,serif;font-size:38px;font-weight:500;line-height:1.05;color:#302B28;">
                Thank you, ${escapeHtml(customerFullName)}.<br/>
                <span style="color:#3A5A40;font-style:italic;">Your order is whisked.</span>
              </h1>
              <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#302B28;">
                We’ve verified your payment and sent your order to the baristas at <strong>${escapeHtml(locationDisplayName)}</strong>.
              </p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FFF9F1;border-radius:18px;padding:20px;margin-bottom:24px;">
                <tr>
                  <td style="padding-bottom:10px;">
                    <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#655D58;">Order Number</div>
                    <div style="font-size:18px;font-weight:600;color:#302B28;margin-top:2px;">${escapeHtml(session.orderNo)}</div>
                  </td>
                  <td style="padding-bottom:10px;text-align:right;">
                    <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#655D58;">Status</div>
                    <div style="font-size:14px;font-weight:600;color:#3A5A40;margin-top:2px;">Paid &middot; Preparing in Café</div>
                  </td>
                </tr>
                <tr>
                  <td style="padding-top:10px;border-top:1px solid #E8DFD5;">
                    <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#655D58;">Pickup Location</div>
                    <div style="font-size:15px;font-weight:500;color:#302B28;margin-top:2px;">${escapeHtml(locationDisplayName)} &middot; ${escapeHtml(locationArea)}</div>
                  </td>
                  <td style="padding-top:10px;border-top:1px solid #E8DFD5;text-align:right;">
                    <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#655D58;">Pickup Time</div>
                    <div style="font-size:15px;font-weight:500;color:#302B28;margin-top:2px;">${escapeHtml(session.pickup.displayTime)}</div>
                  </td>
                </tr>
                ${
                  session.pickup.notes
                    ? `<tr><td colspan="2" style="padding-top:10px;border-top:1px solid #E8DFD5;font-size:13px;color:#655D58;"><strong>Barista notes:</strong> ${escapeHtml(session.pickup.notes)}</td></tr>`
                    : ''
                }
              </table>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-bottom:20px;">
                ${linesHtml}
                <tr>
                  <td style="padding-top:12px;font-size:14px;color:#655D58;">Subtotal</td>
                  <td style="padding-top:12px;text-align:right;font-size:14px;color:#655D58;">${formatCents(session.subtotal)}</td>
                </tr>
                ${
                  session.discount > 0
                    ? `<tr><td style="padding-top:6px;font-size:14px;color:#3A5A40;">Coupon / Discount</td><td style="padding-top:6px;text-align:right;font-size:14px;color:#3A5A40;">-${formatCents(session.discount)}</td></tr>`
                    : ''
                }
                <tr>
                  <td style="padding-top:6px;font-size:14px;color:#655D58;">Sales Tax</td>
                  <td style="padding-top:6px;text-align:right;font-size:14px;color:#655D58;">${formatCents(session.tax)}</td>
                </tr>
                <tr>
                  <td style="padding-top:12px;font-size:17px;font-weight:600;color:#302B28;">Total Paid</td>
                  <td style="padding-top:12px;text-align:right;font-family:'Cormorant Garamond',Georgia,serif;font-size:28px;font-weight:600;color:#302B28;">${formatCents(session.total)}</td>
                </tr>
              </table>

              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0;">
                <tr>
                  ${
                    directionsUrl
                      ? `<td style="padding-right:12px;">
                    <a href="${escapeHtml(directionsUrl)}" style="display:inline-block;background-color:#3A5A40;color:#FFF9F1;text-decoration:none;padding:14px 24px;border-radius:999px;font-size:14px;font-weight:500;">
                      Get Directions
                    </a>
                  </td>`
                      : ''
                  }
                  ${
                    trackingUrl
                      ? `<td><a href="${escapeHtml(trackingUrl)}" style="display:inline-block;border:1px solid #302B28;color:#302B28;text-decoration:none;padding:13px 22px;border-radius:999px;font-size:14px;font-weight:500;">View Live Order Status</a></td>`
                      : ''
                  }
                </tr>
              </table>

              <p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#655D58;border-top:1px solid rgba(48,43,40,0.15);padding-top:16px;">
                Questions about your pickup? Reply directly to this email or contact us at
                <a href="mailto:${escapeHtml(contactEmail)}" style="color:#3A5A40;">${escapeHtml(contactEmail)}</a>.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}

function renderReadyForPickupEmail(ctx: EmailTemplateContext): RenderedEmail {
  const { session, customerFullName, locationDisplayName, locationArea, directionsUrl, trackingUrl, contactEmail } = ctx;
  const subject = `Art of Matcha — Your Order Is Ready for Pickup (${session.orderNo})`;

  const linesText = session.lines
    .map(
      (l) =>
        `  • ${l.qty} × ${l.name} (${l.variationName})${l.optionsSummary ? ` — ${l.optionsSummary}` : ''}`,
    )
    .join('\n');

  const text = [
    'ART OF MATCHA — READY FOR PICKUP',
    '',
    `Hi ${customerFullName},`,
    `Your order ${session.orderNo} has been prepared by our baristas and is ready on the pickup counter at ${locationDisplayName}!`,
    '',
    `Order Number: ${session.orderNo}`,
    `Pickup Location: ${locationDisplayName} (${locationArea})`,
    '',
    'READY AT THE COUNTER',
    linesText,
    '',
    ...(directionsUrl ? [`Get Directions: ${directionsUrl}`] : []),
    ...(trackingUrl ? [`View Order Details: ${trackingUrl}`] : []),
    '',
    `Need help at the counter? Just share your name or order number (${session.orderNo}), or reach us at ${contactEmail}.`,
    'Art of Matcha Café',
  ].join('\n');

  const linesHtml = session.lines
    .map(
      (l) => `
        <li style="margin-bottom:8px;color:#302B28;font-size:15px;">
          <strong>${l.qty} &times; ${escapeHtml(l.name)}</strong>
          <span style="color:#655D58;font-size:13px;"> &middot; ${escapeHtml(l.optionsSummary || 'As made')}</span>
        </li>`,
    )
    .join('');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background-color:#FFF9F1;font-family:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#302B28;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FFF9F1;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#DDE5C9;border-radius:28px;padding:36px 32px;">
          <tr>
            <td>
              <p style="margin:0 0 8px;font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#3A5A40;font-weight:600;">
                Art of Matcha &middot; Ready on the Counter
              </p>
              <h1 style="margin:0 0 12px;font-family:'Cormorant Garamond',Georgia,serif;font-size:38px;font-weight:500;line-height:1.05;color:#302B28;">
                Ready when you are, ${escapeHtml(customerFullName)}.
              </h1>
              <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#302B28;">
                Your matcha has been freshly whisked and is waiting for you at the <strong>${escapeHtml(locationDisplayName)}</strong> pickup counter.
              </p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FFF9F1;border-radius:18px;padding:20px;margin-bottom:20px;">
                <tr>
                  <td>
                    <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#655D58;">Pickup Reference</div>
                    <div style="font-size:20px;font-weight:600;color:#302B28;margin-top:2px;">${escapeHtml(session.orderNo)}</div>
                    <div style="font-size:14px;color:#3A5A40;font-weight:600;margin-top:4px;">Ready for Pickup &middot; ${escapeHtml(locationDisplayName)} (${escapeHtml(locationArea)})</div>
                  </td>
                </tr>
              </table>

              <ul style="padding-left:20px;margin:0 0 24px;">
                ${linesHtml}
              </ul>

              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:24px 0;">
                <tr>
                  ${
                    directionsUrl
                      ? `<td style="padding-right:12px;">
                    <a href="${escapeHtml(directionsUrl)}" style="display:inline-block;background-color:#3A5A40;color:#FFF9F1;text-decoration:none;padding:14px 24px;border-radius:999px;font-size:14px;font-weight:500;">
                      Get Directions
                    </a>
                  </td>`
                      : ''
                  }
                  ${
                    trackingUrl
                      ? `<td><a href="${escapeHtml(trackingUrl)}" style="display:inline-block;border:1px solid #302B28;color:#302B28;text-decoration:none;padding:13px 22px;border-radius:999px;font-size:14px;font-weight:500;">View Order</a></td>`
                      : ''
                  }
                </tr>
              </table>

              <p style="margin:20px 0 0;font-size:13px;line-height:1.5;color:#655D58;border-top:1px solid rgba(48,43,40,0.15);padding-top:16px;">
                Questions? Contact the café at
                <a href="mailto:${escapeHtml(contactEmail)}" style="color:#3A5A40;">${escapeHtml(contactEmail)}</a>.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  return { subject, html, text };
}
