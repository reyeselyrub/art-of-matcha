import { useState } from 'react';
import { assets, bgImage } from '../../assets';
import { SITE } from '../../config/site';
import { categoryName, EXTRAS, MILKS, findProduct, isDrink, type DrinkProduct, type Product } from '../../data/catalog';
import { defaultConfig, type DrinkConfig } from '../../domain/drinkConfig';
import { formatPrice } from '../../domain/money';
import { addToBasket } from '../../features/basket/addToBasket';
import { OptionGroups } from '../../features/customize/OptionGroups';
import { useDrinkConfig } from '../../features/customize/useDrinkConfig';
import { useBackLabel, useGoBack, useNavigate } from '../../router/Router';
import { paths } from '../../router/routes';
import { cartStore, updateLineConfig, type CartLine } from '../../store/cart';
import { liveProductAvailable, liveUnitPrice, useLiveMenu } from '../../store/menu';
import { openBasket, showToast } from '../../store/ui';
import { NotFoundPage } from '../NotFoundPage';
import s from './ProductPage.module.css';

/**
 * Product page = the customization page. Shows the product photograph, description and price;
 * drinks get milk / sweetness / topping options with a live total. With `?edit=<lineKey>`
 * it edits an item already in the basket instead of adding a new one.
 */
export function ProductPage({ id, editKey }: { id: string; editKey: string | null }) {
  const product = findProduct(id);
  if (!product) return <NotFoundPage />;
  const editing = editKey ? cartStore.get().lines.find((l) => l.key === editKey && l.pid === id) ?? null : null;
  return <ProductView product={product} editing={editing} />;
}

function ProductView({ product, editing }: { product: Product; editing: CartLine | null }) {
  const navigate = useNavigate();
  const goBack = useGoBack();
  const backLabel = useBackLabel();
  const liveMenu = useLiveMenu();
  const [qty, setQty] = useState(editing?.qty ?? 1);
  const drink: DrinkProduct | null = isDrink(product) ? product : null;
  // pastries have no options; the config is simply unused for them
  const api = useDrinkConfig((): DrinkConfig => editing?.config ?? (drink ? defaultConfig(drink) : { pid: product.id, milk: 'whole', sweet: 'Regular', extras: {} }));
  const unit = liveUnitPrice(product, drink ? api.config : null, MILKS, EXTRAS, liveMenu);
  const available = liveProductAvailable(product.id, liveMenu);
  const photo = assets.productPhoto(product.id);
  const cat = categoryName(product.cat);

  const submit = (source: Element) => {
    if (editing && drink) {
      const key = updateLineConfig(editing.key, api.config, qty);
      showToast(`${product.name} updated`);
      goBack(paths.menu());
      if (key) {
        window.setTimeout(() => openBasket(key), 40);
      }
      return;
    }
    addToBasket(product.id, { config: drink ? api.config : null, qty, source });
  };

  return (
    <main className={s.main}>
      <div className={s.inner}>
        <nav className={s.breadcrumb} aria-label="Breadcrumb">
          <button type="button" className={s.crumbLink} onClick={() => goBack(paths.menu())}>
            ← Back to {backLabel}
          </button>
          <span aria-hidden="true">·</span>
          <button type="button" className={s.crumbLink} onClick={() => navigate(paths.menu())}>Menu</button>
          <span aria-hidden="true">/</span>
          <span>{cat}</span>
        </nav>
        <div className={s.layout}>
          <div className={s.mediaCol}>
            <div className={s.media} style={{ backgroundColor: product.tint }}>
              <span className={s.photo} role="img" aria-label={product.name} style={{ backgroundImage: bgImage(photo) }} />
              {!photo && <span className={s.imgLabel}>{drink ? 'product shot' : 'pastry shot'} · {product.name.toLowerCase()}</span>}
            </div>
          </div>
          <div className={s.details}>
            <div className={s.meta}>
              <span className={s.cat}>{cat}</span>
              {product.badge && <span className={s.badge}>{product.badge}</span>}
            </div>
            <h1 className={s.title}>{product.name}</h1>
            <p className={s.desc}>{product.desc}</p>
            {product.flavor && <p className={s.flavor}>{product.flavor}</p>}
            {drink && (
              <div className={s.options}>
                <OptionGroups product={drink} api={api} surface="page" />
              </div>
            )}
            <div className={s.buyBar}>
              <div className={s.qty} role="group" aria-label="Quantity">
                <button className={s.qtyBtn} onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="Decrease quantity">−</button>
                <span className={s.qtyValue} aria-live="polite">{qty}</span>
                <button className={s.qtyBtn} onClick={() => setQty((q) => Math.min(SITE.maxQtyPerLine, q + 1))} aria-label="Increase quantity">+</button>
              </div>
              <button
                className={s.addBtn}
                disabled={!available && !editing}
                aria-disabled={!available && !editing}
                style={!available && !editing ? { opacity: 0.55, cursor: 'not-allowed' } : undefined}
                onClick={(e) => {
                  if (available || editing) submit(e.currentTarget);
                }}
              >
                <span>{!available && !editing ? 'Currently Sold Out' : editing ? 'Update Basket' : 'Add to Basket'}</span>
                <span aria-live="polite">{formatPrice(unit * qty)}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
