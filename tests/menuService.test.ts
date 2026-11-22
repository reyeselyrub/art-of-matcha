import { fetchMenu, MenuApiError, quoteBasket, toQuoteLines } from '../src/services/menuService';

const respond = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })) as unknown as typeof fetch;

describe('website menu client', () => {
  it('fetches the menu', async () => {
    const m = await fetchMenu(respond(200, { source: 'square', products: [] }));
    expect(m.source).toBe('square');
  });

  it('turns API errors and network failures into MenuApiError', async () => {
    let err: unknown;
    try {
      await fetchMenu(respond(503, { error: { code: 'menu_unavailable', message: 'down' } }));
    } catch (e) {
      err = e;
    }
    expect(err instanceof MenuApiError).toBe(true);
    expect((err as MenuApiError).code).toBe('menu_unavailable');
    try {
      await fetchMenu((async () => {
        throw new TypeError('offline');
      }) as unknown as typeof fetch);
    } catch (e) {
      err = e;
    }
    expect((err as MenuApiError).code).toBe('network_error');
  });

  it('sends only ids, options and quantities — never prices', async () => {
    const lines = toQuoteLines([
      { pid: 'everyday', qty: 2, config: { pid: 'everyday', milk: 'oat', sweet: 'Light', extras: { shot: true } } },
      { pid: 'melt-cookie', qty: 1, config: null },
    ]);
    expect(lines).toEqual([
      { pid: 'everyday', qty: 2, config: { milk: 'oat', sweet: 'Light', extras: { shot: true } } },
      { pid: 'melt-cookie', qty: 1, config: null },
    ]);
    expect(JSON.stringify(lines).includes('price')).toBe(false);
  });

  it('returns a 422 quote with its issues instead of throwing', async () => {
    const q = await quoteBasket([{ pid: 'x', qty: 1, config: null }], respond(422, { ok: false, issues: [{ code: 'unknown_product' }] }));
    expect(q.ok).toBe(false);
  });
});
