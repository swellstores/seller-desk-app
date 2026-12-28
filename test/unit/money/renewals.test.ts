// Swell copies an order’s app fields to the subscription bought in it, and the subscription’s to every renewal order. A
// renewal so starts with the first order’s $app.seller_desk.
import { afterEach, expect, it, vi } from 'vitest';
import { A, PA, world, type World } from '../../helpers/world';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const MONTH = 30;
// what the subscription carries: the first order's app fields, as they are when the subscription is made
const carried = (w: World, oid: string) => structuredClone(w.order(oid).$app);
// Swell raises order.paid for it, and order.updated
const markPaid = (w: World, oid: string) => { w.order(oid).payment_marked = true; w.cancel(oid, 0, 0); };

it('a renewal whose card was declined isn’t the seller’s to ship (subscription made after the order was divided)', async () => {
  const w = world();
  const first = w.place([{ product: PA, price: 60 }]);
  await w.settle();
  const $app = carried(w, first);
  expect($app.seller_desk.split).toBe(true);
  await w.days(MONTH);
  const renewal = w.place([{ product: PA, price: 60 }], { subscription_id: 'e'.repeat(24), $app }, false); // declined: nothing paid
  await w.settle();
  expect(w.order(renewal).paid).toBe(false);
  expect(w.part(A, renewal)?.status).toBeUndefined(); // no part: nothing to ship
});

it('a renewal the store marks as paid by hand pays the seller (subscription made after the order was divided)', async () => {
  const w = world();
  const first = w.place([{ product: PA, price: 60 }]);
  await w.settle();
  const $app = carried(w, first);
  await w.days(MONTH);
  const renewal = w.place([{ product: PA, price: 60 }], { subscription_id: 'e'.repeat(24), $app }, false);
  await w.settle();
  markPaid(w, renewal);
  await w.settle();
  expect(w.order(renewal).paid).toBe(true);
  w.ship(renewal, 0);
  await w.days(10);
  expect({ hold: w.part(A, renewal).order_hold, pay: w.part(A, renewal).pay_status }).toEqual({ hold: null, pay: 'paid' });
});

it('a renewal is divided by the rules of the day it’s placed, not those of the first order', async () => {
  const w = world({ settings: { commission: { fixed_fee: 0 } } });
  const first = w.place([{ product: PA, price: 60 }], {}, false); // a bank transfer: the rules are written down while it’s unpaid
  await w.settle();
  expect(w.order(first).$app.seller_desk.rules.fixed_fee).toBe(0);
  w.pay(first, 60); // Swell makes the subscription now, with the order’s app fields
  const $app = carried(w, first);
  await w.settle();
  await w.days(MONTH);
  w.fake.setSettings({ stripe: { stripe_key: 'rk_test_12345678' }, commission: { fixed_fee: 2 }, sellers: {} }); // the store starts to take a fee of 2 for each order
  const plain = w.place([{ product: PA, price: 60 }]);
  const renewal = w.place([{ product: PA, price: 60 }], { subscription_id: 'e'.repeat(24), $app });
  await w.settle();
  expect(w.part(A, plain).amounts.net).toBe(52);
  expect(w.part(A, renewal).amounts.net).toBe(52);
});

// With an order schedule of its own (pay for the year, get a box each month)
// the money is on an invoice, and each order is made with items at price 0 and payment_marked true
it('a box of a prepaid subscription doesn’t cost its seller the fixed fee', async () => {
  const w = world({ settings: { commission: { fixed_fee: 2 } } });
  const box = w.place([{ product: PA, price: 0 }], { subscription_id: 'e'.repeat(24) }, false);
  markPaid(w, box);
  await w.settle();
  expect(w.part(A, box).amounts.net).toBeGreaterThanOrEqual(0);
});
