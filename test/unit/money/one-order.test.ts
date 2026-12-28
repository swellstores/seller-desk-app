import { afterEach, describe, expect, it, vi } from 'vitest';
import { A, B, PA, PB, PS, RD, world, type World } from '../../helpers/world';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const TEN = { settings: { commission: { default_rate: 10 } } };
const line = (product: string, price: number, more = {}) => ({ product, price, ...more });
const net = (w: World, s: string) => w.part(s).amounts.net;
const app = (w: World, o: string) => w.order(o).$app.seller_desk;
const hold = (w: World, s: string) => w.part(s).order_hold ?? null;
const mark = (w: World, o: string) => { w.order(o).payment_marked = true; w.cancel(o, 0, 0); };
const open = (w: World) => w.db[RD]!.filter((d) => d.status === 'open').map((d) => d.amount);

describe('a transfer whose answer was lost', () => {
  it('a lost transfer isn’t made again to the account the seller connected since', async () => {
    const w = world(TEN);
    const o = w.place([line(PA, 100)]);
    await w.settle(); w.ship(o, 0); await w.days(6.9);
    w.stripe.next.push('lost');
    await w.until(Date.now() + 0.11 * 86400_000);
    expect(w.got('acct_1')).toBe(9000);
    w.seller(A).stripe.account_id = 'acct_9';
    await w.days(5);
    expect(w.got('acct_1') + w.got('acct_9')).toBe(9000);
  });
});
describe('a lost dispute and a return', () => {
  it('a dispute about the item kept, then the refund of the one returned: ends right', async () => {
    const w = world({ settings: { ...TEN.settings, stripe: { disputes_by: 'seller' } } });
    const o = w.place([line(PA, 60), line(PA, 40)]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); await w.settle(); w.giveBack(o, 0); await w.settle();
    w.dispute(o, 'lost', 40); await w.settle(); w.refund(o, 60); await w.days(20);
    expect([net(w, A), w.got('acct_1'), app(w, o).to_refund]).toEqual([0, 0, 0]);
  });
  it('all of it lost, an item returned: nothing for the seller, nothing to refund', async () => {
    const w = world({ settings: { ...TEN.settings, stripe: { disputes_by: 'seller' } } });
    const o = w.place([line(PA, 60), line(PA, 40)]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); await w.settle(); w.giveBack(o, 0); await w.settle();
    w.dispute(o, 'lost', 100); await w.settle();
    expect([net(w, A), app(w, o).to_refund, hold(w, A)]).toEqual([0, 0, null]);
  });
});
describe('shares of goodwill', () => {
  it('refunded first, canceled after, with a run after each step', async () => {
    const w = world(TEN);
    const o = w.place([line(PA, 30, { quantity: 2 }), line(PB, 40)]);
    await w.settle(); w.refund(o, 40); await w.settle(); w.placed(o, [{ seller_id: A, amount: 40 }]); await w.settle();
    w.refund(o, 30); await w.settle(); w.cancel(o, 0, 1); await w.settle();
    expect([net(w, A), open(w)]).toEqual([0, [10]]);
  });
  it('a share the store took itself still counts in full', async () => {
    const w = world(TEN);
    const o = w.place([line(PA, 60), line(PB, 40)]);
    await w.settle(); w.refund(o, 30); await w.settle(); w.placed(o, [{ seller_id: null, amount: 30 }]); await w.settle();
    expect([net(w, A), net(w, B), open(w)]).toEqual([54, 36, []]);
  });
});
describe('a voided refund', () => {
  it('a voided refund takes its own answer along, also when the other seller’s item came back before', async () => {
    const w = world(TEN);
    const o = w.place([line(PA, 60), line(PA, 50), line(PB, 40)]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); w.ship(o, 2); await w.settle();
    w.giveBack(o, 0); w.refund(o, 60); await w.settle();
    w.refund(o, 10); await w.settle(); w.placed(o, [{ seller_id: A, amount: 10 }]); await w.settle();
    const r = w.refund(o, 15); await w.settle(); w.placed(o, [{ seller_id: B, amount: 15 }]); await w.settle();
    w.voidRefund(r); await w.settle();
    expect([net(w, A), net(w, B)]).toEqual([36, 36]);
  });
  it('a return of part of what a seller sold', async () => {
    const w = world(TEN);
    const o = w.place([line(PA, 60), line(PA, 30), line(PB, 40)]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); w.ship(o, 2); await w.settle();
    w.refund(o, 10); await w.settle(); w.placed(o, [{ seller_id: B, amount: 10 }]); await w.settle();
    w.refund(o, 60); await w.settle(); w.placed(o, [{ seller_id: A, amount: 60 }]); await w.settle();
    w.giveBack(o, 0); await w.settle();
    expect([net(w, A), net(w, B)]).toEqual([27, 27]);
  });
});
describe('a return beside a refund', () => {
  it('a return isn’t taken for a failed refund of the same amount', async () => {
    const w = world(TEN);
    const o = w.place([line(PA, 60), line(PA, 30), line(PB, 40)]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); w.ship(o, 2); await w.settle();
    w.refund(o, 30); await w.settle(); w.placed(o, [{ seller_id: A, amount: 30 }]); await w.settle(); // on its way back
    w.refund(o, 30); await w.settle(); w.placed(o, [{ seller_id: B, amount: 30 }]); await w.settle(); // broken in the post
    w.giveBack(o, 1); await w.settle();
    expect([net(w, A), net(w, B)]).toEqual([54, 9]);
  });
});
describe('marked as paid by hand and paid by card', () => {
  it('marked by hand, then paid by card all the same: counted once', async () => {
    const w = world(TEN); const o = w.place([line(PA, 60), line(PA, 40)], {}, false);
    await w.settle(); mark(w, o); await w.settle(); w.pay(o, 100); await w.settle();
    expect([app(w, o).to_refund, hold(w, A)]).toEqual([0, null]);
    w.cancel(o, 0); await w.settle();
    expect(app(w, o).to_refund).toBe(60);
  });
  it('marked by hand, an item added and paid by card, then one canceled', async () => {
    const w = world(TEN); const o = w.place([line(PA, 60), line(PA, 40)], {}, false);
    await w.settle(); mark(w, o); await w.settle(); w.add(o, line(PA, 50)); await w.settle(); expect(hold(w, A)).toBe('order_unpaid');
    w.pay(o, 50); await w.settle(); w.cancel(o, 0); await w.settle();
    expect([app(w, o).to_refund, hold(w, A)]).toEqual([60, null]);
  });
  it('with tax on the canceled item', async () => {
    const w = world(TEN); const o = w.place([line(PA, 60, { tax: 6 }), line(PA, 40, { tax: 4 })], {}, false);
    await w.settle(); mark(w, o); await w.settle(); w.cancel(o, 0); await w.settle();
    expect([app(w, o).to_refund, hold(w, A)]).toEqual([66, null]);
  });
  it('and with a discount on it', async () => {
    const w = world(TEN); const o = w.place([line(PA, 60, { discount: 6 }), line(PA, 40, { discount: 4 })], {}, false);
    await w.settle(); mark(w, o); await w.settle(); w.cancel(o, 0); await w.settle();
    expect([app(w, o).to_refund, hold(w, A)]).toEqual([54, null]);
  });
});
describe('a restocking fee', () => {
  it('what’s to refund keeps the fee, before and after the refund', async () => {
    const w = world(TEN); const o = w.place([line(PA, 60), line(PA, 40)]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); await w.settle(); w.giveBack(o, 1, 1, -5); await w.settle();
    const before = app(w, o).to_refund; w.refund(o, 35); await w.settle();
    expect([before, app(w, o).to_refund, net(w, A), hold(w, A)]).toEqual([35, 0, 54, null]);
  });
});
describe('goodwill beside other refunds', () => {
  it('goodwill after a discounted item was canceled and refunded is a refund, not “unpaid”', async () => {
    const w = world(TEN); const o = w.place([line(PA, 60, { discount: 6 }), line(PB, 40, { discount: 4 })]);
    await w.settle(); w.cancel(o, 1); w.refund(o, 36); await w.settle(); w.refund(o, 10); await w.settle();
    expect([hold(w, A), open(w)]).toEqual(['refund_to_place', [10]]);
  });
  it('one seller, the same: never held', async () => {
    const w = world(TEN); const o = w.place([line(PA, 60, { discount: 6 }), line(PA, 40, { discount: 4 })]);
    await w.settle(); w.cancel(o, 1); w.refund(o, 36); await w.settle(); w.refund(o, 10); w.ship(o, 0); await w.days(40);
    expect([hold(w, A), w.part(A).pay_status]).toEqual([null, 'paid']);
  });
  it('a return undone after its refund is a refund to divide', async () => {
    const w = world(TEN); const o = w.place([line(PA, 60), line(PB, 40)]);
    await w.settle(); w.ship(o, 0); w.ship(o, 1); await w.settle(); w.giveBack(o, 1); w.refund(o, 40); await w.settle(); w.giveBack(o, 1, -1); await w.settle();
    expect(hold(w, A)).toBe('refund_to_place');
  });
  it('goodwill, an unpaid item added, then paid', async () => {
    const w = world(TEN); const o = w.place([line(PA, 60), line(PB, 40)]);
    await w.settle(); w.cancel(o, 1); w.refund(o, 40); await w.settle(); w.add(o, line(PB, 25)); await w.settle();
    w.refund(o, 10); await w.settle(); expect(hold(w, A)).toBe('order_unpaid');
    w.pay(o, 25); await w.settle();
    expect([hold(w, A), open(w)]).toEqual(['refund_to_place', [10]]);
  });
});
describe('part by card, part by hand', () => {
  it('the store’s own order, half by card and the rest by hand, then a seller’s item added and paid: not held', async () => {
    const w = world(TEN); const o = w.place([line(PS, 100)], {}, false);
    await w.settle(); w.pay(o, 50); await w.settle(); mark(w, o); await w.settle(); w.add(o, line(PA, 30)); await w.settle(); w.pay(o, 30); await w.settle();
    expect([app(w, o).marked_paid, hold(w, A)]).toEqual([50, null]);
  });
  it('half by card, the rest by hand', async () => {
    const w = world(TEN); const o = w.place([line(PA, 100)], {}, false);
    await w.settle(); w.pay(o, 50); await w.settle(); mark(w, o); await w.settle();
    expect([app(w, o).marked_paid, hold(w, A)]).toEqual([50, null]);
  });
  it('a declined card, then marked by hand before the first run that works', async () => {
    const w = world(TEN); const o = w.place([line(PA, 100)], {}, false); w.failOnce(() => true);
    w.db.payments!.push({ id: 'f'.repeat(24), order_id: o, amount: 100, success: false }); mark(w, o); await w.settle(); await w.days(1);
    expect([app(w, o).marked_paid, hold(w, A)]).toEqual([100, null]);
  });
  it('by hand before the first run that works', async () => {
    const w = world(TEN); const o = w.place([line(PA, 100)], {}, false); w.failOnce(() => true); mark(w, o); await w.settle(); await w.days(1);
    expect([app(w, o).marked_paid, hold(w, A)]).toEqual([100, null]);
  });
});
