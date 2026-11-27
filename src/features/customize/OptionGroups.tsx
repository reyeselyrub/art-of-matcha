import { EXTRAS, MILKS, SWEETNESS, type DrinkProduct } from '../../data/catalog';
import { formatPrice } from '../../domain/money';
import { liveExtraPrice, liveMilkPrice, useLiveMenu } from '../../store/menu';
import s from './OptionGroups.module.css';
import type { DrinkConfigApi } from './useDrinkConfig';

interface Option {
  key: string;
  name: string;
  sub: string;
  selected: boolean;
  included?: boolean;
  onClick: () => void;
}

interface Props {
  product: DrinkProduct;
  api: Pick<DrinkConfigApi, 'config' | 'setMilk' | 'setSweet' | 'toggleExtra'>;
  /** background of unselected options: translucent on the green builder, solid cream on the product page */
  surface: 'builder' | 'page';
}

/** Milk / Sweetness / Extras pickers — the same rules and copy everywhere a drink is customized. */
export function OptionGroups({ product, api, surface }: Props) {
  const liveMenu = useLiveMenu();
  const { config, setMilk, setSweet, toggleExtra } = api;
  const groups: { label: string; hint: string; options: Option[] }[] = [
    {
      label: 'Milk',
      hint: 'Whole milk is always free. Plant milks are +$0.75.',
      options: MILKS.map((m) => {
        const milkCost = liveMilkPrice(product.id, m.id, product.baseMilk, m.price, liveMenu);
        return {
          key: m.id,
          name: m.name,
          sub: m.id === product.baseMilk ? 'In the recipe' : milkCost ? '+' + formatPrice(milkCost) : 'Free',
          selected: config.milk === m.id,
          onClick: () => setMilk(m.id),
        };
      }),
    },
    {
      label: 'Sweetness',
      hint: 'Regular is how we make it.',
      options: SWEETNESS.map((sw) => ({
        key: sw,
        name: sw,
        sub: sw === 'Regular' ? 'House standard' : 'No charge',
        selected: config.sweet === sw,
        onClick: () => setSweet(sw),
      })),
    },
    {
      label: 'Extras',
      hint: product.includes.length
        ? 'Toppings already in this recipe are included in the price. Selecting one adds an extra portion.'
        : 'Add as many as you like.',
      options: EXTRAS.map((e) => {
        const included = product.includes.includes(e.id);
        const on = !!config.extras[e.id];
        const extraCost = liveExtraPrice(e.id, e.price, liveMenu);
        return {
          key: e.id,
          name: e.name,
          sub: included ? (on ? 'Included + extra portion, +' + formatPrice(extraCost) : 'Included · tap for extra +' + formatPrice(extraCost)) : '+' + formatPrice(extraCost),
          selected: on,
          included,
          onClick: () => toggleExtra(e.id),
        };
      }),
    },
  ];

  const idle = surface === 'page' ? '#FFF9F1' : 'rgba(255,249,241,.75)';
  return (
    <>
      {groups.map((g) => (
        <fieldset key={g.label} className={s.group}>
          <legend className={s.legend}>{g.label}</legend>
          <p className={s.hint}>{g.hint}</p>
          <div className={s.options}>
            {g.options.map((o) => (
              <button
                key={o.key}
                type="button"
                className={s.option}
                onClick={o.onClick}
                aria-pressed={o.selected}
                style={{
                  border: `1px solid ${o.selected ? '#34472C' : o.included ? '#718C45' : 'rgba(48,43,40,.2)'}`,
                  background: o.selected ? '#34472C' : o.included ? '#EEF2E2' : idle,
                  color: o.selected ? '#FFF9F1' : '#302B28',
                }}
              >
                <span className={s.optionName}>{o.name}</span>
                <span className={s.optionSub}>{o.sub}</span>
              </button>
            ))}
          </div>
        </fieldset>
      ))}
    </>
  );
}
