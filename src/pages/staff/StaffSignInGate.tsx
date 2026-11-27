import { useState, type FormEvent } from 'react';
import { STAFF_INPUT_STYLE, STAFF_PILL_BTN, STAFF_PRIMARY_BTN } from './shared/staffFormat';

const CARD_STYLE = {
  background: '#fff',
  borderRadius: '22px',
  padding: 'clamp(16px, 2.5vw, 22px)',
  border: '1px solid rgba(48,43,40,0.1)',
} as const;

/**
 * Public Portfolio `/staff` Entry Screen:
 * Realistic Café Staff Sign-In (honestly disabled in public demo) + clearly separated
 * "Explore Owner Demo" card. Extracted from `StaffShowcase.tsx` for modularity.
 */
export function StaffSignInGate({
  expiryNotice,
  onExploreOwnerDemo,
  onBackToSite,
}: {
  expiryNotice: string;
  onExploreOwnerDemo: () => void;
  onBackToSite: () => void;
}) {
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [signInHint, setSignInHint] = useState('');

  const handleDisabledSignIn = (e: FormEvent) => {
    e.preventDefault();
    setSignInHint(
      'Production staff sign-in is disabled in this public portfolio preview. Click "Explore Owner Demo" to inspect the full café dashboard with isolated sample data.',
    );
  };

  return (
    <main
      style={{
        minHeight: '100vh',
        background: 'var(--aom-cream)',
        color: 'var(--aom-ink)',
        padding: 'clamp(20px, 4vw, 48px) clamp(16px, 4vw, 32px) 64px',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
      }}
    >
      <div style={{ width: '100%', maxWidth: '1020px', display: 'flex', flexDirection: 'column', gap: '20px' }}>
        <div
          role="status"
          style={{
            padding: '12px 18px',
            borderRadius: '16px',
            background: '#34472C',
            color: '#FFF9F1',
            fontSize: '13.5px',
            lineHeight: 1.5,
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <span>
            <strong>Portfolio Environment · Fictional Café:</strong> Live staff authentication, Square credentials, and private café data are isolated from this public portfolio preview.
          </span>
          <button
            type="button"
            onClick={onBackToSite}
            style={{
              ...STAFF_PILL_BTN,
              minHeight: '32px',
              padding: '4px 14px',
              background: 'rgba(255,249,241,0.16)',
              color: '#FFF9F1',
              borderColor: 'rgba(255,249,241,0.35)',
            }}
          >
            Return to Public Website
          </button>
        </div>

        {expiryNotice && (
          <div role="status" style={{ padding: '12px 16px', borderRadius: '14px', background: 'var(--aom-pink)', fontSize: '13.5px' }}>
            {expiryNotice}
          </div>
        )}

        <header style={{ textAlign: 'center', padding: '6px 0 4px' }}>
          <p style={{ margin: '0 0 6px', fontSize: '11.5px', letterSpacing: '0.2em', textTransform: 'uppercase', color: 'var(--aom-matcha)', fontWeight: 600 }}>
            Art of Matcha · Café Operations Portal
          </p>
          <h1 style={{ margin: 0, fontFamily: 'var(--aom-font-display)', fontSize: 'clamp(34px, 5vw, 48px)', fontWeight: 500, lineHeight: 1.04 }}>
            Staff &amp; Owner Portal
          </h1>
          <p style={{ margin: '10px auto 0', maxWidth: '620px', fontSize: '14.5px', lineHeight: 1.55, opacity: 0.78 }}>
            Sign in with a verified Art of Matcha team account, or explore the interactive portfolio owner demo with isolated sample data.
          </p>
        </header>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))', gap: '20px', alignItems: 'stretch' }}>
          <section aria-label="Café staff sign in" style={{ ...CARD_STYLE, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '16px' }}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '11px', letterSpacing: '0.16em', textTransform: 'uppercase', fontWeight: 600, opacity: 0.62 }}>
                  Production Staff Access
                </span>
                <span style={{ fontSize: '11.5px', padding: '3px 10px', borderRadius: '999px', background: 'rgba(48,43,40,0.08)', fontWeight: 600 }}>
                  Disabled in Public Demo
                </span>
              </div>
              <h2 style={{ margin: '8px 0 6px', fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500 }}>
                Café Staff Sign-In
              </h2>
              <p style={{ margin: 0, fontSize: '13.5px', lineHeight: 1.55, opacity: 0.75 }}>
                For real café deployments, staff authenticate via role-based SSO (Cloudflare Access / managed auth with mandatory owner MFA) mapped to 5 backend roles: Owner, Café Manager, Shift Lead, Host, and Barista.
              </p>

              <form onSubmit={handleDisabledSignIn} style={{ marginTop: '18px', display: 'grid', gap: '12px' }}>
                <label style={{ display: 'grid', gap: '5px', fontSize: '13px', fontWeight: 500 }}>
                  <span>Work Email</span>
                  <input
                    type="email"
                    value={emailInput}
                    onChange={(e) => setEmailInput(e.target.value)}
                    placeholder="name@artofmatcha.example"
                    autoComplete="username"
                    disabled
                    style={{ ...STAFF_INPUT_STYLE, background: 'rgba(48,43,40,0.04)', cursor: 'not-allowed', opacity: 0.72 }}
                  />
                </label>
                <label style={{ display: 'grid', gap: '5px', fontSize: '13px', fontWeight: 500 }}>
                  <span>Password / SSO Passkey</span>
                  <input
                    type="password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="••••••••••••"
                    autoComplete="current-password"
                    disabled
                    style={{ ...STAFF_INPUT_STYLE, background: 'rgba(48,43,40,0.04)', cursor: 'not-allowed', opacity: 0.72 }}
                  />
                </label>
                <button
                  type="submit"
                  aria-disabled="true"
                  style={{
                    ...STAFF_PILL_BTN,
                    marginTop: '4px',
                    height: '42px',
                    background: 'rgba(48,43,40,0.08)',
                    borderColor: 'rgba(48,43,40,0.14)',
                    color: 'rgba(48,43,40,0.58)',
                    cursor: 'not-allowed',
                  }}
                >
                  Sign In with Staff Account (Unavailable in Portfolio Demo)
                </button>
              </form>

              {signInHint && (
                <p style={{ margin: '10px 0 0', fontSize: '12.5px', color: '#8E2936', lineHeight: 1.45 }}>
                  {signInHint}
                </p>
              )}
            </div>

            <div style={{ padding: '12px 14px', borderRadius: '14px', background: 'var(--aom-cream)', fontSize: '12.5px', lineHeight: 1.5, opacity: 0.82 }}>
              <strong>Security Boundary:</strong> Protected <code>/api/staff/*</code> endpoints remain fail-closed (<code>401</code>/<code>403</code>) on this public deployment and never accept public demo sessions.
            </div>
          </section>

          <section
            aria-label="Explore interactive owner demo"
            style={{
              background: 'linear-gradient(165deg, #FFFDF8 0%, #F4F7EE 100%)',
              borderRadius: '22px',
              padding: 'clamp(16px, 2.5vw, 22px)',
              border: '2px solid rgba(58,90,64,0.34)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              gap: '16px',
            }}
          >
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '11px', letterSpacing: '0.16em', textTransform: 'uppercase', fontWeight: 700, color: '#27402B' }}>
                  Interactive Portfolio Preview
                </span>
                <span style={{ fontSize: '11.5px', padding: '3px 10px', borderRadius: '999px', background: '#DDE5C9', color: '#27402B', fontWeight: 600 }}>
                  No Account Required
                </span>
              </div>

              <h2 style={{ margin: '8px 0 6px', fontFamily: 'var(--aom-font-display)', fontSize: '30px', fontWeight: 500, color: '#27402B' }}>
                Explore Owner Demo
              </h2>
              <p style={{ margin: 0, fontSize: '13.5px', lineHeight: 1.55, opacity: 0.86 }}>
                Step into fictional owner <strong>Sophia Bennett&apos;s</strong> dashboard (plus 4 other staff perspectives) to test real café workflows safely inside your own browser tab:
              </p>

              <ul style={{ margin: '14px 0 0', paddingLeft: '18px', display: 'grid', gap: '7px', fontSize: '13.5px', lineHeight: 1.45 }}>
                <li><strong>Pickup Orders Queue:</strong> Advance statuses, test unpaid-order prep blocking, issue sample refunds, and export CSV/Excel reports.</li>
                <li><strong>Table Reservations:</strong> Manage Blush House &amp; Greenhouse bookings, edit table inventory, weekly reservation hours, last-seating cutoff, and holiday blocks.</li>
                <li><strong>Menu &amp; Sold-Out Manager:</strong> Mark drinks sold out or adjust sample prices and preview changes live on <code>/menu</code> in this tab.</li>
                <li><strong>Sales, Email Previews &amp; Team RBAC:</strong> Watch revenue adjust on refunds, inspect rendered email previews, and compare all 5 staff roles.</li>
              </ul>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <button type="button" onClick={onExploreOwnerDemo} style={{ ...STAFF_PRIMARY_BTN, height: '46px', fontSize: '14.5px', fontWeight: 600, width: '100%' }}>
                Explore Owner Demo (as Sophia Bennett)
              </button>
              <p style={{ margin: 0, fontSize: '12px', opacity: 0.72, textAlign: 'center', lineHeight: 1.45 }}>
                Isolated to your browser tab · Auto-expires after 30 min idle · 1-click Reset · Zero Square calls, payments, or external emails.
              </p>
            </div>
          </section>
        </div>
      </div>
    </main>
  );
}
