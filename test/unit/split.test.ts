import { describe, expect, it } from 'vitest';
import { allocate, fromMinor, percentOf, portion, toMinor } from '../../functions/lib/money';
import { rateFor, splitOrder, type Owner, type SplitRules } from '../../functions/lib/split';

const RULES: SplitRules = { fixed_fee: 0, commission_refunded: true, tax_to: 'store', shipping_to: 'seller', discounts_by: 'store' };
type Item = Record<string, any>;

// An order as Swell keeps it: canceled quantities leave the line's totals, returns are counted beside them
function orderOf(items: Item[], more: Record<string, any> = {}) {
  const lines = items.map((i, n) => {
    const quantity = i.quantity ?? 1;
    const canceled = i.canceled ?? 0;
    const returned = i.returned ?? 0;
    const total = quantity - canceled;
    const each = (v: number | undefined, q: number) => Math.round((v ?? 0) * q * 100) / 100;
    return {
      id: `i${n + 1}`, delivery: i.delivery === undefined ? 'shipment' : i.delivery, price: i.price, quantity, quantity_canceled: canceled,
      quantity_returned: returned, quantity_delivered: i.delivered ?? 0, price_total: each(i.price, total), discount_total: each(i.discount, total),
      tax_total: each(i.tax, total), return_price_total: each(i.price, returned), return_discount_total: each(i.discount, returned), return_tax_total: each(i.tax, returned),
    };
  });
  const add = (f: (l: any) => number) => lines.reduce((s, l) => s + f(l), 0);
  const taxIn = more.item_tax_included === true;
  const grand = add((l) => l.price_total - l.discount_total + (taxIn ? 0 : l.tax_total)) + (more.shipment_total ?? 0) + (more.shipment_tax ?? 0);
  return { currency: 'USD', items: lines, grand_total: grand, payment_total: more.payment_total ?? grand, refund_total: 0, ...more };
}
const owners = (...sellers: (string | null)[]) => new Map<string, Owner>(sellers.flatMap((s, i) => (s ? [[`i${i + 1}`, { seller_id: s, rate: 10 }] as const] : [])));
const part = (r: ReturnType<typeof splitOrder>, id: string) => r.sellers.find((s) => s.seller_id === id)!;
// Every cent the shopper's kept money covers goes to a seller or stays with the store
const kept = (o: any) => toMinor(o.payment_total, o.currency) - toMinor(o.refund_total, o.currency);

describe('money', () => {
  it('converts without float noise, by currency', () => {
    expect(toMinor(19.99, 'USD')).toBe(1999);
    expect(toMinor(1.005, 'USD')).toBe(101);
    expect(toMinor(-0.001, 'USD')).toBe(0);
    expect(toMinor(1200, 'JPY')).toBe(1200);
    expect(toMinor(1.234, 'KWD')).toBe(1234);
    expect(fromMinor(1999, 'USD')).toBe(19.99);
  });
  it('splits amounts so the parts add up exactly', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(-100, [1, 1, 1])).toEqual([-34, -33, -33]);
    expect(allocate(5, [0, 0])).toEqual([5, 0]);
    expect(allocate(7, [0, 3, 0])).toEqual([0, 7, 0]);
    for (let n = 0; n < 300; n++) {
      const w = Array.from({ length: 1 + (n % 6) }, (_, i) => ((n * 7919 + i * 104729) % 997) + (i ? 0 : 1));
      const total = (n * 31) % 10007;
      const parts = allocate(total, w);
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total);
      expect(Math.min(...parts)).toBeGreaterThanOrEqual(0);
    }
  });
  it('takes percentages and portions', () => {
    expect(percentOf(1999, 12.5)).toBe(250);
    expect(percentOf(-1999, 12.5)).toBe(-250);
    expect(portion(900, 1000, 1000)).toBe(900);
    expect(portion(900, 333, 1000)).toBe(300);
    expect(portion(900, 0, 1000)).toBe(0);
  });
});

describe('splitOrder: a normal order', () => {
  it('pays each seller their items and share of shipping, less commission; the store keeps tax', () => {
    const o = orderOf([{ price: 60, tax: 5 }, { price: 40, tax: 3 }], { shipment_total: 10 });
    const r = splitOrder(o, owners('a', 'b'), RULES);
    expect(part(r, 'a').amounts).toMatchObject({ items: 6000, shipping: 600, tax: 0, commission: 600, net: 6000, customer_total: 7100 });
    expect(part(r, 'b').amounts).toMatchObject({ items: 4000, shipping: 400, commission: 400, net: 4000 });
    expect(r).toMatchObject({ extra_refund: 0, to_place: 0, unpaid: 0, store_total: 0 });
  });
  it('gives tax to sellers when the store says so, with their part of shipping tax', () => {
    const o = orderOf([{ price: 60, tax: 6 }, { price: 40, tax: 4 }], { shipment_total: 10, shipment_tax: 1 });
    const r = splitOrder(o, owners('a', 'b'), { ...RULES, tax_to: 'seller' });
    expect(part(r, 'a').amounts).toMatchObject({ tax: 660, net: 6000 + 600 + 660 - 600 });
  });
  it('takes tax out of prices that include it, and takes no commission on it', () => {
    const o = orderOf([{ price: 120, tax: 20 }], { item_tax_included: true });
    expect(part(splitOrder(o, owners('a'), RULES), 'a').amounts).toMatchObject({ items: 12000, tax: -2000, commission: 1000, net: 9000 });
    expect(part(splitOrder(o, owners('a'), { ...RULES, tax_to: 'seller' }), 'a').amounts).toMatchObject({ tax: 0, commission: 1000, net: 11000 });
  });
  it('leaves the store its own items, and gives digital items no shipping', () => {
    const o = orderOf([{ price: 50 }, { price: 50 }, { price: 100, delivery: null }], { shipment_total: 9 });
    const r = splitOrder(o, owners('a', null, 'c'), RULES);
    expect(part(r, 'a').amounts.shipping).toBe(450);
    expect(part(r, 'c').amounts.shipping).toBe(0);
    expect(part(r, 'c').ships).toBe(false);
    expect(r.store_total).toBe(5450);
  });
  it('charges discounts to whoever pays for them', () => {
    const o = orderOf([{ price: 100, discount: 20 }]);
    expect(part(splitOrder(o, owners('a'), RULES), 'a').amounts).toMatchObject({ discounts: 0, commission: 1000, net: 9000 });
    expect(part(splitOrder(o, owners('a'), { ...RULES, discounts_by: 'seller' }), 'a').amounts).toMatchObject({ discounts: 2000, commission: 800, net: 7200 });
  });
  it('charges the fixed fee once per seller, in the currency’s own units', () => {
    const o = orderOf([{ price: 1000 }, { price: 500 }], { currency: 'JPY' });
    const r = splitOrder(o, owners('a', 'a'), { ...RULES, fixed_fee: 30 });
    expect(part(r, 'a').amounts).toMatchObject({ items: 1500, fee: 30, commission: 150, net: 1320 });
  });
});

describe('splitOrder: canceled and returned items', () => {
  it('takes a returned item from its own seller only', () => {
    const o = orderOf([{ price: 60, tax: 6, returned: 1, delivered: 1 }, { price: 40, tax: 4 }], { refund_total: 66 });
    const r = splitOrder(o, owners('a', 'b'), RULES);
    expect(part(r, 'a').amounts.net).toBe(0);
    expect(part(r, 'b').amounts.net).toBe(3600);
    expect(r).toMatchObject({ extra_refund: 0, to_place: 0, unpaid: 0 });
  });
  it('never moves a canceled seller’s shipping to another seller, and refunds use it first', () => {
    const items = [{ price: 60, canceled: 1 }, { price: 40 }];
    const before = splitOrder(orderOf(items, { shipment_total: 10, payment_total: 110, refund_total: 60 }), owners('a', 'b'), RULES);
    expect(part(before, 'a')).toMatchObject({ ship: 'canceled', amounts: { net: 0, shipping: 0 } });
    expect(part(before, 'b').amounts).toMatchObject({ shipping: 400, net: 4000 });
    expect(before.store_total).toBe(600);
    const after = splitOrder(orderOf(items, { shipment_total: 10, payment_total: 110, refund_total: 66 }), owners('a', 'b'), RULES);
    expect(after.to_place).toBe(0);
    expect(part(after, 'b').amounts.net).toBe(4000);
  });
  it('pays nothing for an item that is canceled but not refunded yet', () => {
    const r = splitOrder(orderOf([{ price: 60, canceled: 1 }, { price: 40 }], { payment_total: 100 }), owners('a', 'b'), RULES);
    expect(part(r, 'a').amounts.net).toBe(0);
    expect(r).toMatchObject({ extra_refund: 0, unpaid: 0 });
  });
  it('pays nothing on a canceled order', () => {
    const r = splitOrder(orderOf([{ price: 60 }, { price: 40 }], { canceled: true, shipment_total: 10 }), owners('a', 'b'), RULES);
    expect(r.sellers.map((s) => [s.amounts.net, s.ship])).toEqual([[0, 'canceled'], [0, 'canceled']]);
  });
  it('keeps the store’s commission on returns when it says so', () => {
    const o = orderOf([{ price: 100, returned: 1, delivered: 1 }], { refund_total: 100 });
    expect(part(splitOrder(o, owners('a'), { ...RULES, commission_refunded: false, fixed_fee: 0.5 }), 'a').amounts.net).toBe(-1050);
  });
});

describe('splitOrder: refunds beyond that', () => {
  it('is the only seller’s when there is one', () => {
    const r = splitOrder(orderOf([{ price: 100 }], { refund_total: 25 }), owners('a'), RULES);
    expect(part(r, 'a').amounts).toMatchObject({ refunds: 2250, commission_back: 250, net: 6750 });
    expect(r.to_place).toBe(0);
  });
  it('gives everything back when the whole order is refunded', () => {
    const o = orderOf([{ price: 60, tax: 6 }, { price: 40, tax: 4 }], { shipment_total: 10, refund_total: 120 });
    const r = splitOrder(o, owners('a', 'b'), RULES);
    expect(r.sellers.map((s) => s.amounts.net)).toEqual([0, 0]);
    const kept = splitOrder(o, owners('a', 'b'), { ...RULES, commission_refunded: false });
    expect(kept.sellers.map((s) => s.amounts.net)).toEqual([-600, -400]);
  });
  it('gives the commission and fee on it back too, unless the store keeps them', () => {
    const o = orderOf([{ price: 60 }], { refund_total: 30 });
    const back = (refund_total: number, rules: SplitRules) => part(splitOrder({ ...o, refund_total }, owners('a'), rules), 'a').amounts.commission_back;
    expect(back(0, RULES)).toBe(0);
    expect(back(30, { ...RULES, fixed_fee: 1 })).toBe(350);
    expect(back(60, { ...RULES, fixed_fee: 1 })).toBe(700);
    expect(back(60, { ...RULES, commission_refunded: false })).toBe(0);
  });
  it('asks the store when it can’t tell who, and charges no one meanwhile', () => {
    const o = orderOf([{ price: 60 }, { price: 40 }], { refund_total: 15 });
    const r = splitOrder(o, owners('a', 'b'), RULES);
    expect(r).toMatchObject({ extra_refund: 1500, to_place: 1500 });
    expect(r.sellers.map((s) => s.amounts.net)).toEqual([5400, 3600]);
  });
  it('follows the store’s split, its own share included', () => {
    const o = orderOf([{ price: 60 }, { price: 40 }], { refund_total: 15 });
    const r = splitOrder(o, owners('a', 'b'), RULES, { placed: [{ seller_id: 'a', amount: 1000 }, { seller_id: null, amount: 500 }] });
    expect(r.to_place).toBe(0);
    expect(part(r, 'a').amounts.net).toBe(5400 - 900);
    expect(part(r, 'b').amounts.net).toBe(3600);
  });
  it('asks again for a second refund, keeping the first split', () => {
    const o = orderOf([{ price: 60 }, { price: 40 }], { refund_total: 25 });
    const r = splitOrder(o, owners('a', 'b'), RULES, { placed: [{ seller_id: 'a', amount: 1500 }] });
    expect(r.to_place).toBe(1000);
    expect(part(r, 'a').amounts.refunds).toBe(1350);
  });
  it('treats a lost dispute as a refund', () => {
    const r = splitOrder(orderOf([{ price: 100 }]), owners('a'), RULES, { lost_disputes: 10000 });
    expect(part(r, 'a').amounts.net).toBe(0);
  });
  it('sees an unpaid balance as unpaid, not as a refund', () => {
    const r = splitOrder(orderOf([{ price: 60 }, { price: 40 }], { payment_total: 60 }), owners('a', 'b'), RULES);
    expect(r).toMatchObject({ unpaid: 4000, extra_refund: 0, to_place: 0 });
  });
  it('counts an order marked as paid or refunded by hand', () => {
    expect(splitOrder(orderOf([{ price: 60 }], { payment_total: 0, payment_marked: true }), owners('a'), RULES, { paid_by_hand: 6000 }).unpaid).toBe(0);
    const r = splitOrder(orderOf([{ price: 60 }], { refund_marked: true }), owners('a'), RULES);
    expect(part(r, 'a').amounts.net).toBe(0);
  });
  it('ignores a cent of rounding in Swell’s totals', () => {
    expect(splitOrder(orderOf([{ price: 33.33 }, { price: 33.33 }], { payment_total: 66.65 }), owners('a', 'b'), RULES).unpaid).toBe(0);
  });
});

describe('splitOrder: shipping state', () => {
  const ship = (items: Item[]) => splitOrder(orderOf(items), owners(...items.map(() => 'a')), RULES).sellers[0]!.ship;
  it('is shipped once everything kept has gone', () => {
    expect(ship([{ price: 5, quantity: 2 }])).toBe('to_ship');
    expect(ship([{ price: 5, quantity: 2, delivered: 1 }])).toBe('part_shipped');
    expect(ship([{ price: 5, quantity: 2, delivered: 1, canceled: 1 }])).toBe('shipped');
    expect(ship([{ price: 5, quantity: 2, canceled: 2 }])).toBe('canceled');
    expect(ship([{ price: 5, delivery: null }])).toBe('shipped');
    expect(ship([{ price: 5, delivery: null }, { price: 5 }])).toBe('to_ship');
  });
});

describe('splitOrder: always adds up', () => {
  it('never hands out more than the shopper’s kept money, over many made-up orders', () => {
    let seed = 42;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let n = 0; n < 2000; n++) {
      const items = Array.from({ length: 1 + rnd(5) }, () => {
        const quantity = 1 + rnd(4);
        const canceled = rnd(3) ? 0 : rnd(quantity + 1);
        const returned = rnd(3) ? 0 : rnd(quantity - canceled + 1);
        return { price: (1 + rnd(20000)) / 100, quantity, canceled, returned, delivered: returned, delivery: rnd(5) ? 'shipment' : null };
      });
      const who = items.map(() => [null, 'a', 'b', 'c'][rnd(4)]!);
      const base = orderOf(items, { shipment_total: rnd(2000) / 100 });
      const back = base.items.reduce((s, l) => s + l.return_price_total, 0);
      const whole = rnd(4) === 0;
      const refund = whole ? base.grand_total : Math.min(base.grand_total, back + (rnd(3) ? 0 : rnd(3000) / 100));
      const o = { ...base, refund_total: Math.round(refund * 100) / 100 };
      const r = splitOrder(o, owners(...who), RULES);
      const nets = r.sellers.reduce((s, x) => s + x.amounts.net, 0);
      expect(r.sellers.every((x) => x.amounts.net >= 0)).toBe(true);
      expect(nets - r.to_place).toBeLessThanOrEqual(kept(o) + items.length + 1);
      if (whole) expect(nets).toBe(0);
      for (const { amounts: a } of r.sellers) {
        expect(a.commission + a.fee - a.commission_back).toBeGreaterThanOrEqual(0);
        if (whole) expect(a.commission_back).toBe(a.commission + a.fee);
      }
    }
  });
});

describe('rateFor', () => {
  it('prefers the seller’s rate, then the closest department’s, then the default', () => {
    expect(rateFor({ commission_rate: 5 }, [{ commission_rate: 8 }], 10)).toBe(5);
    expect(rateFor({ commission_rate: 0 }, [], 10)).toBe(0);
    expect(rateFor({}, [{}, { commission_rate: 8 }, { commission_rate: 9 }], 10)).toBe(8);
    expect(rateFor(null, [], 10)).toBe(10);
  });
});
