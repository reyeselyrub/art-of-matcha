import { useState, type FormEvent } from 'react';
import { isEmail } from '../../domain/validation';
import { ClubApiError, subscribeToClubApi } from '../../services/clubService';
import s from './Newsletter.module.css';

type Status = 'idle' | 'loading' | 'success' | 'error';

const HONEYPOT_STYLE = {
  position: 'absolute',
  left: '-9999px',
  width: '1px',
  height: '1px',
  opacity: 0,
  pointerEvents: 'none',
} as const;

const CONSENT_STYLE = {
  display: 'flex',
  alignItems: 'flex-start',
  gap: '10px',
  fontSize: '13px',
  lineHeight: 1.5,
  color: 'rgba(48,43,40,0.85)',
  cursor: 'pointer',
} as const;

/** "A Little Matcha in Your Inbox." — connected to POST /api/club/subscribe with explicit consent. */
export function Newsletter() {
  const [email, setEmail] = useState('');
  const [consent, setConsent] = useState(false);
  const [website, setWebsite] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [msg, setMsg] = useState('');

  const fail = (m: string) => {
    setStatus('error');
    setMsg(m);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (status === 'loading') return;
    const v = email.trim();
    if (!v) return fail('Please enter your email address.');
    if (!isEmail(v)) return fail("That email doesn't look quite right. Try name@example.com.");
    if (!consent) {
      return fail('Please check the consent box to receive promotional emails from Art of Matcha.');
    }

    setStatus('loading');
    setMsg('');
    try {
      const result = await subscribeToClubApi({
        email: v,
        consent: true,
        source: 'newsletter',
        ...(website ? { website } : {}),
      });
      setEmail('');
      setConsent(false);
      setWebsite('');
      setStatus('success');
      setMsg(result.message);
    } catch (err) {
      if (err instanceof ClubApiError) {
        fail(err.message);
      } else {
        fail('Could not complete your signup right now. Please try again.');
      }
    }
  };

  return (
    <section className={s.newsletter} aria-labelledby="nl-h">
      <div className={s.inner}>
        <h2 className={s.title} id="nl-h">A Little Matcha in Your <em className={s.accent}>Inbox.</em></h2>
        <form className={s.form} onSubmit={submit} noValidate>
          <p className={s.lede}>Sweet surprises, new flavors, and little moments of matcha magic, delivered straight to your inbox.</p>
          <label className={s.srOnly} htmlFor="nl-email">Email address</label>
          <div className={s.field}>
            <input
              className={s.input}
              id="nl-email"
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                if (status === 'error') setStatus('idle');
              }}
              placeholder="Your email address"
              autoComplete="email"
              aria-invalid={status === 'error'}
              aria-describedby="nl-msg"
            />
            <button className={s.submit} type="submit" disabled={status === 'loading'}>
              {status === 'loading' ? 'Adding you…' : 'Count Me In!'}
            </button>
          </div>
          {/* Hidden honeypot field for bot protection — readOnly until focused + non-autofillable token eliminates browser/password-manager false positives */}
          <div style={HONEYPOT_STYLE} aria-hidden="true">
            <input
              type="text"
              name="aom_nl_hp_note"
              value={website}
              onChange={(e) => setWebsite(e.target.value)}
              readOnly
              onFocus={(e) => {
                e.currentTarget.readOnly = false;
              }}
              tabIndex={-1}
              autoComplete="nope"
              data-1p-ignore="true"
              data-lpignore="true"
              data-bwignore="true"
              data-form-type="other"
              aria-hidden="true"
            />
          </div>
          <label style={CONSENT_STYLE}>
            <input
              type="checkbox"
              checked={consent}
              onChange={(e) => {
                setConsent(e.target.checked);
                if (status === 'error') setStatus('idle');
              }}
              style={{ marginTop: '2px', width: '15px', height: '15px', flexShrink: 0, accentColor: 'var(--aom-matcha)' }}
            />
            <span>
              Yes, email me Art of Matcha seasonal flavors and promotional offers. Unsubscribe anytime.
            </span>
          </label>
          <p
            className={s.msg}
            id="nl-msg"
            role={status === 'error' ? 'alert' : 'status'}
            aria-live="polite"
            style={{ color: status === 'error' ? '#A3434F' : '#34472C' }}
          >
            {msg}
          </p>
          <p className={s.fine}>
            No spam. Just sweet things. Unsubscribe anytime.
          </p>
        </form>
      </div>
    </section>
  );
}
