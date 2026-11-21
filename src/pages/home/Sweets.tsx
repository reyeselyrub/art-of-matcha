import { assets, bgImage } from '../../assets';
import { productsIn } from '../../data/catalog';
import { formatPrice } from '../../domain/money';
import { addToBasket } from '../../features/basket/addToBasket';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import s from './Sweets.module.css';

/** "A Little Something Sweet." — staggered pastry grid. */
export function Sweets() {
  const navigate = useNavigate();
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
                  <span className={s.photo} aria-hidden="true" style={{ backgroundImage: bgImage(photo) }} />
                  <span className={s.no}>No. 0{i + 1}</span>
                  {!photo && <span className={s.label}>pastry shot · {p.name.toLowerCase()}</span>}
                </button>
                <div className={s.cardHead}>
                  <h3 className={s.name}>{p.name}</h3>
                  <span className={s.price}>{formatPrice(p.price)}</span>
                </div>
                <p className={s.desc}>{p.desc}</p>
                <button className={s.primaryBtn} onClick={(e) => addToBasket(p.id, { source: e.currentTarget })}>Add to Basket</button>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
