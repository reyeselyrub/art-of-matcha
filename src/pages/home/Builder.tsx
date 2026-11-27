import { DRINKS, EXTRAS, MILKS, findProduct, isDrink, type DrinkProduct } from '../../data/catalog';
import { optionsLabel } from '../../domain/drinkConfig';
import { formatPrice } from '../../domain/money';
import { addToBasket } from '../../features/basket/addToBasket';
import { CupPreview } from '../../features/customize/CupPreview';
import { OptionGroups } from '../../features/customize/OptionGroups';
import { useDrinkConfig } from '../../features/customize/useDrinkConfig';
import { liveUnitPrice, useLiveMenu } from '../../store/menu';
import s from './Builder.module.css';

/**
 * "Your Matcha. Your Rules." — the home-page drink builder with live preview.
 * Independent from the product customization page (each keeps its own choices).
 */
export function Builder() {
  const liveMenu = useLiveMenu();
  const api = useDrinkConfig(DRINKS[0]);
  const found = findProduct(api.config.pid);
  const product: DrinkProduct = found && isDrink(found) ? found : DRINKS[0];
  const total = liveUnitPrice(product, api.config, MILKS, EXTRAS, liveMenu);
  const c = api.config;
  const isDefault = c.milk === product.baseMilk && c.sweet === 'Regular' && !Object.values(c.extras).some(Boolean);

  return (
    <section className={s.build} id="build" aria-labelledby="build-h">
      <div className={s.inner}>
        <div className={s.head}>
          <h2 className={s.title} id="build-h">Your Matcha. <em className={s.accent}>Your Rules.</em></h2>
          <p className={s.lede}>A little extra foam? Oat milk? More matcha? Make it exactly how you love it.</p>
        </div>
        <div className={s.grid}>
          <div className={s.previewCard}>
            <button
              type="button"
              className={s.reset}
              onClick={() => api.reset(product)}
              disabled={isDefault}
              aria-label={`Reset ${product.name} to its recipe`}
              title="Back to the recipe: default milk, regular sweetness, no extras"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 12a8 8 0 1 0 2.4-5.7" />
                <path d="M4 4v4.5h4.5" />
              </svg>
              Reset
            </button>
            <CupPreview product={product} config={api.config} />
            <p className={s.previewNote}>live preview · illustrative</p>
            <div className={s.summary}>
              <p className={s.summaryName}>{product.name}</p>
              <p className={s.summaryOpts}>{optionsLabel(product, api.config)}</p>
              <div className={s.summaryFoot}>
                <span className={s.total} aria-live="polite">{formatPrice(total)}</span>
                <button className={s.primaryBtn} onClick={(e) => addToBasket(product.id, { config: api.config, source: e.currentTarget })}>Add to Basket</button>
              </div>
            </div>
          </div>
          <div className={s.controls}>
            <fieldset className={s.group}>
              <legend className={s.legend}>Start with</legend>
              <div className={s.chips}>
                {DRINKS.map((d) => {
                  const sel = d.id === product.id;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      className={s.chip}
                      onClick={() => api.reset(d)}
                      aria-pressed={sel}
                      style={{ border: `1px solid ${sel ? '#34472C' : 'rgba(48,43,40,.25)'}`, background: sel ? '#34472C' : 'transparent', color: sel ? '#FFF9F1' : '#302B28' }}
                    >
                      {d.name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
            <OptionGroups product={product} api={api} surface="builder" />
          </div>
        </div>
      </div>
    </section>
  );
}
