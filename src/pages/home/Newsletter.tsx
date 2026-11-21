import { useState, type FormEvent } from 'react';
import { isEmail } from '../../domain/validation';
import s from './Newsletter.module.css';

type Status = 'idle' | 'loading' | 'success' | 'error';

/** "A Little Matcha in Your Inbox." — demo newsletter form (nothing is stored or sent). */
export function Newsletter() {
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [msg, setMsg] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (status === 'loading') return;
    const v = email.trim();
    if (!v) return fail('Please enter your email address.');
    if (!isEmail(v)) return fail("That email doesn't look quite right. Try name@example.com.");
    setStatus('loading');
    setMsg('');
    setTimeout(() => {
      setEmail('');
      setStatus('success');
      setMsg("You're in. (Demo mode: your email wasn't stored or sent anywhere.)");
    }, 800);
  };
  const fail = (m: string) => {
    setStatus('error');
    setMsg(m);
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
            <button className={s.submit} type="submit">{status === 'loading' ? 'Adding you…' : 'Count Me In!'}</button>
          </div>
          <p className={s.msg} id="nl-msg" role="status" style={{ color: status === 'error' ? '#A3434F' : '#34472C' }}>{msg}</p>
          <p className={s.fine}>
            No spam. Just sweet things. <span className={s.mono}>demo mode</span>
          </p>
        </form>
      </div>
    </section>
  );
}
