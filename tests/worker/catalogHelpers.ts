import { buildPlan } from '../../worker/catalog/plan';
import { indexCatalog, type CatalogIndex } from '../../worker/catalog/squareCatalog';
import type { SquareCatalogObject, SquareItem, SquareModifierList } from '../../worker/catalog/types';
import { TEST_LOCATION } from './helpers';

/**
 * Turns the objects an import would send into what Square would then return from ListCatalog:
 * "#temp" ids become real-looking ids everywhere they're referenced.
 */
export function simulateImport(objects: Record<string, unknown>[], existing: SquareCatalogObject[] = []): SquareCatalogObject[] {
  const text = JSON.stringify(objects).replace(/"#([A-Za-z0-9_]+)"/g, (_m, id: string) => `"SQ_${id.toUpperCase()}"`);
  const created = JSON.parse(text) as SquareCatalogObject[];
  const out = JSON.parse(JSON.stringify(existing)) as SquareCatalogObject[];
  for (const o of created) {
    // standalone children are folded into their parents, as ListCatalog nests them
    if (o.type === 'MODIFIER') {
      const list = out.find((x) => x.id === o.modifier_data?.modifier_list_id) as SquareModifierList;
      list.modifier_list_data!.modifiers = [...(list.modifier_list_data!.modifiers ?? []), o];
    } else if (o.type === 'ITEM_VARIATION') {
      const item = out.find((x) => x.id === o.item_variation_data?.item_id) as SquareItem;
      item.item_data!.variations = [...(item.item_data!.variations ?? []), o];
    } else out.push(o);
  }
  return out;
}

/** The Square catalog as it would look right after importing the website menu into an empty account. */
export async function importedCatalog(): Promise<SquareCatalogObject[]> {
  const plan = await buildPlan(indexCatalog([]), { locationId: TEST_LOCATION, currency: 'USD' });
  return simulateImport(plan.objects);
}

export const indexOf = (objects: SquareCatalogObject[]): CatalogIndex => indexCatalog(objects);

export const item = (objects: SquareCatalogObject[], pid: string) =>
  objects.find((o) => o.type === 'ITEM' && o.custom_attribute_values?.aom_id?.string_value === `product:${pid}`) as SquareItem;

export const modifierList = (objects: SquareCatalogObject[], key: string) =>
  objects.find((o) => o.type === 'MODIFIER_LIST' && o.custom_attribute_values?.aom_id?.string_value === key) as SquareModifierList;

export const modifier = (objects: SquareCatalogObject[], listKey: string, modKey: string) =>
  modifierList(objects, listKey).modifier_list_data!.modifiers!.find((m) => m.custom_attribute_values?.aom_id?.string_value === modKey)!;

export interface FakeApiCall {
  method: string;
  path: string;
  body?: any;
}

/** A fake Square REST API for the catalog + locations endpoints. */
export function fakeSquareApi(state: { objects: SquareCatalogObject[]; pageSize?: number; fail?: { status: number; code?: string } | 'network' | null; currency?: string }) {
  const calls: FakeApiCall[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    if (state.fail === 'network') throw new TypeError('fetch failed');
    if (state.fail) return Response.json({ errors: [{ category: 'API_ERROR', code: state.fail.code ?? 'INTERNAL_SERVER_ERROR' }] }, { status: state.fail.status });
    if (method === 'GET' && url.pathname === `/v2/locations/${TEST_LOCATION}`)
      return Response.json({ location: { id: TEST_LOCATION, name: 'Test', status: 'ACTIVE', currency: state.currency ?? 'USD', country: 'US' } });
    if (method === 'GET' && url.pathname === '/v2/catalog/list') {
      const types = (url.searchParams.get('types') ?? '').split(',');
      const all = state.objects.filter((o) => types.includes(o.type));
      const size = state.pageSize ?? 100;
      const start = Number(url.searchParams.get('cursor') ?? '0');
      const page = all.slice(start, start + size);
      return Response.json({ objects: page, ...(start + size < all.length ? { cursor: String(start + size) } : {}) });
    }
    if (method === 'POST' && url.pathname === '/v2/catalog/batch-upsert') {
      const objs = body.batches.flatMap((b: { objects: Record<string, unknown>[] }) => b.objects);
      const ids = JSON.stringify(objs).match(/"#[A-Za-z0-9_]+"/g) ?? [];
      const mappings = [...new Set(ids)].map((q) => ({ client_object_id: q.slice(1, -1), object_id: 'SQ_' + q.slice(2, -1).toUpperCase() }));
      state.objects = simulateImport(objs, state.objects);
      return Response.json({ objects: [], id_mappings: mappings });
    }
    return Response.json({ errors: [{ category: 'INVALID_REQUEST_ERROR', code: 'NOT_FOUND' }] }, { status: 404 });
  }) as typeof fetch;
  return { fetch: fetchFn, calls, state };
}
