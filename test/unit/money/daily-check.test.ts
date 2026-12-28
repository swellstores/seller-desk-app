import { afterEach, expect, it, vi } from 'vitest';
import { A, PA, world } from '../../helpers/world';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

// Ignoring another order's fields isn't enough. The first write merges into them, so `split: true` and
// `marked_paid: 0` stay on the renewal, now under its own order_id, and count from its second run on.
it('a declined renewal stays without a part when something else changes on it', async () => {
  const w = world();
  const first = w.place([{ product: PA, price: 60 }]);
  await w.settle();
  const $app = structuredClone(w.order(first).$app);
  await w.days(30);
  const renewal = w.place([{ product: PA, price: 60 }], { subscription_id: 'e'.repeat(24), $app }, false);
  await w.settle();
  w.cancel(renewal, 0, 0); // raises order.updated, as a new address does
  await w.settle();
  expect(w.part(A, renewal)?.status).toBeUndefined();
});

// With date_updated for every order, the check's own write keeps this one in its window for ever
it('the daily check gives up on an unpaid order whose items were all canceled', async () => {
  const w = world();
  const oid = w.place([{ product: PA, price: 60 }], {}, false);
  await w.settle();
  w.cancel(oid, 0);
  await w.settle();
  await w.days(60);
  expect(w.log.filter((l) => l.includes(`sync:${oid}`)).length).toBeLessThan(12);
});

it('an order paid on its ninth day is found when order.paid is lost', async () => {
  const w = world();
  const oid = w.place([{ product: PA, price: 60 }], {}, false);
  await w.settle();
  await w.days(9);
  w.pay(oid, 60);
  w.order(oid).date_updated = new Date(Date.now()).toISOString(); // as Swell's own write of payment_total does; world.ts doesn't
  w.waiting.delete(`sync:${oid}`);
  await w.days(3);
  expect(w.part(A, oid)?.status).toBe('to_ship');
});
