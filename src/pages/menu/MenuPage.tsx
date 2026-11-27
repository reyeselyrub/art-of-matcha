import { assets } from '../../assets';
import { CATEGORIES, PRODUCTS, isDrink, productsIn, type CategoryId, type Product } from '../../data/catalog';
import { formatPrice } from '../../domain/money';
import { addToBasket } from '../../features/basket/addToBasket';
import { startProductDrag, wasDragging } from '../../features/basket/productDrag';
import { useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { useProductAvailable, useProductPrice } from '../../store/menu';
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
          <button
            type="button"
            className={`${s.filter} ${s.builderFilter}`}
            onClick={() => navigate(paths.home('build'))}
          >
            Make It Yours →
          </button>
        </div>

        <section className={s.builderCallout} aria-labelledby="menu-make-it-yours-h">
          <div className={s.builderCopy}>
            <p className={s.builderEyebrow}>Make It Yours</p>
            <h2 className={s.builderTitle} id="menu-make-it-yours-h">
              Your Matcha. <em className={s.accent}>Your Rules.</em>
            </h2>
            <p className={s.builderText}>
              Pick any base drink, choose your milk, sweetness, cold foam, and extra matcha with a live cup preview.
            </p>
          </div>
          <button
            type="button"
            className={s.builderCta}
            onClick={() => navigate(paths.home('build'))}
          >
            Customize Your Cup
          </button>
        </section>
        {groups.map((g) => (
          <section key={g.id} className={s.group} aria-label={g.name}>
            <div className={s.groupIntroCol}>
              <div className={s.groupIntro}>
                <span className={s.groupNo}>0{CATEGORIES.indexOf(g) + 1}</span>
                <h2 className={s.groupName}>{g.name}</h2>
                <p className={s.groupBlurb}>{g.blurb}</p>
              </div>
            </div>
            {productsIn(g.id).map((p, idx) => (
              <MenuCard key={p.id} product={p} eager={g.id === groups[0]?.id && idx < 2} />
            ))}
          </section>
        ))}
      </div>
    </main>
  );
}

function MenuCard({ product: p, eager = false }: { product: Product; eager?: boolean }) {
  const navigate = useNavigate();
  const price = useProductPrice(p);
  const available = useProductAvailable(p.id);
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
          {photo && (
            <img
              className={s.photo}
              src={photo}
              alt=""
              aria-hidden="true"
              loading={eager ? 'eager' : 'lazy'}
              decoding="async"
              draggable={false}
              style={{ width: '100%', height: '100%', objectFit: 'cover', objectPosition: assets.productPosition(p.id), display: 'block', pointerEvents: 'none' }}
            />
          )}
          {p.badge && <span className={s.badge} aria-hidden="true">{p.badge}</span>}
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
        <span className={s.price}>{formatPrice(price)}</span>
      </div>
      <p className={s.desc}>{p.desc}</p>
      <div className={s.actions}>
        {isDrink(p) && <button className={s.outlineBtn} onClick={() => navigate(paths.product(p.id))}>Customize</button>}
        <button
          className={s.primaryBtn}
          disabled={!available}
          aria-disabled={!available}
          style={!available ? { opacity: 0.52, cursor: 'not-allowed' } : undefined}
          onClick={(e) => {
            if (available) addToBasket(p.id, { source: e.currentTarget });
          }}
        >
          {available ? 'Add to Basket' : 'Sold Out'}
        </button>
      </div>
    </article>
  );
}
