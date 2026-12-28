// Swell raises no event for a write inside a /:transaction, for one sent with $events: false, or for a payment that’s deleted,
// though the order’s totals follow
import { afterEach, expect, it, vi } from 'vitest';
import { A, PA, world, type World } from '../../helpers/world';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const unheard = (w: World, oid: string) => { for (const k of [...w.waiting.keys()]) if (k === `sync:${oid}` || k.startsWith(`poke:${oid}:`)) w.waiting.delete(k); };

it('an order canceled in a transaction pays nobody', async () => {
  const w = world();
  const oid = w.place([{ product: PA, price: 60 }]);
  await w.settle();
  w.ship(oid, 0);
  await w.days(2); // to be paid in 5 days
  w.cancelOrder(oid);
  unheard(w, oid);
  await w.days(10);
  expect(w.got('acct_1')).toBe(0);
});

it('a refund whose event was lost lowers what the seller is paid', async () => {
  const w = world();
  const oid = w.place([{ product: PA, price: 60 }]);
  await w.settle();
  w.ship(oid, 0);
  await w.days(2);
  w.refund(oid, 60); // all of it
  unheard(w, oid);
  await w.days(10);
  expect(w.got('acct_1')).toBe(0);
});

it('a payment the store deletes, its cheque bounced, pays nobody', async () => {
  const w = world();
  const oid = w.place([{ product: PA, price: 60 }]);
  await w.settle();
  w.ship(oid, 0);
  await w.days(2);
  w.void(oid); // the order's totals after a delete are those after a void
  unheard(w, oid); // but payments have no `deleted` event
  await w.days(10);
  expect(w.got('acct_1')).toBe(0);
});

it('an order paid nine days after it was placed is found by the daily check when order.paid is lost', async () => {
  const w = world();
  const oid = w.place([{ product: PA, price: 60 }], {}, false); // a bank transfer
  await w.settle();
  await w.days(9);
  w.pay(oid, 60);
  w.waiting.delete(`sync:${oid}`); // order.paid never reached the app; payment.succeeded is left to it by order-poke
  await w.days(3);
  expect(w.part(A, oid)?.status).toBe('to_ship');
});
