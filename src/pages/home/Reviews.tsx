import { useState } from 'react';
import { REVIEWS } from '../../data/content';
import s from './Reviews.module.css';

/** "Love at First Sip." — sample testimonial carousel. */
export function Reviews() {
  const [i, setI] = useState(0);
  const n = REVIEWS.length;
  return (
    <section className={s.reviews} aria-labelledby="rev-h">
      <div className={s.inner}>
        <h2 className={s.title} id="rev-h">Love at First Sip.</h2>
        <figure className={s.figure}>
          {/* key re-mounts the quote so its entrance animation replays */}
          <blockquote className={s.quote} key={i}>“{REVIEWS[i]}”</blockquote>
          <figcaption className={s.caption}>Sample guest · placeholder testimonial</figcaption>
        </figure>
        <div className={s.controls}>
          <button className={s.arrow} onClick={() => setI((i + n - 1) % n)} aria-label="Previous testimonial">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M19 12H5M11 6l-6 6 6 6" /></svg>
          </button>
          <span className={s.count}>{`0${i + 1} / 0${n}`}</span>
          <button className={s.arrow} onClick={() => setI((i + 1) % n)} aria-label="Next testimonial">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
          </button>
        </div>
        <p className={s.disclaimer}>Fictional sample content for this portfolio demo. Not verified customer reviews.</p>
      </div>
    </section>
  );
}
