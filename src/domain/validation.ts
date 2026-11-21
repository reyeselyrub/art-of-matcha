/** Form validation rules (same rules and copy as the approved design). */

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const PHONE_RE = /^[\d\s()+-]{7,}$/;

export const isEmail = (v: string) => EMAIL_RE.test(v.trim());

export interface CheckoutFields {
  name: string;
  email: string;
  phone: string;
  time: string;
  notes: string;
}

export type CheckoutErrors = Partial<Record<keyof CheckoutFields, string>>;

export function validateCheckout(f: CheckoutFields): CheckoutErrors {
  const err: CheckoutErrors = {};
  if (f.name.trim().length < 2) err.name = 'Please tell us your name for the order.';
  if (!isEmail(f.email)) err.email = 'Please enter a valid email address.';
  if (f.phone && !PHONE_RE.test(f.phone)) err.phone = 'That phone number looks incomplete.';
  if (!f.time) err.time = 'Choose a pickup time.';
  return err;
}
