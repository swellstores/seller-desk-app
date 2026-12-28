import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelItems, moneyOf } from '../../../functions/lib/area';
import { MINUTE_MS } from '../../../functions/lib/util';
import { functionsApi } from '../../../functions/lib/write';
import { A, PA, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
type World = ReturnType<typeof world>;

// "Mark as Paid" in Swell's dashboard is a switch: it can be turned off again. Swell writes the field and raises order.updated.
function mark(w: World, o: string, on: boolean) {
  w.order(o).payment_marked = on;
  w.cancel(o, 0, 0); // adds the order up again and raises order.updated
}

describe('marked as paid by hand', () => {
  it('by mistake, and unmarked: the seller isn’t paid', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }], {}, false);
    await w.settle(); mark(w, o, true); await w.settle();
    expect(w.part(A).order_hold).toBeNull();
    mark(w, o, false); await w.settle(); // no money ever came
    expect.soft(w.part(A).order_hold).toBe('order_unpaid');
    w.ship(o, 0); await w.days(9);
    expect(w.got('acct_1')).toBe(0);
  });
  it('off and on again after an item was added to a card order: the store says that is paid too', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.add(o, { product: PA, price: 50 }); await w.settle();
    expect(w.part(A).order_hold).toBe('order_unpaid');
    mark(w, o, false); await w.settle(); mark(w, o, true); await w.settle(); // the 50 were paid in cash
    expect(w.part(A).order_hold).toBeNull();
  });
  it('a canceled item has to be given back, as on any order', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }, { product: PA, price: 40 }], {}, false);
    await w.settle(); mark(w, o, true); await w.settle();
    w.cancel(o, 1); await w.settle();
    expect(w.order(o).$app.seller_desk.to_refund).toBe(40);
  });
  it('the payment that was marked arrives, and then an item is added: that one is unpaid', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }], {}, false);
    await w.settle(); mark(w, o, true); await w.settle(); // "the transfer is on its way"
    w.pay(o, 60); await w.settle(); // and here it is
    w.add(o, { product: PA, price: 50 }); await w.settle();
    expect(w.part(A).order_hold).toBe('order_unpaid'); // the shopper paid 60 of 110
  });
  it('is not what a payment left, when the first run on it comes after a change', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]); // paid 60 by card
    let once = true;
    w.killer((kind) => (kind === 'sync' && once ? ((once = false), 0) : null)); // the run for order.paid fails; Swell tries again in a minute
    await w.until(Date.now() + 5000);
    w.add(o, { product: PA, price: 50 }); await w.settle(); await w.until(Date.now() + 5 * MINUTE_MS);
    expect(w.part(A).order_hold).toBe('order_unpaid');
  });
});

describe('the day to ship by', () => {
  it('starts anew for an item added after the seller’s only one was canceled', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle();
    await cancelItems(functionsApi(w.fake.swell), w.seller(A), w.part(A).id, { reason: 'Sold out', items: [{ item_id: w.order(o).items[0].id, quantity: 1, was: 0 }] });
    w.cancel(o, 0, 0); await w.settle();
    expect(w.part(A).status).toBe('canceled');
    await w.days(14);
    w.add(o, { product: PA, price: 60 }); await w.days(2); // the store and the seller agreed on another one
    expect(w.part(A)).toMatchObject({ status: 'to_ship', order_hold: null });
    expect([Date.parse(w.part(A).ship_by) > Date.now(), w.part(A).late_at ?? null]).toEqual([true, null]);
  });
  it('starts anew when a refund of everything didn’t go through', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle(); const r = w.refund(o, 60); await w.settle();
    expect(w.part(A).status).toBe('canceled'); // the seller can't ship it
    await w.days(10); w.voidRefund(r); await w.settle(); // the bank sent it back
    expect(w.part(A).status).toBe('to_ship');
    w.ship(o, 0); await w.settle();
    expect(w.part(A)).toMatchObject({ status: 'shipped', on_time: true }); // within the hour
  });
  it('starts anew for one more of what has shipped', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }]);
    await w.settle(); w.ship(o, 0); await w.days(20);
    w.order(o).items[0].quantity = 2; w.cancel(o, 0, 0); // the store raises the quantity
    w.pay(o, 60); await w.days(1);
    expect([w.part(A).status, w.part(A).late_at ?? null]).toEqual(['part_shipped', null]);
    expect(Date.parse(w.part(A).ship_by)).toBeGreaterThan(Date.now());
  });
});

describe('a run that stops after it wrote a seller’s part', () => {
  // the order doesn't say it's divided yet
  const stopped = async (w: World) => {
    let once = true;
    const o = w.place([{ product: PA, price: 60 }]);
    w.failOnce((m, url, d) => once && m === 'PUT' && url.includes(`/orders/${o}`) && d.$app?.seller_desk?.split === true && !(once = false));
    await w.until(Date.now() + 2000);
    expect(w.part(A, o).status).toBe('to_ship');
    expect(w.order(o).$app?.seller_desk?.split).not.toBe(true);
    return o;
  };
  it('and the order is canceled before the next: the seller hears of it, and isn’t paid', async () => {
    const w = world({ settings: { stripe: { pay_when: 'paid' } } });
    const o = await stopped(w);
    w.cancelOrder(o); await w.days(9);
    expect([w.part(A).status, w.part(A).amounts.net, w.got('acct_1')]).toEqual(['canceled', 0, 0]);
  });
});

describe('the daily check', () => {
  it('finds an order paid by bank transfer ten days after it was placed', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60 }], {}, false);
    await w.settle(); await w.days(10);
    w.pay(o, 60); w.waiting.clear(); // the event is lost
    await w.days(3);
    expect(w.part(A, o)?.status).toBe('to_ship');
  });
});

describe('what the seller sees', () => {
  it('a kept commission that has been collected isn’t a payment on its way', async () => {
    const w = world({ settings: { commission: { commission_refunded: false } } });
    const o1 = w.place([{ product: PA, price: 100 }]);
    const o2 = w.place([{ product: PA, price: 200 }]);
    await w.settle(); w.ship(o1, 0); w.ship(o2, 0); await w.settle();
    w.refund(o1, 100); await w.days(9);
    const part = w.part(A, o1);
    expect(part).toMatchObject({ amounts: { net: -10 }, transferred: -10, owed: 0, pay_status: 'none' });
    expect(['scheduled', 'after_shipping', 'held']).not.toContain(moneyOf(part).state);
  });
});
