import { assets, bgImage } from '../../assets';
import { CATEGORIES, PRODUCTS, isDrink, productsIn, type CategoryId, type Product } from '../../data/catalog';
import { formatPrice } from '../../domain/money';
import { addToBasket } from '../../features/basket/addToBasket';
import { startProductDrag, wasDragging } from '../../features/basket/productDrag';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import s from './MenuPage.module.css';

/**
 * Full menu with category filters. Realistic photography on the cards; drag a card
 * (or its "Drag" handle) into the illustrated basket docked at the bottom centre.
 */
export function MenuPage({ category }: { category: CategoryId | 'all' }) {
  const navigate = useNavigate();
  const filters: { id: CategoryId | 'all'; name: string; n: number }[] = [
    { id: 'all', name: 'All', n: PRODUCTS.length },
    ...CATEGORIES.map((c) => ({ id: c.id, name: c.name, n: productsIn(c.id).length })),
  ];
  const groups = CATEGORIES.filter((c) => category === 'all' || category === c.id);

  return (
    <main className={s.main}>
      <div className={s.inner}>
        <div className={s.head}>
          <h1 className={s.title}>Our <em className={s.accent}>Menu.</em></h1>
          <p className={s.script}>drag your favorites into the basket below</p>
        </div>
        <div className={`${s.filters} aom-noscrollbar`} role="toolbar" aria-label="Filter by category">
          {filters.map((f) => {
            const sel = category === f.id;
            return (
              <button
                key={f.id}
                className={s.filter}
                onClick={() => navigate(paths.menu(f.id), { replace: true, scroll: false })}
                aria-pressed={sel}
                style={{ border: `1px solid ${sel ? '#34472C' : 'rgba(48,43,40,.25)'}`, background: sel ? '#34472C' : 'transparent', color: sel ? '#FFF9F1' : '#302B28' }}
              >
                {f.name} <span className={s.count}>{f.n}</span>
              </button>
            );
          })}
        </div>
        {groups.map((g) => (
          <section key={g.id} className={s.group} aria-label={g.name}>
            <div className={s.groupIntroCol}>
              <div className={s.groupIntro}>
                <span className={s.groupNo}>0{CATEGORIES.indexOf(g) + 1}</span>
                <h2 className={s.groupName}>{g.name}</h2>
                <p className={s.groupBlurb}>{g.blurb}</p>
              </div>
            </div>
            {productsIn(g.id).map((p) => (
              <MenuCard key={p.id} product={p} />
            ))}
          </section>
        ))}
      </div>
    </main>
  );
}

function MenuCard({ product: p }: { product: Product }) {
  const navigate = useNavigate();
  const photo = assets.productPhoto(p.id, 'card');
  const open = () => {
    if (!wasDragging()) navigate(paths.product(p.id));
  };
  return (
    <article className={s.card}>
      <div className={s.media}>
        <button
          className={s.photoBtn}
          onClick={open}
          onPointerDown={(e) => startProductDrag(e, p.id, 'img')}
          draggable="false"
          aria-label={`View ${p.name}`}
          style={{ backgroundColor: p.tint }}
        >
          <span className={s.photo} aria-hidden="true" style={{ backgroundImage: bgImage(photo), backgroundPosition: assets.productPosition(p.id) }} />
          {p.badge && <span className={s.badge}>{p.badge}</span>}
          {!photo && <span className={s.imgLabel}>{isDrink(p) ? 'product shot' : 'pastry shot'} · {p.name.toLowerCase()}</span>}
        </button>
        <button
          className={s.dragHandle}
          onPointerDown={(e) => startProductDrag(e, p.id, 'handle')}
          onClick={(e) => {
            if (!wasDragging()) addToBasket(p.id, { source: e.currentTarget });
          }}
          aria-label={`Drag ${p.name} into the basket, or press to add one`}
          title="Drag into your basket"
        >
          <span className={s.dots} aria-hidden="true">
            {Array.from({ length: 6 }, (_, i) => <span key={i} className={s.dot} />)}
          </span>
          Drag
        </button>
      </div>
      <div className={s.cardHead}>
        <h3 className={s.name}>{p.name}</h3>
        <span className={s.price}>{formatPrice(p.price)}</span>
      </div>
      <p className={s.desc}>{p.desc}</p>
      <div className={s.actions}>
        {isDrink(p) && <button className={s.outlineBtn} onClick={() => navigate(paths.product(p.id))}>Customize</button>}
        <button className={s.primaryBtn} onClick={(e) => addToBasket(p.id, { source: e.currentTarget })}>Add to Basket</button>
      </div>
    </article>
  );
}
