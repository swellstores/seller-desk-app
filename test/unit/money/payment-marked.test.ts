// Swell marks an order as paid for good once its payments reach its total, and by the same field when the store does it by
// hand. An order that's raised after it was paid, or whose payment is voided, must still count as unpaid.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncOrder } from '../../../functions/lib/orders';
import { readSettings } from '../../../functions/lib/settings';
import { functionsApi } from '../../../functions/lib/write';
import type { Obj } from '../../../functions/lib/util';
import { fakeSwell } from '../../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());

const [A, P1, P2, O] = ['a', '1', '2', 'c'].map((c) => c.repeat(24)) as [string, string, string, string];
const NOW = Date.parse('2027-01-06T12:00:00Z');
const item = (id: string, product_id: string, price: number) => ({ id, product_id, product_name: id, delivery: 'shipment', price, quantity: 1, quantity_canceled: 0, quantity_returned: 0, quantity_delivered: 1, price_total: price, discount_total: 0, tax_total: 0, return_price_total: 0 });

function world() {
  const fake = fakeSwell({
    db: {
      // paid 100 by card: what Swell leaves on the order
      orders: [{ id: O, number: '1042', currency: 'USD', paid: true, payment_marked: true, payment_total: 100, grand_total: 100, payment_balance: 0, refund_total: 0, shipment_total: 0, items: [item('i1', P1, 100)], date_created: '2027-01-06T11:00:00Z' }],
      products: [P1, P2].map((id) => ({ id, name: id, $app: { seller_desk: { seller_id: A } } })),
      'apps/seller_desk/sellers': [{ id: A, name: 'North Pier', status: 'active' }],
    },
  });
  const sync = () => syncOrder({ swell: functionsApi(fake.swell), settings: readSettings({}), now: NOW }, O);
  return { sync, order: fake.find('orders', O)!, part: () => fake.db['apps/seller_desk/seller-orders']!.find((x: Obj) => x.seller_id === A)! };
}

describe('money Swell never received', () => {
  it('holds the seller’s payment when the order was raised after it was paid', async () => {
    const t = world();
    await t.sync();
    expect(t.part()).toMatchObject({ order_hold: null, amounts: { net: 90 } });
    // the store adds an item of 50 in the dashboard; the shopper hasn't paid for it
    Object.assign(t.order, { items: [...t.order.items, item('i2', P2, 50)], grand_total: 150, payment_balance: -50 });
    await t.sync();
    expect(t.part()).toMatchObject({ amounts: { net: 135 }, order_hold: 'order_unpaid' });
  });
  it('holds the seller’s payment when the shopper’s payment was voided', async () => {
    const t = world();
    await t.sync();
    // voiding takes the payment off payment_total; payment_marked stays
    Object.assign(t.order, { payment_total: 0, payment_balance: -100 });
    await t.sync();
    expect(t.part().order_hold).toBe('order_unpaid');
  });
});
