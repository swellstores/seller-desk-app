// A listing changed in two places at once: two tabs, or the list while the editor is open. And products handed back to the store.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importRow, listingDetail, quickEdit, readOwn, saveListing, syncProduct } from '../../functions/lib/listings';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import { bodyOf, catchUp, changed, changesIn, draftOf, howMany, versionsOf } from '../../seller-area/lib/draft';
import type { Listing } from '../../seller-area/types';
import { fakeSwell } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const id = (c: string) => c.repeat(24);
const [A, PAGE, DEPT] = [id('a'), id('e'), id('d')];
const SELLERS = 'apps/seller_desk/sellers';
const LAMP = { name: 'Ship’s lamp', description: 'Solid brass, made by hand.', department_id: DEPT, images: [{ id: id('1'), caption: 'Front' }], price: 50, sku: 'L1', stock: 5, counted: true, weight: 2 };
const SHIRT = { ...LAMP, name: 'Shirt', price: 20, stock: null, options: [{ name: 'Size', values: ['S', 'M'] }, { name: 'Color', values: ['Red', 'Blue'] }], variants: [{ key: 's / red', sku: 'S-R', stock: 3 }, { key: 's / blue', stock: 2 }, { key: 'm / red', price: 25, stock: 1 }, { key: 'm / blue', stock: 4 }] };

function setup() {
  const fake = fakeSwell({ db: {
    [SELLERS]: [{ id: A, name: 'North Pier', slug: 'north-pier', sku_prefix: 'NORTH-PIER', status: 'active', category_id: PAGE, listings_state: 'open:North Pier' }],
    categories: [{ id: DEPT, name: 'Lighting', active: true }, { id: PAGE, name: 'North Pier', active: true, $app: { seller_desk: { seller_id: A } } }],
    ':files': [{ id: id('1'), url: 'https://cdn/1.jpg', seller_desk_seller_id: A }],
  } });
  const swell = functionsApi(fake.swell);
  const me = () => fake.find(SELLERS, A)!;
  const settings = readSettings({ sellers: { listing_review: 'none' } });
  const now = Date.parse('2027-01-06T12:00:00Z');
  return {
    fake, swell, me,
    row: (r: Obj) => importRow(swell, settings, me(), r, 'USD', [], now),
    save: (pid: string | null, body: Obj) => saveListing(swell, settings, me(), pid, JSON.parse(JSON.stringify(body)), 'USD', now),
    detail: async (pid: string) => listingDetail(me(), (await readOwn(swell, me(), pid))!),
    form: async (pid: string) => draftOf(listingDetail(me(), (await readOwn(swell, me(), pid))!) as Listing),
    product: (pid: string) => fake.find('products', pid)!,
    app: (pid: string) => fake.find('products', pid)!.$app.seller_desk,
    links: (pid: string) => (fake.db['categories:products'] ?? []).filter((l) => l.product_id === pid).map((l) => l.parent_id),
  };
}

describe('a listing changed in two places at once', () => {
  it('writes only what was changed here over what another tab saved', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, price: 50, submit: true })).id!;
    const old = await t.form(p);
    await t.save(p, { price: 65, sale_price: 60, sku: 'L2', description: 'Solid brass, rewired and polished by hand.' });
    await quickEdit(t.swell, t.me(), p, { stock: 30, was: 5 }, 'USD');
    const sent = changesIn({ ...old, name: 'Brass lamp', stock: '7' }, old, false);
    expect(Object.keys(sent).sort()).toEqual(['name', 'stock', 'submit', 'variants', 'was']);
    expect(await t.save(p, sent)).toMatchObject({ status: 'live' });
    // two more than the 5 it showed, on top of the 30 there are
    expect(t.product(p)).toMatchObject({ name: 'Brass lamp', price: 65, sale: true, sale_price: 60, sku: 'NORTH-PIER-L2', stock_level: 32, shipment_weight: 2 });
    expect(t.product(p).description).toContain('rewired');
    expect(t.product(p).images).toHaveLength(1);
  });
  it('does the same for each version', async () => {
    const t = setup();
    const p = (await t.save(null, { ...SHIRT, submit: true })).id!;
    const old = await t.form(p);
    const row = (await t.detail(p)).variant_rows[0];
    await t.save(p, { variants: [{ key: row.key, price: 99, stock: row.stock, was: row.stock }] });
    const other = Object.keys(old.versions)[1]!;
    await t.save(p, changesIn({ ...old, versions: { ...old.versions, [other]: { ...old.versions[other]!, price: '77' } } }, old, false));
    const rows = (await t.detail(p)).variant_rows;
    expect(rows.find((v: Obj) => v.key === row.key)).toMatchObject({ price: 99, sku: row.sku, stock: row.stock });
    expect(rows.find((v: Obj) => v.key === other)).toMatchObject({ price: 77 });
    expect(rows).toHaveLength(4);
  });
  it('keeps both changes when they’re saved at the same moment', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    // a store that takes a moment to answer
    const slow = (f: any) => async (...a: unknown[]) => { await new Promise((ok) => setTimeout(ok, 2)); return f(...a); };
    for (const k of ['get', 'put', 'post', 'delete'] as const) (t.swell as Obj)[k] = slow(t.swell[k]);
    const [a, b, c] = await Promise.all([t.save(p, { name: 'Brass lamp', stock: 8, was: 5 }), t.save(p, { weight: 3, stock: 6, was: 5 }), quickEdit(t.swell, t.me(), p, { price: 77 }, 'USD')]);
    expect([a.errors, b.errors, c.errors]).toEqual([undefined, undefined, undefined]);
    expect(t.product(p)).toMatchObject({ name: 'Brass lamp', shipment_weight: 3, price: 77, stock_level: 9 });
  });
  it('goes by what the store counts now', async () => {
    const t = setup();
    for (const body of [{ ...LAMP, sku: '' }, SHIRT]) {
      const p = (await t.save(null, { ...body, sku: '', stock: null, counted: false, variants: [], submit: true })).id!;
      const old = await t.form(p);
      // it starts to count, then stops
      for (const [counts, price] of [[true, 60], [false, 70]] as const) {
        t.product(p).stock_tracking = counts;
        for (const x of [t.product(p), ...(t.product(p).variants?.results ?? [])]) x.stock_level = 4;
        expect((await t.save(p, changesIn({ ...old, price: String(price) }, old, false))).errors).toBeUndefined();
        expect(t.product(p)).toMatchObject({ price, stock_tracking: counts, stock_level: 4 });
      }
    }
  });
  it('takes up what another tab saved where nothing was typed', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, price: 50, submit: true })).id!;
    const old = await t.form(p);
    const typed = { ...old, sku: 'MINE' };
    await t.save(p, { price: 65, name: 'Brass lamp' });
    await quickEdit(t.swell, t.me(), p, { stock: 30, was: 5 }, 'USD');
    const now = await t.form(p);
    expect(catchUp(typed, old, now)).toMatchObject({ sku: 'MINE', price: '65', name: 'Brass lamp', stock: '30', was: 30 });
    // a stock that was typed over keeps the number it counted from
    expect(catchUp({ ...old, stock: '7' }, old, now)).toMatchObject({ stock: '7', was: 5, price: '65' });
    expect(changed(now, catchUp(old, old, now))).toBe(false);
  });
  it('doesn’t draw a thousand versions, and the server says why', async () => {
    const options = ['A', 'B', 'C'].map((name) => ({ key: name, name, values: Array.from({ length: 10 }, (_, i) => `${name}${i}`) }));
    const d = { ...draftOf(null), options };
    expect(howMany(options)).toBe(1000);
    expect(versionsOf(d)).toEqual([]);
    expect((await setup().save(null, { ...bodyOf(d, false), name: 'Lamp' })).errors).toHaveProperty('options');
  });
});

it('hands a product back to the store when its seller is taken off it', async () => {
  const t = setup();
  const p = (await t.save(null, { ...LAMP, submit: true })).id!;
  await syncProduct(t.swell, t.product(p));
  expect(t.links(p).sort()).toEqual([DEPT, PAGE].sort());
  t.app(p).seller_id = null;
  expect(await syncProduct(t.swell, t.product(p))).toBe(true);
  expect(t.links(p)).toEqual([DEPT]);
  expect(t.product(p)).toMatchObject({ active: true, attributes: { sold_by: null } });
  expect(t.app(p).listing_status).toBeNull();
  // and that's the end of it: its own write doesn't make another
  expect(await syncProduct(t.swell, t.product(p))).toBe(false);
});
it('reads a description exported as HTML', async () => {
  const t = setup();
  const r = await t.row({ name: 'Lamp', description: '<p>Solid <strong>brass</strong>.</p><ul><li>Oil</li></ul>' });
  expect((await t.detail(r.id!)).description).toBe('Solid **brass**.\n\n- Oil');
});
