// Swell gives canceled items back to the product's stock unless the write says `$restock: false`. The fake store has no such
// rule, so it's applied here to the write the app made.
import { afterEach, expect, it, vi } from 'vitest';
import { cancelItems } from '../../../functions/lib/area';
import type { Obj } from '../../../functions/lib/util';
import { functionsApi } from '../../../functions/lib/write';
import { fakeSwell } from '../../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());
const [A, P, O, S] = ['a', '9', 'c', '1'].map((c) => c.repeat(24)) as [string, string, string, string];

const stockAfter = (level: number, was: Obj[], write: Obj): number =>
  level + (write.$restock === false ? 0 : (write.items as Obj[] ?? []).reduce((n, i) => n + (i.quantity_canceled ?? 0) - (was.find((w) => w.id === i.id)!.quantity_canceled ?? 0), 0));

it('keeps what the seller doesn’t have off sale', async () => {
  const items = [{ id: 'i1', product_id: P, product_name: 'Lamp', delivery: 'shipment', quantity: 1, quantity_canceled: 0, quantity_delivered: 0 }];
  const fake = fakeSwell({ db: {
    products: [{ id: P, name: 'Lamp', stock_tracking: true, stock_level: 0, $app: { seller_desk: { seller_id: A, listing_status: 'live' } } }],
    orders: [{ id: O, items: structuredClone(items) }],
    'apps/seller_desk/seller-orders': [{ id: S, seller_id: A, order_id: O, status: 'to_ship', currency: 'USD', lines: [{ item_id: 'i1', product_id: P, name: 'Lamp', ships: true, quantity: 1, canceled: 0, returned: 0, shipped: 0 }] }],
  } });
  expect(await cancelItems(functionsApi(fake.swell), { id: A, name: 'North Pier', status: 'active' }, S, { items: [{ item_id: 'i1', quantity: 1 }], reason: 'Broken in the workshop' })).toEqual({ ok: true });
  expect(fake.find('orders', O)!.items[0].quantity_canceled).toBe(1);
  // the last one is broken: the next shopper must not be able to buy it
  expect(stockAfter(0, items, fake.writes(`/orders/${O}`).at(-1)!.data as Obj)).toBe(0);
});
