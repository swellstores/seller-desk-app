// What the tests of listings share: one seller, two departments, three photos
import { importRow, listingAction, listingDetail, quickEdit, readOwn, reviewListing, saveListing, syncProduct } from '../../functions/lib/listings';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import { editDetail, departments } from '../../functions/lib/listings';
import { fakeSwell, type FakeOptions } from './fake-swell';

export const NOW = Date.parse('2027-01-06T12:00:00Z');
export const id = (c: string) => c.repeat(24);
export const [A, B, PAGE, DEPT, DEPT2] = [id('a'), id('b'), id('e'), id('d'), id('c')] as [string, string, string, string, string];
export const SELLERS = 'apps/seller_desk/sellers';
const file = (n: string, seller: string) => ({ id: id(n), url: `https://cdn/${n}.jpg`, seller_desk_seller_id: seller });

export function setup(settings: Obj = {}, seller: Obj = {}, more: { db?: Obj; fail?: FakeOptions['fail'] } = {}) {
  const fake = fakeSwell({ fail: more.fail, db: {
    [SELLERS]: [{ id: A, name: 'North Pier', slug: 'north-pier', sku_prefix: 'NORTH-PIER', status: 'active', category_id: PAGE, listings_state: 'open:North Pier', ...seller }],
    categories: [{ id: DEPT, name: 'Lighting', active: true }, { id: DEPT2, name: 'Lamps', parent_id: DEPT, active: true }, { id: PAGE, name: 'North Pier', active: true, $app: { seller_desk: { seller_id: A } } }],
    ':files': [file('1', A), file('2', A), file('4', A)],
    ...more.db,
  } });
  const swell = functionsApi(fake.swell);
  const me = () => fake.find(SELLERS, A)!;
  const s = () => readSettings({ sellers: settings });
  const app = (pid: string) => fake.find('products', pid)!.$app.seller_desk;
  return {
    fake, swell, me, s, app,
    save: (pid: string | null, body: Obj) => saveListing(swell, s(), me(), pid, body, 'USD', NOW),
    act: (pid: string, action: string) => listingAction(swell, s(), me(), pid, action, NOW),
    review: (pid: string, d: 'approve' | 'changes' | 'hide' | 'show', note = '') => reviewListing(swell, pid, d, note, NOW),
    quick: (pid: string, body: Obj) => quickEdit(swell, me(), pid, body, 'USD'),
    row: async (row: Obj) => importRow(swell, s(), me(), row, 'USD', await departments(swell), NOW),
    detail: async (pid: string) => (await editDetail(swell, me(), pid))!,
    plainDetail: async (pid: string) => listingDetail(me(), (await readOwn(swell, me(), pid))!),
    product: (pid: string) => fake.find('products', pid)!,
    sync: (pid: string) => syncProduct(swell, { ...fake.find('products', pid)! }),
    // the versions on the product, by their options' values: [price, stock]
    versions: (pid: string) => {
      const p = fake.find('products', pid)!;
      const names = new Map(p.options.flatMap((o: Obj) => o.values.map((v: Obj) => [v.id, v.name])));
      return Object.fromEntries(p.variants.results.map((v: Obj) => [v.option_value_ids.map((x: string) => names.get(x)).sort().join('/'), [v.price ?? null, v.stock_level]]));
    },
  };
}
export const LAMP = { name: 'Ship’s lamp', description: 'Solid brass, made by hand in Maine.', department_id: DEPT, images: [{ id: id('1'), caption: 'Front' }], price: '50', sku: 'L1', stock: 5, was: null, weight: 2 };
// a body as the editor sends it (seller-area/lib/draft.ts), from what the server showed
export const bodyFrom = (d: Obj, over: Obj = {}): Obj => ({
  name: d.name, description: d.description, department_id: d.department_id, images: d.images.map((i: Obj) => ({ id: i.id, caption: i.caption })), options: d.options, weight: d.weight, price: d.price, sale_price: d.sale_price, sku: d.sku,
  stock: d.stock, was: d.stock, variants: d.variant_rows.map((v: Obj) => ({ key: v.key, price: v.price, sku: v.sku, stock: v.stock, was: v.stock, active: v.active })), ...over,
});
