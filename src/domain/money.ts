/** All money is handled as integer cents to avoid floating-point drift. */
export type Cents = number;

export const TAX_RATE = 0.08; // demo estimate, labelled as such in the UI

export const formatPrice = (cents: Cents): string => '$' + (cents / 100).toFixed(2);

/** Tax rounded half-up to the cent. */
export const taxOf = (subtotal: Cents): Cents => Math.round(subtotal * TAX_RATE);

export interface Totals {
  subtotal: Cents;
  tax: Cents;
  total: Cents;
}

export const totalsOf = (subtotal: Cents): Totals => {
  const tax = taxOf(subtotal);
  return { subtotal, tax, total: subtotal + tax };
};
