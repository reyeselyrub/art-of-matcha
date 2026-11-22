/**
 * Server-side basket pricing from the Square-backed menu. The browser's prices are never used:
 * the request carries only product ids, options and quantities (the same shape the basket
 * stores), and every amount here comes from Square.
 *
 * Tax and discounts are not applied here — Square calculates them when the order is created
 * (Phase 2B). The website's 8% figure is a display estimate only.
 */

import { findProduct, isDrink, SWEETNESS } from '../../src/data/catalog';
import { DEFAULT_VARIATION } from './proposal';
import type { CartQuote, MenuGroup, MenuGroupKind, MenuProduct, PublicMenu, QuoteIssue, QuoteLine, QuoteLineRequest } from './types';

export const QUOTE_LIMITS = { maxLines: 50, maxQty: 20 };

const groupOf = (p: MenuProduct, kind: MenuGroupKind): MenuGroup | undefined => p.groups.find((g) => g.kind === kind);

export function quoteCart(menu: PublicMenu, lines: QuoteLineRequest[]): CartQuote {
  const issues: QuoteIssue[] = [];
  const out: QuoteLine[] = [];

  if (lines.length > QUOTE_LIMITS.maxLines) {
    return { ok: false, currency: menu.currency, lines: [], subtotal: 0, issues: [{ line: -1, code: 'invalid_quantity', message: `A basket can have at most ${QUOTE_LIMITS.maxLines} lines.` }] };
  }

  lines.forEach((line, i) => {
    const issue = (code: QuoteIssue['code'], message: string) => issues.push({ line: i, pid: line?.pid, code, message });
    const site = typeof line?.pid === 'string' ? findProduct(line.pid) : undefined;
    const product = site && menu.products.find((p) => p.id === site.id);
    if (!site || !product) return issue('unknown_product', 'This product is not on the menu.');
    if (!Number.isInteger(line.qty) || line.qty < 1 || line.qty > QUOTE_LIMITS.maxQty)
      return issue('invalid_quantity', `Quantity must be a whole number from 1 to ${QUOTE_LIMITS.maxQty}.`);
    if (!product.available) return issue('unavailable', `${site.name} is not available right now${product.reason === 'sold_out' ? ' (sold out)' : ''}.`);

    const variationId = line.variation ?? DEFAULT_VARIATION;
    const variation = product.variations.find((v) => v.id === variationId);
    if (!variation) return issue('invalid_option', 'Unknown size.');
    if (!variation.available || variation.price === null) return issue('unavailable', `${site.name} (${variation.name}) is not available right now.`);
    let unit = variation.price;

    if (isDrink(site)) {
      const cfg = line.config ?? {};
      let bad = false;
      const pick = (kind: MenuGroupKind, optionId: string, fallbackOk: boolean) => {
        const g = groupOf(product, kind);
        if (!g) {
          if (!fallbackOk) {
            issue('invalid_option', `"${optionId}" can't be chosen for ${site.name} online.`);
            bad = true;
          }
          return;
        }
        const opt = g.options.find((o) => o.id === optionId);
        if (!opt) {
          issue('invalid_option', `"${optionId}" is not an option for ${site.name}.`);
          bad = true;
        } else if (!opt.available) {
          issue('option_unavailable', `${opt.name} is not available right now.`);
          bad = true;
        } else unit += opt.price;
      };

      // Milk: exactly one; without a milk list in Square only the recipe's own milk is allowed (free).
      const milk = typeof cfg.milk === 'string' ? cfg.milk : site.baseMilk;
      pick('milk', milk, milk === site.baseMilk);

      // Sweetness: free; must be one of the website's levels.
      const sweet = typeof cfg.sweet === 'string' ? cfg.sweet : 'Regular';
      if (!SWEETNESS.includes(sweet as never)) {
        issue('invalid_option', `"${sweet}" is not a sweetness option.`);
        bad = true;
      } else pick('sweetness', sweet, true);

      // Add-ons: any number up to the list's max.
      const extras = cfg.extras && typeof cfg.extras === 'object' ? Object.keys(cfg.extras).filter((k) => cfg.extras![k] === true) : [];
      const eg = groupOf(product, 'extras');
      if (eg && eg.max > 0 && extras.length > eg.max) {
        issue('invalid_option', `Choose at most ${eg.max} add-ons.`);
        bad = true;
      }
      for (const e of extras) pick('extras', e, false);

      if (bad) return;
    }

    out.push({ pid: site.id, qty: line.qty, unitPrice: unit, lineTotal: unit * line.qty });
  });

  return {
    ok: issues.length === 0 && out.length > 0,
    currency: menu.currency,
    lines: issues.length ? [] : out,
    subtotal: issues.length ? 0 : out.reduce((s, l) => s + l.lineTotal, 0),
    issues: out.length || issues.length ? issues : [{ line: -1, code: 'invalid_quantity', message: 'The basket is empty.' }],
  };
}
