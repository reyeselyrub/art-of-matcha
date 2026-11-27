/**
 * Branded Art of Matcha "Join the Club" Welcome Email Template (Phase 5 — Step 3 & Step 6).
 *
 * Complies with U.S. CAN-SPAM requirements:
 *   - Accurate sender & reply-to identification
 *   - Non-deceptive subject line
 *   - Working one-click unsubscribe link in HTML, plain-text, and RFC 8058 headers
 *   - Physical café postal address (placeholder clearly labeled in Sandbox until owner sign-off)
 *   - Strict HTML escaping on all user-supplied fields (`firstName`)
 */

import { escapeHtml } from '../notifications/templates';
import type { RenderedEmail } from '../notifications/types';

export interface WelcomeEmailContext {
  firstName?: string;
  menuUrl: string;
  unsubscribeUrl: string;
  contactEmail: string;
  mailingAddress: string;
  consentDateLabel: string;
}

export function renderClubWelcomeEmail(ctx: WelcomeEmailContext): RenderedEmail {
  const { firstName, menuUrl, unsubscribeUrl, contactEmail, mailingAddress, consentDateLabel } = ctx;
  const greeting = firstName ? `Welcome to the Club, ${firstName}.` : 'Welcome to The Matcha Club.';
  const subject = 'Welcome to The Matcha Club ♡';

  const text = [
    'ART OF MATCHA — THE MATCHA CLUB',
    '',
    greeting,
    '',
    'Thank you for joining our little matcha world!',
    "You're officially part of The Matcha Club, where we'll share new creations, seasonal treats, and little surprises made just for you.",
    '',
    'With love,',
    'Art of Matcha',
    '',
    'MEMBER PERKS:',
    '  • 1 leaf earned for every $1 spent (100 leaves = $5 reward)',
    '  • First sip: early access to seasonal matcha creations',
    '  • Exclusive seasonal club discounts delivered straight to your inbox',
    '  • Birthday treat — a little matcha surprise on us',
    '',
    'SIMULATED SEASONAL PROMOTION PREVIEW (Portfolio Demo Only):',
    '  Winter Matcha Moments — 10% off eligible orders · Code: WINTERMATCHA10 (Dec 1–31, 2026)',
    '  Note: Demonstration preview only; not an active live Square Marketing campaign.',
    '',
    `Explore our menu & order ahead: ${menuUrl}`,
    '',
    `Questions? Reply to this email or write to ${contactEmail}.`,
    '',
    '---',
    `You are receiving this email because you opted in to Art of Matcha promotional emails on ${consentDateLabel}.`,
    `Unsubscribe anytime with one click: ${unsubscribeUrl}`,
    mailingAddress,
  ].join('\n');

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
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#3A5A40;border-radius:28px;padding:40px 32px;color:#FFF9F1;">
          <tr>
            <td>
              <p style="margin:0 0 12px;font-size:11px;letter-spacing:0.22em;text-transform:uppercase;color:#F5DDDE;font-weight:600;">
                The Matcha Club &middot; Art of Matcha
              </p>
              <h1 style="margin:0 0 16px;font-family:'Cormorant Garamond',Georgia,serif;font-size:40px;font-weight:500;line-height:1.05;color:#FFF9F1;">
                ${escapeHtml(greeting)}<br/>
                <span style="color:#F5DDDE;font-style:italic;">Good things come to those who whisk.</span>
              </h1>
              <p style="margin:0 0 14px;font-size:15.5px;line-height:1.6;color:rgba(255,249,241,0.94);">
                Thank you for joining our little matcha world! You’re officially part of The Matcha Club, where we’ll share new creations, seasonal treats, and little surprises made just for you.
              </p>
              <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#F5DDDE;font-style:italic;">
                With love, Art of Matcha
              </p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FFF9F1;border-radius:20px;padding:24px;margin-bottom:24px;color:#302B28;">
                <tr>
                  <td style="padding-bottom:12px;border-bottom:1px solid #E8DFD5;">
                    <strong style="font-family:'Cormorant Garamond',Georgia,serif;font-size:22px;color:#3A5A40;">Winter Matcha Moments (Demo Preview)</strong>
                    <div style="font-size:14px;color:#655D58;margin-top:4px;">Simulated 10% seasonal offer &middot; Example code: <strong style="color:#302B28;font-family:monospace;">WINTERMATCHA10</strong> (Dec 1–31, 2026 &middot; portfolio simulation only).</div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:12px 0;border-bottom:1px solid #E8DFD5;">
                    <strong style="font-family:'Cormorant Garamond',Georgia,serif;font-size:22px;color:#3A5A40;">First sip</strong>
                    <div style="font-size:14px;color:#655D58;margin-top:2px;">Early access to seasonal drinks and limited-batch sweets.</div>
                  </td>
                </tr>
                <tr>
                  <td style="padding-top:12px;">
                    <strong style="font-family:'Cormorant Garamond',Georgia,serif;font-size:22px;color:#3A5A40;">Sweet rewards</strong>
                    <div style="font-size:14px;color:#655D58;margin-top:2px;">Earn leaves on every cup plus a special little birthday surprise.</div>
                  </td>
                </tr>
              </table>

              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 28px;">
                <tr>
                  <td>
                    <a href="${escapeHtml(menuUrl)}" style="display:inline-block;background-color:#F5DDDE;color:#302B28;text-decoration:none;padding:15px 28px;border-radius:999px;font-size:15px;font-weight:600;">
                      Explore the Menu
                    </a>
                  </td>
                </tr>
              </table>

              <div style="border-top:1px solid rgba(255,249,241,0.22);padding-top:18px;font-size:12.5px;line-height:1.6;color:rgba(255,249,241,0.8);">
                <p style="margin:0 0 8px;">
                  You are receiving this email because you opted in to Art of Matcha promotional emails on ${escapeHtml(consentDateLabel)}.
                </p>
                <p style="margin:0 0 8px;">
                  <a href="${escapeHtml(unsubscribeUrl)}" style="color:#F5DDDE;text-decoration:underline;font-weight:500;">Unsubscribe from promotional emails</a>
                  &nbsp;&middot;&nbsp;
                  <a href="mailto:${escapeHtml(contactEmail)}" style="color:#F5DDDE;text-decoration:underline;">Contact ${escapeHtml(contactEmail)}</a>
                </p>
                <p style="margin:0;color:rgba(255,249,241,0.68);">
                  ${escapeHtml(mailingAddress)}
                </p>
              </div>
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

/** Branded HTML confirmation page displayed when a subscriber clicks the one-click Unsubscribe link. */
export function renderUnsubscribePage(alreadyUnsubscribed: boolean, homeUrl: string): string {
  const title = alreadyUnsubscribed ? 'Already Unsubscribed' : 'You Have Been Unsubscribed';
  const body = alreadyUnsubscribed
    ? 'Your email address was already removed from Art of Matcha promotional emails. You will not receive marketing campaigns from us.'
    : 'We have immediately removed your email address from Art of Matcha promotional emails and updated your preferences. You will still receive transactional pickup receipts if you place an order.';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — Art of Matcha</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; padding:24px; background:#FFF9F1; color:#302B28; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; }
    .card { max-width:520px; background:#F5DDDE; border-radius:28px; padding:40px 32px; }
    .eyebrow { margin:0 0 10px; font-size:11px; letter-spacing:0.2em; text-transform:uppercase; color:#3A5A40; font-weight:600; }
    h1 { margin:0 0 14px; font-family:Georgia,serif; font-size:36px; font-weight:500; line-height:1.1; }
    p { margin:0 0 24px; font-size:15.5px; line-height:1.6; }
    a.btn { display:inline-block; background:#3A5A40; color:#FFF9F1; text-decoration:none; padding:14px 26px; border-radius:999px; font-size:15px; font-weight:500; }
  </style>
</head>
<body>
  <main class="card">
    <p class="eyebrow">Art of Matcha · Email Preferences</p>
    <h1>${escapeHtml(title)}.</h1>
    <p>${escapeHtml(body)}</p>
    <a class="btn" href="${escapeHtml(homeUrl)}">Return to Art of Matcha</a>
  </main>
</body>
</html>`;
}

/** Branded HTML page displayed when an unsubscribe link is invalid or missing. */
export function renderUnsubscribeErrorPage(message: string, homeUrl: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Unsubscribe Link Unavailable — Art of Matcha</title>
  <style>
    body { margin:0; min-height:100vh; display:grid; place-items:center; padding:24px; background:#FFF9F1; color:#302B28; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif; }
    .card { max-width:520px; background:#F5DDDE; border-radius:28px; padding:40px 32px; }
    .eyebrow { margin:0 0 10px; font-size:11px; letter-spacing:0.2em; text-transform:uppercase; color:#3A5A40; font-weight:600; }
    h1 { margin:0 0 14px; font-family:Georgia,serif; font-size:34px; font-weight:500; line-height:1.1; }
    p { margin:0 0 24px; font-size:15.5px; line-height:1.6; }
    a.btn { display:inline-block; background:#3A5A40; color:#FFF9F1; text-decoration:none; padding:14px 26px; border-radius:999px; font-size:15px; font-weight:500; }
  </style>
</head>
<body>
  <main class="card">
    <p class="eyebrow">Art of Matcha · Email Preferences</p>
    <h1>Unsubscribe Link Unavailable.</h1>
    <p>${escapeHtml(message)}</p>
    <a class="btn" href="${escapeHtml(homeUrl)}">Return to Art of Matcha</a>
  </main>
</body>
</html>`;
}
