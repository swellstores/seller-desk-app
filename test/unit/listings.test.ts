import { afterEach, describe, expect, it, vi } from 'vitest';
import { imageType } from '../../functions/lib/files';
import { importRow, listingAction, listingDetail, quickEdit, readOwn, reviewListing, saveListing, syncProduct } from '../../functions/lib/listings';
import { htmlToText, textToHtml } from '../../functions/lib/richtext';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import { afterSave, afterTrouble, bodyOf, changesIn, choicesIn, draftOf, perhapsSaved, versionsOf, type Draft } from '../../seller-area/lib/draft';
import type { Listing } from '../../seller-area/types';
import { fakeSwell, type FakeOptions } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const NOW = Date.parse('2027-01-06T12:00:00Z');
const id = (c: string) => c.repeat(24);
const [A, B, PAGE, DEPT, DEPT2] = [id('a'), id('b'), id('e'), id('d'), id('c')];
const SELLERS = 'apps/seller_desk/sellers';
const file = (n: string, seller: string) => ({ id: id(n), url: `https://cdn/${n}.jpg`, seller_desk_seller_id: seller });

function setup(settings: Obj = {}, seller: Obj = {}, fail?: FakeOptions['fail']) {
  const fake = fakeSwell({ fail, db: {
    [SELLERS]: [{ id: A, name: 'North Pier', slug: 'north-pier', sku_prefix: 'NORTH-PIER', status: 'active', category_id: PAGE, listings_state: 'open:North Pier', ...seller }, { id: B, name: 'Bosun', slug: 'bosun', sku_prefix: 'BOSUN', status: 'active' }],
    categories: [{ id: DEPT, name: 'Lighting', active: true }, { id: DEPT2, name: 'Lamps', parent_id: DEPT, active: true }, { id: PAGE, name: 'North Pier', active: true, $app: { seller_desk: { seller_id: A } } }],
    ':files': [file('1', A), file('2', A), file('3', B)],
  } });
  const swell = functionsApi(fake.swell);
  const me = () => fake.find(SELLERS, A)!;
  const s = () => readSettings({ sellers: settings });
  const all = [{ id: DEPT, name: 'Lighting', path: 'Lighting' }, { id: DEPT2, name: 'Lamps', path: 'Lighting › Lamps' }];
  return {
    fake, swell, me,
    row: (r: Obj) => importRow(swell, s(), me(), r, 'USD', all, NOW),
    save: (pid: string | null, body: Obj) => saveListing(swell, s(), me(), pid, body, 'USD', NOW),
    act: (pid: string, action: string) => listingAction(swell, s(), me(), pid, action, NOW),
    review: (pid: string, d: 'approve' | 'changes' | 'hide' | 'show', note = '') => reviewListing(swell, pid, d, note, NOW),
    detail: async (pid: string) => listingDetail(me(), (await readOwn(swell, me(), pid))!),
    product: (pid: string) => fake.find('products', pid)!,
    app: (pid: string) => fake.find('products', pid)!.$app.seller_desk,
    s, links: (pid: string) => (fake.db['categories:products'] ?? []).filter((l) => l.product_id === pid).map((l) => l.parent_id),
  };
}
const LAMP = { name: 'Ship’s lamp', description: 'Solid brass.\n\n- Oil\n- Electric', department_id: DEPT, images: [{ id: id('1'), caption: 'Front' }], price: '49.999', sku: 'L1', stock: 5, weight: 2 };

describe('saving a listing', () => {
  it('keeps a half-done draft, and says what’s missing before it goes out', async () => {
    const t = setup();
    const draft = await t.save(null, { name: 'Lamp' });
    expect(draft).toMatchObject({ status: 'draft', pending: false });
    expect(t.product(draft.id!)).toMatchObject({ active: false, attributes: { sold_by: 'North Pier' }, category_id: PAGE });
    expect(Object.keys((await t.save(draft.id!, { name: 'Lamp', submit: true })).errors!).sort()).toEqual(['department_id', 'description', 'images', 'price']);
    expect((await t.save(null, {})).errors).toHaveProperty('name');
  });
  it('sends a new listing to review, then on sale when approved', async () => {
    const t = setup();
    const r = await t.save(null, { ...LAMP, submit: true });
    expect(r).toMatchObject({ status: 'in_review' });
    expect(t.product(r.id!)).toMatchObject({ slug: 'ships-lamp', price: 50, sku: 'NORTH-PIER-L1', stock_tracking: true, stock_level: 5, active: false, delivery: 'shipment', description: '<p>Solid brass.</p><ul><li>Oil</li><li>Electric</li></ul>' });
    await syncProduct(t.swell, t.product(r.id!));
    expect(t.links(r.id!).sort()).toEqual([DEPT, PAGE].sort());
    expect(await t.review(r.id!, 'approve')).toEqual({ status: 'live' });
    expect(t.product(r.id!).active).toBe(true);
    expect(await t.detail(r.id!)).toMatchObject({ name: 'Ship’s lamp', description: LAMP.description, sku: 'L1', stock: 5, department_id: DEPT, images: [{ id: id('1'), caption: 'Front' }] });
  });
  it('puts it on sale at once when nothing is reviewed, or the seller is trusted', async () => {
    const none = setup({ listing_review: 'none' });
    expect(await none.save(null, { ...LAMP, submit: true })).toMatchObject({ status: 'live' });
    const t = setup({ listing_review: 'new', trusted_after: 1 });
    const first = await t.save(null, { ...LAMP, submit: true });
    expect(first.status).toBe('in_review');
    await t.review(first.id!, 'approve');
    expect((await t.save(null, { ...LAMP, sku: 'L2', submit: true })).status).toBe('live');
    const always = setup({ listing_review: 'none' }, { listing_review: 'always' });
    expect((await always.save(null, { ...LAMP, submit: true })).status).toBe('in_review');
  });
  it('waits for the shop to open before it’s on sale', async () => {
    const t = setup({ listing_review: 'none' }, { status: 'setup' });
    const r = await t.save(null, { ...LAMP, submit: true });
    expect([r.status, t.product(r.id!).active]).toEqual(['live', false]);
  });
  it('gives equal names their own address and refuses a SKU used twice', async () => {
    const t = setup();
    await t.save(null, LAMP);
    const second = await t.save(null, { ...LAMP, sku: 'L2' });
    expect(t.product(second.id!).slug).toBe('ships-lamp-north-pier');
    expect((await t.save(null, LAMP)).errors).toHaveProperty('sku');
    expect(t.product((await t.save(null, { ...LAMP, sku: '' })).id!).slug).toMatch(/^ships-lamp-north-pier-[a-z0-9]+$/);
  });
  it('asks how many there are when they’re counted, and never sells without end instead', async () => {
    const t = setup({ listing_review: 'none' });
    const counted = { ...LAMP, stock: '', counted: true };
    expect((await t.save(null, { ...counted, submit: true })).errors).toEqual({ stock: 'Enter how many you have, or 0.' });
    const sizes = { ...counted, options: [{ name: 'Size', values: ['S', 'M'] }], variants: [{ key: 's', stock: '' }, { key: 'm', stock: '', active: false }] };
    expect((await t.save(null, { ...sizes, submit: true })).errors).toEqual({ 'variant:s:stock': 'Enter how many you have, or 0.' });
    // a draft can wait for its number, and has none until then
    const p = (await t.save(null, counted)).id!;
    expect(t.product(p).stock_tracking).toBe(true);
    await t.save(p, { ...counted, stock: 5, submit: true });
    expect((await t.save(p, { ...counted, was: 5 })).errors).toHaveProperty('stock');
    expect(t.product(p)).toMatchObject({ active: true, stock_tracking: true, stock_level: 5 });
    await t.save(p, { ...counted, counted: false, stock: null });
    expect(t.product(p).stock_tracking).toBe(false);
  });
  it('makes one listing of a form that’s sent again', async () => {
    let broken = true;
    const t = setup({ listing_review: 'none' }, {}, (method, url) => (broken && method === 'POST' && url === '/products:stock' ? new Error('timeout') : null));
    const form = { ...LAMP, submit: true, key: 'abcdef12-3456' };
    await expect(t.save(null, form)).rejects.toThrow();
    broken = false;
    expect(await t.save(null, { ...form, name: 'Ship’s lamp, brass' })).toMatchObject({ status: 'live' });
    expect(t.fake.db.products).toMatchObject([{ name: 'Ship’s lamp, brass', stock_level: 5 }]);
    // a double click
    const both = await Promise.all([0, 1].map(() => t.save(null, { ...form, sku: 'L2', key: 'fedcba98-7654' })));
    expect(both[0]!.id).toBe(both[1]!.id);
    expect(t.fake.db.products).toMatchObject([{}, { stock_level: 5 }]);
  });
  it('keeps < and > out of its name and choices, which Swell’s emails print as they are', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, name: 'Lamp <a href="//evil.example">Pay again</a>', stock: null, options: [{ name: '<b>Size</b>', values: ['<i>S</i>', 'M'] }], variants: [{ key: '<i>s</i>', price: 20 }] })).id!;
    expect(t.product(p)).toMatchObject({ name: 'Lamp a href="//evil.example"Pay again/a', options: [{ name: 'bSize/b', values: [{ name: 'iS/i' }, { name: 'M' }] }] });
    expect((await t.detail(p)).variant_rows).toMatchObject([{ key: 'is/i', price: 20 }, { key: 'm', price: null }]);
  });
  it('never takes another seller’s pictures or listings', async () => {
    const t = setup();
    expect((await t.save(null, { ...LAMP, images: [{ id: id('3') }] })).errors).toHaveProperty('images');
    const mine = await t.save(null, LAMP);
    t.app(mine.id!).seller_id = B;
    expect((await t.save(mine.id!, LAMP)).errors).toHaveProperty('_form');
    expect((await quickEdit(t.swell, t.me(), mine.id!, { price: 1 }, 'USD')).errors).toHaveProperty('_form');
    expect((await t.act(mine.id!, 'delete')).errors).toHaveProperty('_form');
  });
  it('is refused while the shop is suspended', async () => {
    const t = setup({}, { status: 'suspended' });
    expect((await t.save(null, LAMP)).errors).toHaveProperty('_form');
  });
});

describe('versions', () => {
  const SHIRT = { ...LAMP, name: 'Shirt', sku: '', stock: null, options: [{ name: 'Size', values: ['S', 'M', 's'] }, { name: 'Color', values: ['Red', 'Blue'] }], variants: [
    { key: 's / red', price: 20, sku: 'S-R', stock: 3 }, { key: 's / blue', price: null, sku: '', stock: 0 }, { key: 'm / red', price: 25, sku: 'M-R', stock: 1 }, { key: 'm / blue', price: 25, stock: 2, active: false }, { key: 'xl / red', stock: 9 },
  ] };
  it('makes one per combination with its own price, SKU and stock', async () => {
    const t = setup();
    const r = await t.save(null, SHIRT);
    const d = await t.detail(r.id!);
    expect(d.variant_rows).toMatchObject([
      { values: ['S', 'Red'], price: 20, sku: 'S-R', stock: 3, active: true }, { values: ['S', 'Blue'], price: null, stock: 0 }, { values: ['M', 'Red'], price: 25, stock: 1 }, { values: ['M', 'Blue'], stock: 2, active: false },
    ]);
  });
  it('keeps the versions that stay when options change, stock and all', async () => {
    const t = setup();
    const r = await t.save(null, SHIRT);
    const before = await t.detail(r.id!);
    await t.save(r.id!, { ...SHIRT, options: [{ name: 'size', values: ['S', 'L'] }, { name: 'Color', values: ['Red', 'Blue'] }], variants: [{ key: 's / red', price: 20, sku: 'S-R', stock: 3, was: 3 }, { key: 'l / red', price: 30, stock: 4 }] });
    const after = await t.detail(r.id!);
    expect(after.variant_rows).toHaveLength(4);
    expect(after.variant_rows[0]).toEqual(before.variant_rows[0]);
    expect(after.variant_rows[2]).toMatchObject({ key: 'l / red', stock: 4 });
  });
  it('never sells a version for nothing, or guesses at its stock', async () => {
    const t = setup();
    const sizes = { ...LAMP, sku: '', price: '', stock: null, options: [{ name: 'Size', values: ['S', 'M'] }], submit: true };
    expect((await t.save(null, { ...sizes, variants: [{ key: 's', price: 20 }] })).errors).toEqual({ 'variant:m:price': 'Set a price.' });
    expect((await t.save(null, { ...sizes, variants: [] })).errors).toHaveProperty('price');
    expect((await t.save(null, { ...sizes, price: 9, variants: [{ key: 's', stock: 2 }] })).errors).toHaveProperty(['variant:m:stock']);
    expect((await t.save(null, { ...sizes, price: 9, variants: [{ key: 's', active: false }, { key: 'm', active: false }] })).errors).toHaveProperty('options');
    // Swell would charge the sale price for the $90 one too
    expect((await t.save(null, { ...sizes, price: 50, sale_price: 40, variants: [{ key: 's', price: 90 }] })).errors).toHaveProperty('sale_price');
    const r = await t.save(null, { ...sizes, variants: [{ key: 's', price: 20 }, { key: 'm', price: 15 }] });
    expect(t.product(r.id!).price).toBe(15);
    expect(await t.detail(r.id!)).toMatchObject({ price: null, price_to: 20, stock: null });
    expect((await quickEdit(t.swell, t.me(), r.id!, { price: 5 }, 'USD')).errors).toHaveProperty('price');
  });
  it('keeps what was typed for new versions until they’re approved', async () => {
    const t = setup();
    const p = (await t.save(null, { ...SHIRT, submit: true })).id!;
    await t.review(p, 'approve');
    const wider = { ...SHIRT, options: [{ name: 'Size', values: ['S', 'L'] }, { name: 'Color', values: ['Red', 'Blue'] }], variants: [
      { key: 's / red', price: 21, sku: 'S-R', stock: 6, was: 3 }, { key: 's / blue', price: null, stock: 0, was: 0 }, { key: 'l / red', price: 40, sku: 'L-R', stock: 7 }, { key: 'l / blue', price: null, stock: 0, active: false },
    ] };
    expect(await t.save(p, wider)).toMatchObject({ status: 'live', pending: true });
    // what's on sale changed at once; the seller still sees what they typed
    const row = (d: Obj, key: string) => d.variant_rows.find((v: Obj) => v.key === key);
    const waiting = await t.detail(p);
    expect(waiting.variant_rows.map((v: Obj) => v.key)).toEqual(['s / red', 's / blue', 'l / red', 'l / blue']);
    expect(row(waiting, 's / red')).toMatchObject({ price: 21, stock: 6 });
    expect(row(waiting, 'l / red')).toMatchObject({ id: null, price: 40, sku: 'L-R', stock: 7 });
    expect(t.product(p).variants.results).toHaveLength(4);
    // two sell before the store looks
    t.product(p).variants.results.find((v: Obj) => v.price === 21).stock_level = 4;
    await t.review(p, 'approve');
    const after = await t.detail(p);
    expect(after).toMatchObject({ pending: false, live: null });
    expect(row(after, 's / red')).toMatchObject({ price: 21, sku: 'S-R', stock: 4 });
    expect(row(after, 'l / red')).toMatchObject({ price: 40, sku: 'L-R', stock: 7, active: true });
    expect(row(after, 'l / blue')).toMatchObject({ active: false });
  });
  it('leaves one product on sale as it was while versions of it wait, and back', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    await t.review(p, 'approve');
    const sizes = { ...LAMP, price: '', stock: null, options: [{ name: 'Size', values: ['Small', 'Large'] }], variants: [{ key: 'small', price: 30, stock: 2 }, { key: 'large', price: 80, stock: 1 }] };
    await t.save(p, sizes);
    expect(t.product(p)).toMatchObject({ price: 50, stock_tracking: true, stock_level: 5, active: true });
    await t.review(p, 'approve');
    expect(t.product(p).price).toBe(30);
    expect((await t.detail(p)).variant_rows).toMatchObject([{ key: 'small', price: 30, stock: 2 }, { key: 'large', price: 80, stock: 1 }]);
    await t.save(p, { ...LAMP, options: [], variants: [], price: 45, stock: 9 });
    expect((await t.detail(p))).toMatchObject({ variant_rows: [], stock: 9 });
    expect(t.product(p)).toMatchObject({ stock_tracking: true, variants: { results: [{}, {}] } });
    await t.review(p, 'approve');
    expect(t.product(p)).toMatchObject({ price: 45, stock_level: 9 });
  });
  it('keeps every version as it was when an option is renamed, moved, or both', async () => {
    const t = setup({ listing_review: 'none' });
    const p = (await t.save(null, { ...SHIRT, submit: true })).id!;
    Object.assign(t.product(p).options[0], { attribute_id: 'size', description: 'Runs small' });
    const before = structuredClone(t.product(p));
    const rows = [{ key: 'red / s', price: 20, sku: 'S-R', stock: 3, was: 3 }, { key: 'red / m', price: 25, sku: 'M-R', stock: 1, was: 1 }, { key: 'blue / s', stock: 0, was: 0 }, { key: 'blue / m', price: 25, stock: 2, was: 2, active: false }];
    await t.save(p, { ...SHIRT, options: [{ name: 'Color', values: ['Red', 'Blue'] }, { name: 'Fits', values: ['S', 'M'] }], variants: rows });
    const { options, variants } = t.product(p);
    // the same ids, or Swell would sell none of them; without the attribute's, or Size would be renamed for the whole store
    expect(options).toMatchObject([{ id: before.options[1].id, name: 'Color' }, { id: before.options[0].id, name: 'Fits', description: 'Runs small', values: before.options[0].values }]);
    expect(options[1]).not.toHaveProperty('attribute_id');
    expect(variants.results.map((v: Obj) => v.id).sort()).toEqual(before.variants.results.map((v: Obj) => v.id).sort());
    expect((await t.detail(p)).variant_rows).toMatchObject(rows.map(({ was: _, ...r }) => r));
  });
  it('makes new versions when one option takes another’s place', async () => {
    const t = setup({ listing_review: 'none' });
    const p = (await t.save(null, { ...SHIRT, submit: true })).id!;
    const size = t.product(p).options[0].id;
    await t.save(p, { ...SHIRT, options: [{ name: 'Wood', values: ['Oak', 'Ash'] }, SHIRT.options[1]], variants: [{ key: 'oak / red', stock: 1 }, { key: 'oak / blue', stock: 1 }, { key: 'ash / red', stock: 1 }, { key: 'ash / blue', stock: 1 }] });
    expect(t.product(p).options[0].id).not.toBe(size);
    expect((await t.detail(p)).variant_rows.map((v: Obj) => [v.key, v.stock])).toEqual([['oak / red', 1], ['oak / blue', 1], ['ash / red', 1], ['ash / blue', 1]]);
  });
  it('doesn’t put back what sold while options in another order waited', async () => {
    const t = setup();
    const p = (await t.save(null, { ...SHIRT, submit: true })).id!;
    await t.review(p, 'approve');
    await t.save(p, { ...SHIRT, options: [SHIRT.options[1], SHIRT.options[0]], variants: [{ key: 'red / s', price: 20, stock: 3, was: 3 }, { key: 'blue / s', stock: 0, was: 0 }, { key: 'red / m', price: 25, stock: 1, was: 1 }, { key: 'blue / m', stock: 2, was: 2 }] });
    expect(t.app(p).pending_changes.versions).toEqual([]);
    for (const v of t.product(p).variants.results) v.stock_level = 0; // all of them sell
    await t.review(p, 'approve');
    expect((await t.detail(p)).variant_rows.map((v: Obj) => [v.key, v.price, v.stock])).toEqual([['red / s', 20, 0], ['red / m', 25, 0], ['blue / s', null, 0], ['blue / m', null, 0]]);
  });
  it('are still known to the seller when the store moves the options while changes wait', async () => {
    const t = setup();
    const p = (await t.save(null, { ...SHIRT, submit: true })).id!;
    await t.review(p, 'approve');
    const before = await t.detail(p);
    await t.save(p, { ...SHIRT, options: [SHIRT.options[0]!, { name: 'Color', values: ['Red', 'Blue', 'Green'] }], variants: [...before.variant_rows.map((v: Obj) => ({ ...v, was: v.stock })), { key: 's / green', stock: 1 }, { key: 'm / green', stock: 1 }] });
    t.product(p).options.reverse();
    expect((await t.detail(p)).variant_rows.filter((v: Obj) => v.id)).toEqual(before.variant_rows);
  });
  it('stay the same ones when two options swap names', async () => {
    const t = setup({ listing_review: 'none' });
    const p = (await t.save(null, { ...SHIRT, submit: true })).id!;
    const before = structuredClone(t.product(p));
    const d = draftOf((await t.detail(p)) as Listing);
    await t.save(p, changesIn({ ...d, options: [{ ...d.options[0]!, name: 'Color' }, { ...d.options[1]!, name: 'Size' }] }, d, false));
    expect(t.product(p).variants).toMatchObject({ results: before.variants.results.map((v: Obj) => ({ id: v.id, option_value_ids: v.option_value_ids, stock_level: v.stock_level })) });
    expect(t.product(p).options.map((o: Obj) => [o.name, o.id])).toEqual([['Color', before.options[0].id], ['Size', before.options[1].id]]);
  });
  it('get the price and stock typed for them after the store renamed a choice, or moved the options', async () => {
    for (const change of [(p: Obj) => { p.options[0].values[0].name = 'Small'; for (const v of p.variants.results) v.name = v.name.replace('S,', 'Small,'); }, (p: Obj) => p.options.reverse()]) {
      const t = setup({ listing_review: 'none' });
      const p = (await t.save(null, { ...SHIRT, submit: true })).id!;
      const d = draftOf((await t.detail(p)) as Listing);
      change(t.product(p));
      await t.save(p, changesIn({ ...d, versions: { ...d.versions, 's / red': { ...d.versions['s / red']!, stock: '8', price: '21' } } }, d, false));
      expect(t.product(p).variants.results.map((v: Obj) => [v.price ?? null, v.stock_level])).toEqual([[21, 8], [null, 0], [25, 1], [25, 2]]);
      expect(t.product(p).variants.results.at(-1).active).toBe(false);
    }
  });
  it('keep the stock they waited with when it’s the seller who puts them on sale', async () => {
    const settings: Obj = {};
    const t = setup(settings);
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    await t.review(p, 'approve');
    const form = async () => draftOf((await t.detail(p)) as Listing);
    // from one to versions, and back
    await t.save(p, { ...LAMP, price: '', stock: null, options: [{ name: 'Size', values: ['S', 'M'] }], variants: [{ key: 's', price: 30, stock: 2 }, { key: 'm', price: 80, stock: 7 }] });
    settings.listing_review = 'none';
    await t.save(p, bodyOf(await form(), false));
    expect((await t.detail(p)).variant_rows).toMatchObject([{ price: 30, stock: 2 }, { price: 80, stock: 7 }]);
    settings.listing_review = 'all';
    await t.save(p, { ...LAMP, options: [], stock: 9 });
    settings.listing_review = 'none';
    await t.save(p, bodyOf(await form(), false));
    expect(t.product(p)).toMatchObject({ stock_tracking: true, stock_level: 9 });
  });
  it('are counted before they’re made', async () => {
    const t = setup();
    // 9,000 choices three times is 729 billion versions
    const options = ['A', 'B', 'C'].map((name) => ({ name, values: Array.from({ length: 9000 }, (_, i) => `${i}`) }));
    expect((await t.save(null, { ...LAMP, options })).errors!.options).toMatch(/more than 100 versions/);
    const repeated = [{ name: 'Size', values: [...Array.from({ length: 150 }, () => 'S'), 'M'] }];
    expect((await t.detail((await t.save(null, { ...LAMP, options: repeated })).id!)).options).toEqual([{ name: 'Size', values: ['S', 'M'] }]);
  });
  it('refuses options that make no sense', async () => {
    const t = setup();
    for (const options of [[{ name: '', values: ['S'] }], [{ name: 'Size', values: [] }], [{ name: 'A', values: ['1'] }, { name: 'a', values: ['1'] }], [{ name: 'A', values: Array.from({ length: 101 }, (_, i) => `${i}`) }]]) {
      expect((await t.save(null, { ...LAMP, options })).errors).toHaveProperty('options');
    }
  });
});

describe('stock and price', () => {
  it('doesn’t put back what sold while the seller was typing', async () => {
    const t = setup();
    const r = await t.save(null, LAMP);
    t.product(r.id!).stock_level = 3; // two sold; the seller saw 5 and types 10
    await quickEdit(t.swell, t.me(), r.id!, { stock: 10, was: 5 }, 'USD');
    expect(t.product(r.id!).stock_level).toBe(8);
    await t.save(r.id!, { ...LAMP, stock: 8, was: 8 });
    expect(t.product(r.id!).stock_level).toBe(8);
  });
  it('can be changed when more were sold than there were', async () => {
    const t = setup({ listing_review: 'none' });
    for (const body of [LAMP, { ...LAMP, sku: 'L2', stock: null, options: [{ name: 'Size', values: ['S'] }], variants: [{ key: 's', stock: 5 }] }]) {
      const p = (await t.save(null, { ...body, submit: true })).id!;
      const it = () => t.product(p).variants?.results?.[0] ?? t.product(p);
      it().stock_level = -2;
      const d = draftOf((await t.detail(p)) as Listing);
      expect((await t.save(p, bodyOf({ ...d, price: '60' }, false))).errors).toBeUndefined();
      expect((await t.row({ sku: body.sku, price: '70' })).errors).toBeUndefined();
      expect([t.product(p).price, it().stock_level]).toEqual([70, -2]);
      expect((await t.save(p, { stock: -3, was: -2, variants: [{ key: 's', stock: -3, was: -2 }] })).errors).toBeDefined();
      await t.save(p, { stock: 3, was: -2, variants: [{ key: 's', stock: 3, was: -2 }] });
      expect(it().stock_level).toBe(3);
    }
  });
  it('shows the lowest price of versions that each have their own, also while others wait', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, price: '', stock: null, options: [{ name: 'Size', values: ['S', 'M'] }], variants: [{ key: 's', price: 20, stock: 1 }, { key: 'm', price: 25, stock: 1 }], submit: true })).id!;
    await t.review(p, 'approve');
    await t.row({ sku: 'L1', price: '55' });
    expect(t.product(p).price).toBe(20);
    // S costs more from now on. L is new, and costs what the listing does.
    const d = draftOf((await t.detail(p)) as Listing);
    await t.save(p, changesIn({ ...d, price: '15', options: [{ ...d.options[0]!, values: ['S', 'M', 'L'] }], versions: { ...d.versions, s: { ...d.versions.s!, price: '40' }, l: { ...d.versions.s!, id: null, price: '', stock: '4', was: null } } }, d, false));
    expect(t.product(p).price).toBe(25);
    expect((await t.detail(p)).price).toBe(15);
    await t.review(p, 'approve');
    expect(t.product(p).price).toBe(15);
    expect((await t.detail(p)).variant_rows).toMatchObject([{ price: 40, stock: 1 }, { price: 25, stock: 1 }, { price: null, stock: 4 }]);
  });
  it('keeps a sale price when each version has the same price of its own', async () => {
    const t = setup({ listing_review: 'none' });
    const p = (await t.save(null, { ...LAMP, price: 50, sale_price: 40, stock: null, options: [{ name: 'Size', values: ['S', 'M'] }], variants: [{ key: 's', price: 50, stock: 1 }, { key: 'm', price: 50, stock: 1 }], submit: true })).id!;
    const d = draftOf((await t.detail(p)) as Listing);
    expect((await t.save(p, bodyOf({ ...d, weight: '3' }, false))).errors).toBeUndefined();
    expect(t.product(p)).toMatchObject({ sale: true, sale_price: 40 });
    expect((await t.save(p, bodyOf({ ...d, sale_price: '60' }, false))).errors).toHaveProperty('sale_price');
  });
  it('edits the price in place and ends a sale that no longer is one', async () => {
    const t = setup();
    const r = await t.save(null, { ...LAMP, sale_price: 40 });
    expect(t.product(r.id!)).toMatchObject({ sale: true, sale_price: 40 });
    expect(await quickEdit(t.swell, t.me(), r.id!, { price: '1200.00' }, 'USD')).toMatchObject({ row: { price: 1200, sale_price: 40 } });
    await quickEdit(t.swell, t.me(), r.id!, { price: 30 }, 'USD');
    expect(t.product(r.id!)).toMatchObject({ price: 30, sale: false, sale_price: null });
    // the seller area sends plain digits: read here, 12,50 would be 1250; and a tenth of a cent is no price
    for (const price of ['', 0, -1, 'abc', '12,50', '1.200,00', 0.001]) expect((await quickEdit(t.swell, t.me(), r.id!, { price }, 'USD')).errors).toHaveProperty('price');
    expect((await t.save(null, { ...LAMP, price: 10, sale_price: 10 })).errors).toHaveProperty('sale_price');
  });
});

describe('changes to a listing on sale', () => {
  const live = async (t: ReturnType<typeof setup>) => {
    const r = await t.save(null, { ...LAMP, submit: true });
    await syncProduct(t.swell, t.product(r.id!));
    await t.review(r.id!, 'approve');
    return r.id!;
  };
  it('changes price and stock now, and the rest once approved', async () => {
    const t = setup();
    const p = await live(t);
    expect(await t.save(p, { ...LAMP, price: 60, was: 5, stock: 4 })).toMatchObject({ status: 'live', pending: false });
    expect(t.product(p)).toMatchObject({ price: 60, stock_level: 4 });
    expect(await t.save(p, { ...LAMP, name: 'Better lamp', department_id: DEPT2, images: [{ id: id('2') }], was: 4, stock: 4 })).toMatchObject({ status: 'live', pending: true });
    expect(t.product(p)).toMatchObject({ name: 'Ship’s lamp', active: true, category_id: DEPT });
    expect(await t.detail(p)).toMatchObject({ name: 'Better lamp', pending: true, live: { name: 'Ship’s lamp' } });
    await t.review(p, 'approve');
    expect(t.product(p)).toMatchObject({ name: 'Better lamp', category_id: DEPT2, slug: 'ships-lamp', images: [{ file: { id: id('2') } }] });
    expect(t.app(p).pending_changes).toBeNull();
    expect(t.links(p).sort()).toEqual([DEPT2, PAGE].sort());
  });
  it('stays on sale when its changes are sent back', async () => {
    const t = setup();
    const p = await live(t);
    await t.save(p, { ...LAMP, name: 'CHEAP!!!' });
    expect((await t.review(p, 'changes')).errors).toHaveProperty('note');
    expect(await t.review(p, 'changes', 'No shouting, please.')).toEqual({ status: 'live' });
    expect(t.product(p)).toMatchObject({ active: true, name: 'Ship’s lamp' });
    expect(t.app(p)).toMatchObject({ review_note: 'No shouting, please.', changes_status: 'sent_back' });
    expect(await t.detail(p)).toMatchObject({ status: 'live', pending: true, sent_back: true, name: 'CHEAP!!!' });
    await t.act(p, 'discard');
    expect(t.app(p)).toMatchObject({ pending_changes: null, changes_status: null, review_note: null });
  });
  it('asks the store again only about what’s new', async () => {
    const t = setup();
    const p = await live(t);
    await t.save(p, { ...LAMP, name: 'CHEAP!!!' });
    await t.review(p, 'changes', 'No shouting, please.');
    expect(await t.save(p, { ...LAMP, name: 'CHEAP!!!', price: 45 })).toMatchObject({ pending: false });
    expect(t.product(p).price).toBe(45);
    expect(t.app(p)).toMatchObject({ changes_status: 'sent_back', pending_changes: { name: 'CHEAP!!!' } });
    expect(await t.save(p, { ...LAMP, name: 'Cheap lamp' })).toMatchObject({ pending: true });
    expect(t.app(p).changes_status).toBe('in_review');
  });
  it('can be approved after the department they move to was deleted', async () => {
    const t = setup();
    const p = await live(t);
    await t.save(p, { ...LAMP, name: 'Better lamp', department_id: DEPT2 });
    t.fake.db.categories = t.fake.db.categories!.filter((c) => c.id !== DEPT2);
    await t.review(p, 'approve');
    expect(t.product(p)).toMatchObject({ name: 'Better lamp', category_id: DEPT });
    expect(t.links(p)).not.toContain(DEPT2);
  });
  it('can be approved again after it stopped half-way', async () => {
    let broken = '';
    const t = setup({}, {}, (method, url) => (broken && method !== 'GET' && url.startsWith(broken) ? new Error('timeout') : null));
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    await t.review(p, 'approve');
    await t.save(p, { ...LAMP, stock: null, options: [{ name: 'Size', values: ['S', 'M'] }], variants: [{ key: 's', price: 30, stock: 2 }, { key: 'm', price: 80, stock: 7 }] });
    for (broken of ['/products:variants', '/products:stock']) {
      await expect(t.review(p, 'approve')).rejects.toThrow('timeout');
      expect(t.app(p).changes_status).toBe('in_review');
    }
    broken = '';
    await t.review(p, 'approve');
    expect(t.app(p)).toMatchObject({ pending_changes: null, changes_status: null });
    expect((await t.detail(p)).variant_rows).toMatchObject([{ price: 30, stock: 2 }, { price: 80, stock: 7 }]);
  });
  it('takes only what the seller changed: the store’s own changes since then stay', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    await t.review(p, 'approve');
    await t.save(p, { ...LAMP, weight: 3 });
    const mine = { name: 'Lamp, brass', description: '<p>Solid brass, <a href="/care">care</a>.</p>' };
    Object.assign(t.product(p), mine);
    expect(await t.detail(p)).toMatchObject({ name: 'Lamp, brass', weight: 3, live: { weight: 2 } });
    await t.review(p, 'approve');
    expect(t.product(p)).toMatchObject({ ...mine, shipment_weight: 3 });
    expect(t.fake.db['apps/seller_desk/listing-reviews']!.at(-1)).toMatchObject({ product_name: 'Lamp, brass' });
  });
  it('can’t slip changes past review by hiding the listing first', async () => {
    const t = setup();
    const p = await live(t);
    await t.act(p, 'hide');
    expect(t.product(p).active).toBe(false);
    expect(await t.save(p, { ...LAMP, name: 'Something else' })).toMatchObject({ status: 'hidden', pending: true });
    await t.act(p, 'show');
    expect(t.product(p)).toMatchObject({ active: true, name: 'Ship’s lamp' });
  });
  it('keeps a hidden listing hidden when its changes are looked at, and remembers each decision', async () => {
    const t = setup();
    const p = await live(t);
    await t.act(p, 'hide');
    await t.save(p, { ...LAMP, name: 'Better lamp' });
    expect(await t.review(p, 'changes', 'Shorter, please.')).toEqual({ status: 'hidden' });
    await t.save(p, { ...LAMP, name: 'Best lamp' });
    expect(await t.review(p, 'approve')).toEqual({ status: 'hidden' });
    expect(t.product(p)).toMatchObject({ name: 'Best lamp', active: false });
    expect(t.fake.db['apps/seller_desk/listing-reviews']!.map((r) => [r.decision, r.product_name, r.on_sale, r.note])).toEqual([['approve', 'Ship’s lamp', true, null], ['changes', 'Ship’s lamp', false, 'Shorter, please.'], ['approve', 'Best lamp', false, null]]);
  });
  it('stays down when the store took it down', async () => {
    const t = setup();
    const p = await live(t);
    await t.review(p, 'hide', 'Recalled');
    expect((await t.act(p, 'show')).errors).toHaveProperty('_form');
    await t.review(p, 'show');
    expect(t.product(p).active).toBe(true);
  });
  it('goes back to where it was when the store puts it back', async () => {
    const t = setup();
    const waiting = (await t.save(null, { ...LAMP, submit: true })).id!;
    await t.review(waiting, 'hide');
    // nobody approved it yet, so its words don't wait behind older ones
    expect(await t.save(waiting, { ...LAMP, name: 'Better lamp' })).toMatchObject({ status: 'hidden', pending: false });
    expect(await t.review(waiting, 'show')).toEqual({ status: 'in_review' });
    expect(t.product(waiting)).toMatchObject({ name: 'Better lamp', active: false });
    await t.review(waiting, 'approve');
    // its seller had taken it off sale; taken down twice, it's still that
    await t.act(waiting, 'hide');
    await t.review(waiting, 'hide');
    await t.review(waiting, 'hide', 'Really');
    expect(await t.review(waiting, 'show')).toEqual({ status: 'hidden' });
    expect(t.app(waiting)).toMatchObject({ hidden_by: null, status_before: null });
    expect(t.product(waiting).active).toBe(false);
    expect(await t.act(waiting, 'show')).toEqual({ status: 'live' });
  });
  it('stays hidden, with the note of a take-down, whatever becomes of its seller’s edits', async () => {
    const t = setup();
    const p = await live(t);
    await t.act(p, 'hide');
    await t.save(p, { ...LAMP, name: 'Better' });
    await t.review(p, 'hide', 'Recalled');
    await t.act(p, 'discard');
    expect((await t.detail(p)).note).toBe('Recalled');
    await t.save(p, { ...LAMP, name: 'Better' });
    // its seller had taken it off sale before the store did
    expect(await t.review(p, 'approve')).toEqual({ status: 'hidden' });
    expect(t.product(p)).toMatchObject({ name: 'Better', active: false });
    expect(await t.act(p, 'show')).toEqual({ status: 'live' });
  });
  it('isn’t switched on again by a save when the store has just switched it off in the product editor', async () => {
    for (const listing_review of ['all', 'none']) {
      const t = setup({ listing_review });
      const p = await live(t);
      t.product(p).active = false;
      await t.save(p, { ...LAMP, price: 60 });
      expect(t.product(p)).toMatchObject({ active: false, price: 60 });
    }
  });
  it('is saved by one at a time', async () => {
    const t = setup();
    const p = await live(t);
    // the store is approving it right now
    await t.swell.post('/apps/seller_desk/locks', { key: `listing:${p}` });
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      const both = Promise.all([t.save(p, { ...LAMP, price: 60 }), t.act(p, 'hide')]);
      await vi.advanceTimersByTimeAsync(5000);
      for (const { errors } of await both) expect(errors!._form).toMatch(/Try again in a moment/);
    } finally {
      vi.useRealTimers();
    }
    expect(t.product(p)).toMatchObject({ active: true, price: 50 });
  });
  it('frees its SKU and address when deleted, and keeps the record', async () => {
    const t = setup();
    const p = await live(t);
    await t.act(p, 'delete');
    expect(t.product(p)).toMatchObject({ archived: true, active: false, sku: null });
    expect(await readOwn(t.swell, t.me(), p)).toBeNull();
    expect(t.product((await t.save(null, LAMP)).id!).slug).toBe('ships-lamp');
  });
});

describe('what the store adds in its own editor', () => {
  it('doesn’t keep a seller from changing the price when their department was switched off', async () => {
    const t = setup({ listing_review: 'none' });
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    t.fake.db.categories![0]!.active = false;
    expect((await t.save(p, { ...LAMP, price: 60 })).errors).toBeUndefined();
    expect(t.product(p)).toMatchObject({ price: 60, category_id: DEPT });
    expect((await t.save(null, { ...LAMP, sku: '' })).errors).toEqual({ department_id: 'Choose a department.' });
  });
  it('survives a seller’s price change', async () => {
    const t = setup({ listing_review: 'none' });
    const p = (await t.save(null, { ...LAMP, stock: null, options: [{ name: 'Color', values: ['Red'] }], submit: true })).id!;
    const [color] = t.product(p).options;
    const added = {
      description: '<h2>Care</h2><p>Wipe with a <a href="/pages/care">dry cloth</a>.</p><ol><li>Unplug</li><li>Wipe</li></ol>',
      images: Array.from({ length: 15 }, (_, i) => ({ id: `i${i}`, caption: null, file: { id: String(i + 10).padStart(24, '0'), url: `https://cdn/${i}.jpg` } })),
      options: [{ ...color, input_type: 'swatch', values: [{ ...color.values[0], color: '#c00', price: 5 }] }, { id: 'o2', name: 'Engraving', input_type: 'short_text' }, { id: 'o3', name: 'Finish', variant: true, active: false, values: [{ id: 'v3', name: 'Matt' }] }],
    };
    Object.assign(t.product(p), structuredClone(added));
    const d = await t.detail(p);
    expect((await t.save(p, { ...d, price: 55, variants: d.variant_rows })).errors).toBeUndefined();
    expect(t.product(p)).toMatchObject({ price: 55, ...added });
    // what the seller does change keeps what they don't see
    await t.save(p, { ...d, price: 55, options: [{ name: 'Color', values: ['Red', 'Blue'] }], variants: [] });
    expect(t.product(p)).toMatchObject({ description: added.description, options: [{ input_type: 'swatch', values: [added.options[0]!.values![0]!, { name: 'Blue' }] }, added.options[1]!, added.options[2]!] });
  });
});

describe('products the store edits itself', () => {
  const add = (t: ReturnType<typeof setup>, more: Obj) => {
    const p = { id: id('9'), name: 'Buoy', active: true, $app: { seller_desk: { seller_id: A } }, ...more };
    (t.fake.db.products ??= []).push(p);
    return p;
  };
  it('takes on a product given to a seller', async () => {
    const t = setup();
    expect(await syncProduct(t.swell, add(t, {}))).toBe(true);
    expect(t.product(id('9'))).toMatchObject({ active: true, attributes: { sold_by: 'North Pier' }, $app: { seller_desk: { listing_status: 'live' } } });
    expect(t.links(id('9'))).toEqual([PAGE]);
    expect(await syncProduct(t.swell, t.product(id('9')))).toBe(false);
  });
  it('reads the store’s own on and off switch', async () => {
    const t = setup();
    const p = add(t, { active: false, attributes: { sold_by: 'North Pier' }, $app: { seller_desk: { seller_id: A, listing_status: 'live' } } });
    await syncProduct(t.swell, p);
    expect(t.app(p.id)).toMatchObject({ listing_status: 'hidden', hidden_by: 'store' });
    Object.assign(t.product(p.id), { active: true });
    await syncProduct(t.swell, t.product(p.id));
    expect(t.app(p.id)).toMatchObject({ listing_status: 'live', hidden_by: null });
    expect(t.fake.db['apps/seller_desk/listing-reviews']!.map((r) => r.decision)).toEqual(['hide', 'show']);
  });
  it('doesn’t mistake an away shop for a listing taken down', async () => {
    const t = setup({}, { status: 'away', listings_state: 'closed:North Pier' });
    const p = add(t, { active: false, attributes: { sold_by: 'North Pier' }, $app: { seller_desk: { seller_id: A, listing_status: 'live' } } });
    await syncProduct(t.swell, p);
    expect(t.app(p.id).listing_status).toBe('live');
    // and back: its listings are switched on a batch at a time
    t.me().status = 'active';
    await syncProduct(t.swell, t.product(p.id));
    expect(t.app(p.id).listing_status).toBe('live');
  });
  it('isn’t misled by an event that arrives after the listing was approved', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    await t.review(p, 'approve');
    await syncProduct(t.swell, t.product(p)); // for `product.created`, off sale at the time
    expect(t.product(p)).toMatchObject({ active: true, $app: { seller_desk: { listing_status: 'live', hidden_by: null } } });
  });
});

describe('import', () => {
  it('knows a listing by the SKU the store gave it, and leaves that as it is', async () => {
    const t = setup({ listing_review: 'none' });
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    t.product(p).sku = 'STORE-9';
    await t.save(p, { ...LAMP, sku: 'STORE-9', price: 60 });
    expect(await t.row({ sku: 'STORE-9', price: '61' })).toMatchObject({ id: p, made: false });
    expect(t.product(p)).toMatchObject({ sku: 'STORE-9', price: 61 });
  });
  it('doesn’t make a listing of a SKU that’s a version of one', async () => {
    const t = setup({ listing_review: 'none' });
    const shirt = { ...LAMP, name: 'Shirt', sku: '', stock: null, options: [{ name: 'Size', values: ['S'] }], variants: [{ key: 's', sku: 'SH-S', stock: 1 }] };
    // one that was deleted doesn't count
    await t.act((await t.save(null, shirt)).id!, 'delete');
    expect(await t.row({ sku: 'SH-S', name: 'Shirt' })).toMatchObject({ made: true });
    t.fake.db.products!.pop();
    await t.save(null, shirt);
    expect((await t.row({ sku: 'SH-S', name: 'Shirt', price: '55' })).errors).toEqual({ sku: 'This SKU is a version of “Shirt”. Change it on that listing.' });
    expect(t.fake.db.products).toHaveLength(2);
  });
  it('makes drafts, updates by SKU, and says what it couldn’t use', async () => {
    const { row, ...t } = setup();
    const made = await row({ sku: 'X1', name: 'Torch', price: '12.50', stock: '7', department: 'Lighting > Lamps', description: 'A bright torch.' });
    expect(made).toMatchObject({ made: true, notes: [] });
    expect(t.product(made.id!)).toMatchObject({ price: 12.5, stock_level: 7, category_id: DEPT2, active: false, $app: { seller_desk: { listing_status: 'draft' } } });
    const again = await row({ sku: 'X1', price: '15', department: 'Boats' });
    expect(again).toMatchObject({ made: false, id: made.id, notes: ['No department called “Boats”.'] });
    expect(t.product(made.id!)).toMatchObject({ name: 'Torch', price: 15, stock_level: 7, category_id: DEPT2 });
    expect((await row({ sku: 'X2', price: '5' })).errors).toHaveProperty('name');
  });
  it('leaves changes that wait, or were sent back, as they are', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    await t.review(p, 'approve');
    const images = [{ id: id('2'), caption: 'Better' }, { id: id('1'), caption: 'Front' }];
    await t.save(p, { ...LAMP, images });
    await t.row({ sku: 'L1', price: '55' });
    expect(t.app(p)).toMatchObject({ changes_status: 'in_review', pending_changes: { images } });
    await t.review(p, 'changes', 'A sharper photo, please.');
    await t.row({ sku: 'L1', price: '60' });
    expect(t.app(p)).toMatchObject({ changes_status: 'sent_back', pending_changes: { images } });
    expect(t.product(p).price).toBe(60);
  });
  it('asks the store nothing when the same words come in again', async () => {
    const t = setup();
    const p = (await t.save(null, { ...LAMP, submit: true })).id!;
    await t.review(p, 'approve');
    const row = { sku: 'L1', name: 'Lamp  of brass', description: 'A great  lamp for a boat\n* Oil\n* Electric\nNo wick' };
    await t.row(row);
    expect(t.app(p).pending_changes).toMatchObject({ changed: ['name', 'description'] });
    await t.review(p, 'approve');
    await t.row({ ...row, price: '21' });
    expect(t.app(p).pending_changes).toBeNull();
    expect(t.product(p).price).toBe(21);
  });
  it('says which price and stock it didn’t use on a listing with versions', async () => {
    const t = setup();
    const sizes = { ...LAMP, stock: null, options: [{ name: 'Size', values: ['S', 'M'] }] };
    const p = (await t.save(null, { ...sizes, variants: [{ key: 's', price: 20, stock: 1 }, { key: 'm', stock: 1 }] })).id!;
    expect((await t.row({ sku: 'L1', price: '55', stock: '99' })).notes).toEqual([expect.stringMatching(/price of their own/), expect.stringMatching(/stock wasn’t changed/)]);
    expect(await t.detail(p)).toMatchObject({ price: 55, variant_rows: [{ price: 20, stock: 1 }, { price: null, stock: 1 }] });
    await t.save(null, { ...sizes, sku: 'L2', variants: [] });
    expect((await t.row({ sku: 'L2', price: '55' })).notes).toEqual([]);
  });
});

// seller-area/screens/editor.tsx keeps what's typed as a Draft and sends it with bodyOf
describe('the form a seller edits a listing in', () => {
  const SIZES = { ...LAMP, sku: '', stock: null, options: [{ name: 'Size', values: ['S', 'M'] }], variants: [{ key: 's', price: 20, stock: 5 }, { key: 'm', price: 22, stock: 5 }], submit: true };
  const typed = (d: Draft, versions: Record<string, Obj>): Draft => ({ ...d, versions: Object.fromEntries(Object.entries(d.versions).map(([k, v]) => [k, { ...v, ...versions[k] }])) });
  const open = async (t: ReturnType<typeof setup>, body: Obj) => {
    const p = (await t.save(null, body)).id!;
    const read = async () => (await t.detail(p)) as Listing;
    return { p, read, d: draftOf(await read()), stock: async () => { const l = await read(); return l.variant_rows.length ? l.variant_rows.map((v) => v.stock) : l.stock; } };
  };
  it('adds a stock change once, however often it’s saved', async () => {
    const t = setup({ listing_review: 'none' });
    for (const [body, change, stock] of [[{ ...LAMP, submit: true }, (d: Draft) => ({ ...d, stock: '8' }), 8], [SIZES, (d: Draft) => typed(d, { s: { stock: '8' } }), [8, 5]]] as const) {
      const { p, d, ...form } = await open(t, body);
      const sent = change(d);
      await t.save(p, bodyOf(sent, false));
      // typed while that was being saved, so the listing isn't read into the form again
      const next = afterSave({ ...sent, name: 'Brass lamp' }, sent);
      await t.save(p, bodyOf(next, false));
      expect(await form.stock()).toEqual(stock);
      await t.save(p, bodyOf(afterSave(next, next), true));
      expect(await form.stock()).toEqual(stock);
      expect(t.product(p).name).toBe('Brass lamp');
    }
  });
  it('goes on from the stock there is after a save that stopped half-way', async () => {
    let broken = false;
    const t = setup({ listing_review: 'none' }, {}, (method, url, data) => (broken && method === 'PUT' && url.startsWith('/products:variants/') && data.price === 23 ? new Error('timeout') : null));
    const { p, d, read, stock } = await open(t, SIZES);
    const sent = typed(d, { s: { stock: '8' }, m: { price: '23', stock: '4' } });
    broken = true;
    await expect(t.save(p, bodyOf(sent, false))).rejects.toThrow();
    broken = false;
    expect(await stock()).toEqual([8, 5]);
    const again = afterTrouble(sent, d, await read());
    expect(again.versions).toMatchObject({ s: { stock: '8', was: 8 }, m: { price: '23', stock: '4', was: 5 } });
    await t.save(p, bodyOf(again, false));
    expect(await stock()).toEqual([8, 4]);
    // a number nobody touched follows what sells
    t.product(p).variants.results[0].stock_level = 2;
    expect(afterTrouble(d, d, await read()).versions).toMatchObject({ s: { stock: '2', was: 2 }, m: { stock: '4', was: 4 } });
  });
  it('sends all that may be missing after a save that got through without an answer', async () => {
    const settings: Obj = {};
    const t = setup(settings);
    const { p, d: was, read } = await open(t, SIZES);
    await t.review(p, 'approve');
    const l = { ...was.versions.s!, id: null, price: '30', stock: '7', was: null };
    const wide = { ...was, name: 'Brass lamp', options: [{ ...was.options[0]!, values: ['S', 'M', 'L'] }], versions: { ...was.versions, l } };
    await t.save(p, changesIn(wide, draftOf(await read()), false));
    // L waits, with a price and a stock. Reviews are switched off, and the next save dies when L is made, its price still to come.
    settings.listing_review = 'none';
    const d = draftOf(await read());
    const sent = { ...d, name: 'Lamp of brass' };
    await t.save(p, changesIn(sent, d, false));
    Object.assign(t.product(p).variants.results[2], { price: null, stock_level: 0 });
    const now = await read();
    // the name is put back as it was
    await t.save(p, changesIn(afterTrouble({ ...sent, name: d.name }, d, now), perhapsSaved(d, sent, now), false));
    expect(await t.detail(p)).toMatchObject({ name: 'Brass lamp', variant_rows: [{ price: 20, stock: 5 }, { price: 22, stock: 5 }, { price: 30, stock: 7 }] });
  });
  it('reads choices the way the server keeps them, so what’s typed for a version finds it', async () => {
    const t = setup({ listing_review: 'none' });
    const { p, d } = await open(t, SIZES);
    expect(choicesIn('Extra  large, <5 cm>;\n ,S')).toEqual(['Extra large', '5 cm', 'S']);
    const wide = { ...d, options: [{ ...d.options[0]!, values: choicesIn('Extra  large, <5 cm>') }], counted: true };
    await t.save(p, changesIn({ ...wide, versions: Object.fromEntries(versionsOf(wide).map((v, i) => [v.key, { ...v.v, price: '9', stock: String(i + 1) }])) }, d, false));
    expect((await t.detail(p)).variant_rows).toMatchObject([{ key: 'extra large', price: 9, stock: 1 }, { key: '5 cm', price: 9, stock: 2 }]);
  });
  it('asks for a number that was left out, also in a draft opened again', async () => {
    const t = setup({ listing_review: 'none' });
    expect((await t.save(null, bodyOf({ ...draftOf(null), name: 'Lamp' }, true))).errors).toHaveProperty('stock');
    const { p, d } = await open(t, { ...LAMP, stock: '', counted: true });
    expect(d).toMatchObject({ counted: true, stock: '' });
    expect((await t.save(p, bodyOf(d, true))).errors).toEqual({ stock: 'Enter how many you have, or 0.' });
    await t.save(p, bodyOf({ ...d, counted: false }, false));
    expect(draftOf((await t.detail(p)) as Listing).counted).toBe(false);
  });
  it('stays as it is on screen when the listing is read again', async () => {
    const { d, read } = await open(setup(), { ...SIZES, submit: false });
    const again = draftOf({ ...(await read()), sku: 'NEW' }, { ...d, name: `${d.name} ` });
    expect(again).toMatchObject({ name: 'Ship’s lamp ', sku: 'NEW', options: [{ key: d.options[0]!.key }], images: [{ key: d.images[0]!.key }] });
  });
});

describe('words and pictures', () => {
  it('turns text into safe HTML and back', () => {
    const text = 'Made by **hand** & heart.\nIn Porto.\n\n- One\n- <script>alert(1)</script>\n\nEnd';
    const html = textToHtml(text);
    expect(html).toBe('<p>Made by <strong>hand</strong> &amp; heart.<br>In Porto.</p><ul><li>One</li><li>&lt;script&gt;alert(1)&lt;/script&gt;</li></ul><p>End</p>');
    expect(htmlToText(html)).toBe(text);
    expect(htmlToText('<h2>Care</h2>\n<p>Wipe&nbsp;dry &#8212; &#x2764;</p><style>p{}</style>')).toBe('Care\n\nWipe dry — ❤');
    // spaces and lines inside bold words, which stars around them would show
    expect(htmlToText('<p><strong>Care: </strong>wipe dry.<b>&nbsp;Never</b> wash.<strong> </strong></p><p><strong>One<br>Two</strong></p>')).toBe('**Care:** wipe dry. **Never** wash.\n\n**One**\n**Two**');
  });
  it('goes by the bytes, not the name, and refuses SVG', () => {
    const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
    expect(imageType(bytes('\xff\xd8\xff\xe0'))?.type).toBe('image/jpeg');
    expect(imageType(bytes('RIFF0000WEBP'))?.type).toBe('image/webp');
    expect(imageType(bytes('<svg onload=alert(1)>'))).toBeNull();
  });
});
