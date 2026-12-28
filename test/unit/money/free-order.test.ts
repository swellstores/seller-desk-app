// An order with nothing to pay (a 100% coupon, a free item) never becomes `paid` in Swell. Its seller still has to hear of it.
import { afterEach, expect, it, vi } from 'vitest';
import dailyCheck from '../../../functions/daily-check';
import { config as orderSync } from '../../../functions/order-sync';
import { syncOrder } from '../../../functions/lib/orders';
import { readSettings } from '../../../functions/lib/settings';
import { functionsApi } from '../../../functions/lib/write';
import { fakeSwell, matches, requestFor } from '../../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());

const [A, P1, O] = ['a', '1', 'c'].map((c) => c.repeat(24)) as [string, string, string];
const NOW = Date.now();

it('gives the seller an order the shopper got free with a coupon', async () => {
  const order = {
    id: O, number: '1042', currency: 'USD', status: 'delivery_pending', draft: false, paid: false, payment_total: 0, grand_total: 0, payment_balance: 0, refund_total: 0, shipment_total: 0, coupon_code: 'GIFT100',
    items: [{ id: 'i1', product_id: P1, product_name: 'Lamp', delivery: 'shipment', price: 60, quantity: 1, quantity_canceled: 0, quantity_returned: 0, quantity_delivered: 0, price_total: 60, discount_total: 60, tax_total: 0, return_price_total: 0 }],
    date_created: new Date(NOW - 5 * 3_600_000).toISOString(),
  };
  const fake = fakeSwell({ db: { orders: [order], products: [{ id: P1, name: 'Lamp', $app: { seller_desk: { seller_id: A } } }], 'apps/seller_desk/sellers': [{ id: A, name: 'North Pier', status: 'active' }] } });
  // no event wakes order-sync …
  const woken = matches(order, orderSync.model!.conditions as any);
  // … the daily check doesn't find it …
  await dailyCheck(requestFor(fake, {}) as any);
  const found = fake.writes(`/orders/${O}`).length > 0;
  // … and the calculation itself turns it away
  const answer = await syncOrder({ swell: functionsApi(fake.swell), settings: readSettings({}), now: NOW }, O);
  expect({ woken, found, state: answer.state, parts: (fake.db['apps/seller_desk/seller-orders'] ?? []).length }).toEqual({ woken: true, found: true, state: 'divided', parts: 1 });
});
