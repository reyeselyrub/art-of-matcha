/**
 * Catalog types shared by the Worker and (type-only) by the website.
 *
 * Two halves:
 *   - Square catalog objects (the subset of Square's CatalogObject we read and create)
 *   - the public menu contract returned by GET /api/menu and POST /api/cart/quote
 */

/* ------------------------------------------------------------------ */
/* Square catalog (subset). Field names follow Square's API exactly.  */
/* ------------------------------------------------------------------ */

export interface Money {
  amount: number;
  currency: string;
}

export interface CustomAttributeValue {
  key?: string;
  custom_attribute_definition_id?: string;
  type?: string;
  string_value?: string;
}

export interface LocationPresence {
  present_at_all_locations?: boolean;
  present_at_location_ids?: string[];
  absent_at_location_ids?: string[];
}

export interface SquareObjectBase extends LocationPresence {
  id: string;
  version?: number;
  is_deleted?: boolean;
  custom_attribute_values?: Record<string, CustomAttributeValue>;
}

export interface SquareVariation extends SquareObjectBase {
  type: 'ITEM_VARIATION';
  item_variation_data?: {
    item_id?: string;
    name?: string;
    pricing_type?: 'FIXED_PRICING' | 'VARIABLE_PRICING' | string;
    price_money?: Money;
    sellable?: boolean;
    location_overrides?: { location_id?: string; price_money?: Money; sold_out?: boolean; sold_out_valid_until?: string }[];
  };
}

export interface SquareModifier extends SquareObjectBase {
  type: 'MODIFIER';
  modifier_data?: {
    name?: string;
    price_money?: Money;
    modifier_list_id?: string;
    on_by_default?: boolean;
    hidden_online?: boolean;
    ordinal?: number;
    location_overrides?: { location_id?: string; price_money?: Money; sold_out?: boolean }[];
  };
}

export interface SquareModifierList extends SquareObjectBase {
  type: 'MODIFIER_LIST';
  modifier_list_data?: {
    name?: string;
    min_selected_modifiers?: number;
    max_selected_modifiers?: number;
    modifiers?: SquareModifier[];
  };
}

export interface ItemModifierListInfo {
  modifier_list_id: string;
  enabled?: boolean;
  min_selected_modifiers?: number;
  max_selected_modifiers?: number;
  modifier_overrides?: { modifier_id: string; on_by_default?: boolean; hidden_online_override?: string }[];
}

export interface SquareItem extends SquareObjectBase {
  type: 'ITEM';
  item_data?: {
    name?: string;
    description_html?: string;
    is_archived?: boolean;
    variations?: SquareVariation[];
    modifier_list_info?: ItemModifierListInfo[];
    categories?: { id: string; ordinal?: number }[];
  };
}

export interface SquareCategory extends SquareObjectBase {
  type: 'CATEGORY';
  category_data?: { name?: string };
}

export interface SquareCustomAttributeDefinition extends SquareObjectBase {
  type: 'CUSTOM_ATTRIBUTE_DEFINITION';
  custom_attribute_definition_data?: {
    name?: string;
    key?: string;
    type?: string;
    allowed_object_types?: string[];
    seller_visibility?: string;
    app_visibility?: string;
  };
}

export type SquareCatalogObject =
  | SquareItem
  | SquareVariation
  | SquareModifierList
  | SquareModifier
  | SquareCategory
  | SquareCustomAttributeDefinition;

/* ------------------------------------------------------------------ */
/* Public menu contract (GET /api/menu)                               */
/* ------------------------------------------------------------------ */

export type UnavailableReason =
  | 'not_in_square' // never imported / mapping missing
  | 'mapping_conflict' // the same aom_id is on more than one Square object
  | 'archived'
  | 'not_at_location'
  | 'sold_out'
  | 'no_price' // variable pricing or missing price
  | 'hidden_online';

/** Which website customization a modifier group drives. */
export type MenuGroupKind = 'milk' | 'sweetness' | 'extras';

export interface MenuOption {
  /** Website option id: MilkId, Sweetness or ExtraId. */
  id: string;
  name: string;
  /** cents, at the configured location */
  price: number;
  available: boolean;
  reason?: UnavailableReason;
  onByDefault?: boolean;
}

export interface MenuGroup {
  kind: MenuGroupKind;
  name: string;
  min: number;
  /** 0 = no limit */
  max: number;
  options: MenuOption[];
}

export interface MenuVariation {
  /** "regular" today; sizes would add e.g. "large". */
  id: string;
  name: string;
  price: number | null;
  available: boolean;
  reason?: UnavailableReason;
}

export interface MenuProduct {
  /** Website product id (unchanged, e.g. "strawberry-cloud"). */
  id: string;
  /** Square's current name (the website keeps its own copy for display). */
  name: string;
  available: boolean;
  reason?: UnavailableReason;
  /** Price of the default variation, cents (null when unavailable/unpriced). */
  price: number | null;
  variations: MenuVariation[];
  groups: MenuGroup[];
}

export interface PublicMenu {
  source: 'square';
  environment: 'sandbox' | 'production';
  currency: string;
  /** ISO time the data was read from Square. */
  fetchedAt: string;
  /** true when Square was unreachable and this is the last good copy. */
  stale: boolean;
  products: MenuProduct[];
}

/* ------------------------------------------------------------------ */
/* Cart quote contract (POST /api/cart/quote)                         */
/* ------------------------------------------------------------------ */

export interface QuoteLineRequest {
  pid: string;
  qty: number;
  /** Same shape the basket stores: { milk, sweet, extras: { [ExtraId]: true } }. */
  config?: { milk?: string; sweet?: string; extras?: Record<string, boolean> } | null;
  /** Optional; defaults to "regular". */
  variation?: string;
}

export interface QuoteLine {
  pid: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
}

export interface QuoteIssue {
  /** index into the request's lines (or -1 for request-level problems) */
  line: number;
  pid?: string;
  code: 'unknown_product' | 'unavailable' | 'invalid_option' | 'option_unavailable' | 'invalid_quantity';
  message: string;
}

export interface CartQuote {
  ok: boolean;
  currency: string;
  lines: QuoteLine[];
  /** cents, before tax — tax and discounts are calculated by Square when the order is created (Phase 2B). */
  subtotal: number;
  issues: QuoteIssue[];
}
