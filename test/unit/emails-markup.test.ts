// A seller’s names and tracking details end up in the store’s own emails (receipt, shipped), whose templates print them as
// they are
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shipOrder } from '../../functions/lib/area';
import type { Obj } from '../../functions/lib/util';
import { functionsApi } from '../../functions/lib/write';
import { fakeSwell } from '../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const id = (c: string) => c.repeat(24);
const [A, DEPT, FILE, O, S1] = [id('a'), id('d'), id('1'), id('c'), id('2')];
const LINK = '<a href="https://evil.example/pay">Payment failed. Pay again</a>';
const SO = 'apps/seller_desk/seller-orders';

function setup() {
  const seller: Obj = { id: A, name: 'North Pier', slug: 'north-pier', sku_prefix: 'NORTH-PIER', status: 'active' };
  const fake = fakeSwell({ db: {
    'apps/seller_desk/sellers': [seller], categories: [{ id: DEPT, name: 'Lighting', active: true }], ':files': [{ id: FILE, url: 'https://cdn/1.jpg', seller_desk_seller_id: A }],
    orders: [{ id: O, items: [{ id: 'i1', product_id: id('9'), product_name: 'Lamp', delivery: 'shipment', quantity: 1 }] }],
    [SO]: [{ id: S1, seller_id: A, order_id: O, status: 'to_ship', lines: [{ item_id: 'i1', name: 'Lamp', ships: true, quantity: 1, canceled: 0, shipped: 0 }] }],
  } });
  return { fake, swell: functionsApi(fake.swell), seller };
}
const TAG = /<\/?[a-z][^>]*>/i;

describe('what a seller types never becomes HTML in the store’s emails', () => {
  it('in a parcel’s carrier, number and link', async () => {
    const t = setup();
    expect(await shipOrder(t.swell, t.seller, S1, { key: 'abcdef12-3456', items: [{ item_id: 'i1', quantity: 1 }], carrier_name: '<b>Your parcel is held</b>', tracking_code: LINK, tracking_url: 'https://evil.example/"><h1>Pay-the-customs-fee</h1><i>' })).toEqual({ ok: true });
    const [s] = t.fake.db.shipments as [Obj];
    expect(s.tracking_url).not.toMatch(/["<>]/);
    expect(s.carrier_name).not.toMatch(TAG);
    expect(s.tracking_code).not.toMatch(TAG);
  });
});
