import { useRef } from 'react';
import { assets, bgImage } from '../../assets';
import { productsIn } from '../../data/catalog';
import { formatPrice } from '../../domain/money';
import { addToBasket } from '../../features/basket/addToBasket';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import s from './Signature.module.css';

/** "Whisked Into Wonderland." — horizontal carousel of the Cloud Collection. */
export function Signature() {
  const navigate = useNavigate();
  const trackRef = useRef<HTMLDivElement>(null);
  const scroll = (dir: 1 | -1) => {
    const el = trackRef.current;
    el?.scrollBy({ left: dir * el.clientWidth * 0.6, behavior: 'smooth' });
  };

  return (
    <section className={s.signature} id="signature" aria-labelledby="sig-h">
      <div className={s.head}>
        <h2 className={s.title} id="sig-h">Whisked Into <em className={s.accent}>Wonderland.</em></h2>
        <div className={s.intro}>
          <p className={s.lede}>Meet the drinks that make ordinary days a little sweeter.</p>
          <div className={s.controls}>
            <button className={s.arrow} onClick={() => scroll(-1)} aria-label="Previous drinks">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M19 12H5M11 6l-6 6 6 6" /></svg>
            </button>
            <button className={s.arrow} onClick={() => scroll(1)} aria-label="Next drinks">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M5 12h14M13 6l6 6-6 6" /></svg>
            </button>
            <button className={s.textLink} onClick={() => navigate(paths.menu())}>See the full menu</button>
          </div>
        </div>
      </div>
      <div className={`${s.track} aom-noscrollbar`} ref={trackRef}>
        {productsIn('cloud').map((p, i) => {
          const photo = assets.productPhoto(p.id, 'card');
          return (
            <article key={p.id} className={s.card}>
              <button className={s.cardButton} onClick={() => navigate(paths.product(p.id))} aria-label={`View ${p.name}`} style={{ backgroundColor: p.tint }}>
                <span className={s.photo} aria-hidden="true" style={{ backgroundImage: bgImage(photo) }} />
                {p.badge && <span className={s.badge}>{p.badge}</span>}
                <span className={s.no}>No. 0{i + 1}</span>
                {!photo && <span className={s.label}>product shot · {p.name.toLowerCase()}</span>}
              </button>
              <div className={s.cardHead}>
                <h3 className={s.name}>{p.name}</h3>
                <span className={s.price}>{formatPrice(p.price)}</span>
              </div>
              <p className={s.desc}>{p.desc}</p>
              <p className={s.flavor}>{p.flavor}</p>
              <div className={s.actions}>
                <button className={s.outlineBtn} onClick={() => navigate(paths.product(p.id))}>Customize</button>
                <button className={s.primaryBtn} onClick={(e) => addToBasket(p.id, { source: e.currentTarget })}>Add to Basket</button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
