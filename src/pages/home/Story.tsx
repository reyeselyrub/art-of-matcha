import { assets } from '../../assets';
import s from './Story.module.css';

/** "A Little Green Magic." — brand story with revealing, parallax image collage. */
export function Story() {
  const interior = assets.storyPhoto('interior');
  const whisk = assets.storyPhoto('whisk');
  return (
    <section className={s.story} id="story" aria-labelledby="story-h">
      <div className={s.inner}>
        <div className={s.collage}>
          <div className={s.imgLarge} data-reveal="">
            <div className={s.imgLargeFill} data-parallax="0.06">
              {interior && (
                <img
                  src={interior}
                  alt=""
                  aria-hidden="true"
                  loading="lazy"
                  decoding="async"
                  style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: assets.storyPosition('interior'), display: 'block' }}
                />
              )}
            </div>
            {!interior && <span className={s.imgLabel}>café interior · morning light</span>}
          </div>
          <div className={s.imgSmall} data-reveal="">
            <div className={s.imgSmallFill} data-parallax="-0.05">
              {whisk && (
                <img
                  src={whisk}
                  alt=""
                  aria-hidden="true"
                  loading="lazy"
                  decoding="async"
                  style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: assets.storyPosition('whisk'), display: 'block' }}
                />
              )}
            </div>
            {!whisk && <span className={s.imgLabel2}>whisk · close-up</span>}
          </div>
          <p className={s.note} aria-hidden="true">since the first whisk</p>
        </div>
        <div className={s.copy}>
          <p className={s.eyebrow}>Our Story</p>
          <h2 className={s.title} id="story-h">A Little <em className={s.accent}>Green</em> Magic.</h2>
          <div className={s.body}>
            <p className={s.lead}>At Art of Matcha, we believe your daily drink should feel like a little celebration.</p>
            <p className={s.para}>Born from a love of slow mornings, beautiful flavors, and the perfect shade of green, our café brings a playful twist to the timeless ritual of matcha.</p>
            <p className={s.para2}>We whisk, pour, and create every drink with intention, combining carefully selected matcha with creamy milk, dreamy cold foams, and unexpected flavors.</p>
            <p className={s.para3}>Because life is too short for boring drinks.</p>
          </div>
          <p className={s.signoff}>Made with love. Whisked to perfection.</p>
        </div>
      </div>
    </section>
  );
}
