import { afterEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS } from '../../../functions/lib/util';
import { A, PA, PB, PS, SO, world } from '../../helpers/world';
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('an item added after the seller was paid', () => {
  it('is paid once it ships', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 100 }]);
    await w.settle(); w.ship(o, 0); await w.days(8);
    expect(w.got('acct_1')).toBe(9000);
    w.add(o, { product: PA, price: 50 }); w.pay(o, 50); await w.settle();
    w.ship(o, 1); await w.days(30);
    expect([w.got('acct_1'), w.part(A).amounts.net]).toEqual([13500, 135]);
  });
});
describe('orders sold before the product had a seller', () => {
  const old = (days: number) => {
    const w = world();
    w.seller(A).date_created = new Date().toISOString();
    const o = w.place([{ product: PS, price: 100 }]);
    w.ship(o, 0); w.waiting.clear();
    w.order(o).date_created = w.db.shipments![0]!.date_created = new Date(Date.now() - days * DAY_MS).toISOString();
    w.db.products!.find((p) => p.id === PS)!.$app.seller_desk.seller_id = A; // the app is added and the product given to a seller
    return { w, o };
  };
  it('an edit of an old order pays nobody', async () => {
    const { w, o } = old(40);
    w.waiting.set(`sync:${o}`, Date.now()); // order.updated: a note, an address
    await w.days(1);
    expect(w.got('acct_1')).toBe(0);
  });
  it('last week’s orders pay nobody, without any edit', async () => {
    const { w } = old(3);
    await w.days(10);
    expect(w.got('acct_1')).toBe(0);
  });
});
describe('orders paid some days after they are placed', () => {
  it('keep the commission of the day of purchase', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 100 }], {}, false);
    await w.days(1); w.seller(A).commission_rate = 30;
    w.pay(o, 100); await w.settle();
    expect(w.part(A).amounts.commission).toBe(10);
  });
  it('keep their seller when the product is deleted', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 100 }], {}, false);
    await w.days(1); w.db.products!.splice(w.db.products!.findIndex((p) => p.id === PA), 1);
    w.pay(o, 100); await w.settle();
    expect(w.db[SO]!.length).toBe(1);
  });
});
describe('an order that costs the shopper nothing', () => {
  it('is divided: the store pays for the coupon', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 60, discount: 60 }], {}, false);
    w.waiting.set(`sync:${o}`, Date.now()); await w.days(2);
    expect([w.order(o).grand_total, w.order(o).paid]).toEqual([0, false]);
    expect(w.part(A)?.amounts.net).toBe(54);
  });
});
describe('a bundle', () => {
  it('waits to ship before it is paid', async () => {
    const w = world();
    // Swell leaves a bundle's own delivery empty; its contents ship
    const o = w.place([{ product: PA, price: 100, delivery: null }, { product: PB, price: 50 }], { shipment_price: 10 });
    w.order(o).items[0].bundle_items = [{ id: 'b1', product_id: PA, quantity: 2, quantity_total: 2, delivery: 'shipment', quantity_delivered: 0 }];
    await w.days(10);
    expect([w.part(A).status, w.got('acct_1')]).toEqual(['to_ship', 0]);
  });
});
describe('a partial refund while the order is first divided', () => {
  it('is counted', async () => {
    const w = world();
    const o = w.place([{ product: PA, price: 100, delivery: null }]);
    const post = w.fake.swell.post;
    let once = true;
    w.fake.swell.post = (async (url: string, d: any) => {
      const r = await post(url, d);
      if (once && url.endsWith('/seller-orders')) { once = false; w.refund(o, 50); for (const k of [...w.waiting.keys()].filter((x) => x.startsWith('poke'))) { w.waiting.delete(k); await w.invoke(k); } }
      return r;
    }) as any;
    await w.days(30);
    expect(w.got('acct_1')).toBe(4500);
  });
});
