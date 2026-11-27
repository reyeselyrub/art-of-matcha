import { assets } from '../../assets';
import { productsIn } from '../../data/catalog';
import { formatPrice } from '../../domain/money';
import { addToBasket } from '../../features/basket/addToBasket';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { liveProductAvailable, liveProductPrice, useLiveMenu } from '../../store/menu';
import s from './Sweets.module.css';

/** "A Little Something Sweet." — staggered pastry grid. */
export function Sweets() {
  const navigate = useNavigate();
  const liveMenu = useLiveMenu();
  return (
    <section className={s.sweets} id="sweets" aria-labelledby="sweets-h">
      <div className={s.inner}>
        <div className={s.head}>
          <h2 className={s.title} id="sweets-h">A Little Something <em className={s.accent}>Sweet.</em></h2>
          <div className={s.intro}>
            <p className={s.lede}>Because every matcha deserves a sweet little companion.</p>
            <button className={s.textLink} onClick={() => navigate(paths.menu('sweets'))}>All sweet little things</button>
          </div>
        </div>
        <div className={s.grid}>
          {productsIn('sweets').map((p, i) => {
            const photo = assets.productPhoto(p.id, 'card');
            return (
              <article key={p.id} className={s.card}>
                <button className={s.cardButton} onClick={() => navigate(paths.product(p.id))} aria-label={`View ${p.name}`} style={{ backgroundColor: p.tint }}>
                  {photo && (
                    <img
                      className={s.photo}
                      src={photo}
                      alt=""
                      aria-hidden="true"
                      loading="lazy"
                      decoding="async"
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                  )}
                  <span className={s.no} aria-hidden="true">No. 0{i + 1}</span>
                  {!photo && <span className={s.label}>pastry shot · {p.name.toLowerCase()}</span>}
                </button>
                <div className={s.cardHead}>
                  <h3 className={s.name}>{p.name}</h3>
                  <span className={s.price}>{formatPrice(liveProductPrice(p, liveMenu))}</span>
                </div>
                <p className={s.desc}>{p.desc}</p>
                <button
                  className={s.primaryBtn}
                  disabled={!liveProductAvailable(p.id, liveMenu)}
                  style={!liveProductAvailable(p.id, liveMenu) ? { opacity: 0.52, cursor: 'not-allowed' } : undefined}
                  onClick={(e) => {
                    if (liveProductAvailable(p.id, liveMenu)) addToBasket(p.id, { source: e.currentTarget });
                  }}
                >
                  {liveProductAvailable(p.id, liveMenu) ? 'Add to Basket' : 'Sold Out'}
                </button>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
