import { useState, type FormEvent } from 'react';
import { REWARDS } from '../../data/content';
import { isEmail } from '../../domain/validation';
import { ClubApiError, subscribeToClubApi } from '../../services/clubService';
import s from './Club.module.css';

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
  fontSize: '13.5px',
  lineHeight: 1.5,
  color: 'rgba(255,249,241,0.9)',
  cursor: 'pointer',
} as const;

/** "The Matcha Club" — connected to POST /api/club/subscribe with explicit consent & welcome email. */
export function Club() {
  const [name, setName] = useState('');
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
    const trimmedEmail = email.trim();
    if (!isEmail(trimmedEmail)) return fail('Please enter a valid email address.');
    if (!consent) {
      return fail('Please check the consent box to receive promotional emails from Art of Matcha.');
    }

    setStatus('loading');
    setMsg('');

    try {
      const result = await subscribeToClubApi({
        email: trimmedEmail,
        ...(name.trim() ? { firstName: name.trim() } : {}),
        consent: true,
        source: 'club',
        ...(website ? { website } : {}),
      });
      setName('');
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
    <section className={s.club} id="club" aria-labelledby="club-h">
      <div className={s.inner}>
        <div>
          <p className={s.eyebrow}>The Matcha Club</p>
          <h2 className={s.title} id="club-h">Good Things Come to Those Who <em className={s.accent}>Whisk.</em></h2>
          <form className={s.form} onSubmit={submit} noValidate>
            <label className={s.field}>
              First name
              <input
                className={s.input}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="given-name"
                placeholder="Optional"
                maxLength={60}
              />
            </label>
            <label className={s.field}>
              Email
              <input
                className={s.input}
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (status === 'error') setStatus('idle');
                }}
                autoComplete="email"
                required
                aria-invalid={status === 'error'}
                aria-describedby={msg ? 'club-msg' : undefined}
              />
            </label>
            {/* Hidden honeypot field for bot protection — readOnly until focused + non-autofillable token eliminates browser/password-manager false positives */}
            <div style={HONEYPOT_STYLE} aria-hidden="true">
              <input
                type="text"
                name="aom_club_hp_note"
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
                style={{ marginTop: '3px', width: '16px', height: '16px', flexShrink: 0, accentColor: 'var(--aom-pink)' }}
              />
              <span>
                Yes, send me seasonal drops, perks, and promotional emails from Art of Matcha. You can unsubscribe anytime.
              </span>
            </label>
            <div className={s.submitRow}>
              <button className={s.submit} type="submit" disabled={status === 'loading'}>
                {status === 'loading' ? 'Joining…' : 'Join the Club'}
              </button>
              <span className={s.demoNote}>Unsubscribe anytime · never shared.</span>
            </div>
            {msg && (
              <p
                id="club-msg"
                className={s.msg}
                role={status === 'error' ? 'alert' : 'status'}
                aria-live="polite"
                style={{ color: status === 'error' ? '#F5DDDE' : '#DDE5C9' }}
              >
                {msg}
              </p>
            )}
          </form>
        </div>
        <ol className={s.rewards}>
          {REWARDS.map((r) => (
            <li key={r.big} className={s.reward}>
              <span className={s.rewardBig}>{r.big}</span>
              <span className={s.rewardText}>{r.text}</span>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
