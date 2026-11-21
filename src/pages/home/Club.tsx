import { useState, type FormEvent } from 'react';
import { REWARDS } from '../../data/content';
import { isEmail } from '../../domain/validation';
import s from './Club.module.css';

type Status = 'idle' | 'loading' | 'success' | 'error';

/** "The Matcha Club" — demo sign-up (nothing is stored or sent). */
export function Club() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>('idle');
  const [msg, setMsg] = useState('');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (status === 'loading') return;
    if (!name.trim()) return fail('Please add your first name.');
    if (!isEmail(email)) return fail('Please enter a valid email address.');
    setStatus('loading');
    setMsg('');
    const first = name.trim();
    setTimeout(() => {
      setName('');
      setEmail('');
      setStatus('success');
      setMsg(`Welcome to the Club, ${first}. This is a demo, so no account was created.`);
    }, 800);
  };
  const fail = (m: string) => {
    setStatus('error');
    setMsg(m);
  };

  return (
    <section className={s.club} id="club" aria-labelledby="club-h">
      <div className={s.inner}>
        <div>
          <p className={s.eyebrow}>The Matcha Club</p>
          <h2 className={s.title} id="club-h">Good Things Come to Those Who <em className={s.accent}>Whisk.</em></h2>
          <form className={s.form} onSubmit={submit} noValidate>
            <label className={s.field}>
              First name <input className={s.input} value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" />
            </label>
            <label className={s.field}>
              Email <input className={s.input} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
            </label>
            <div className={s.submitRow}>
              <button className={s.submit} type="submit">{status === 'loading' ? 'Joining…' : 'Join the Club'}</button>
              <span className={s.demoNote}>Demo mode · no account is created, nothing is sent.</span>
            </div>
            {msg && (
              <p className={s.msg} role="status" style={{ color: status === 'error' ? '#F5DDDE' : '#DDE5C9' }}>{msg}</p>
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
