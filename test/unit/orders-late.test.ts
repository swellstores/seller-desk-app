import { afterEach, describe, expect, it, vi } from 'vitest';
import { homeView, listOrders } from '../../functions/lib/area';
import { onTimeOf } from '../../functions/lib/market';
import { shipBy, syncOrder } from '../../functions/lib/orders';
import { readSettings } from '../../functions/lib/settings';
import { functionsApi } from '../../functions/lib/write';
import { DAY_MS, HOUR_MS, type Obj } from '../../functions/lib/util';
import dailyCheck from '../../functions/daily-check';
import orderDue from '../../functions/seller-order-due';
import { fakeSwell, requestFor } from '../helpers/fake-swell';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const id = (c: string) => c.repeat(24);
const [A, B, P1, P2, O] = [id('a'), id('b'), id('1'), id('2'), id('c')];
const at = (s: string) => Date.parse(s);
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = at('2027-01-06T12:00:00Z'); // a Wednesday: three working days end on Monday the 11th
const DUE = '2027-01-11T23:59:59.000Z';
const SELLERS = 'apps/seller_desk/sellers';
const SO = 'apps/seller_desk/seller-orders';
const item = (n: string, product = P1, more: Obj = {}) => ({ id: n, product_id: product, product_name: `Item ${n}`, delivery: 'shipment', price: 20, quantity: 1, quantity_canceled: 0, quantity_returned: 0, quantity_delivered: 0, price_total: 20, ...more });

function setup(items: Obj[] = [item('i1')], options: { settings?: Obj; sellers?: Obj[]; db?: Obj } = {}) {
  const total = items.reduce((n, i) => n + i.price_total, 0);
  const fake = fakeSwell({ db: {
    orders: [{ id: O, number: '1042', currency: 'USD', paid: true, items, grand_total: total, payment_total: total, refund_total: 0, date_created: iso(NOW - HOUR_MS), shipping: { name: 'Ana Ruiz' } }],
    products: [{ id: P1, name: 'Lamp', $app: { seller_desk: { seller_id: A } } }, { id: P2, name: 'Rope', $app: { seller_desk: { seller_id: B } } }],
    [SELLERS]: options.sellers ?? [{ id: A, name: 'North Pier' }, { id: B, name: 'Bosun' }], shipments: [], ...options.db,
  } });
  const swell = functionsApi(fake.swell);
  const settings = readSettings(options.settings ?? {});
  const o = () => fake.find('orders', O)!;
  const part = (s = A) => fake.db[SO]!.find((x) => x.seller_id === s)!;
  const sync = (now = NOW) => syncOrder({ swell, settings, now }, O);
  return {
    fake, o, part, sync, line: (n: string) => o().items.find((i: Obj) => i.id === n),
    // a parcel goes out, and the order is worked out again a moment later
    async ship(n: string, when: number, quantity = 1) {
      fake.db.shipments!.push({ id: `s${fake.db.shipments!.length}`, order_id: O, date_created: iso(when), items: [{ order_item_id: n, quantity }] });
      this.line(n).quantity_delivered += quantity;
      await sync(when + 5000);
    },
    // what the seller sees at that moment
    async sees(when: number, s = A) {
      const list = await listOrders(swell, { id: s }, { tab: 'all' }, when);
      const home = await homeView(swell, settings, { id: s }, when);
      return { status: list.results[0]?.status, late: list.results[0]?.late, waiting: list.to_ship, lateOnHome: home.late, money: list.results[0]?.money.state };
    },
    async check(when: number) {
      vi.useFakeTimers({ now: when, toFake: ['Date'] });
      await dailyCheck(requestFor(fake, {}) as any);
    },
    async due(when: number, so: Obj = fake.db[SO]![0]!) {
      vi.useFakeTimers({ now: when, toFake: ['Date'] });
      await orderDue(requestFor(fake, so) as any);
    },
  };
}

describe('the day an order must ship by', () => {
  it('is the seller’s own handling time, or else the store’s', async () => {
    const days = async (seller: Obj, settings: Obj = {}) => { const t = setup([item('i1')], { settings, sellers: [{ id: A, ...seller }] }); await t.sync(); return t.part().ship_by.slice(0, 10); };
    expect(await days({})).toBe('2027-01-11');
    expect(await days({ handling_days: 1 })).toBe('2027-01-07');
    expect(await days({ handling_days: 0 })).toBe('2027-01-06');
    expect(await days({ handling_days: null }, { sellers: { handling_days: 10 } })).toBe('2027-01-20');
    expect(await days({ handling_days: 1 }, { sellers: { handling_days: 10 } })).toBe('2027-01-07');
  });
  it('runs to the end of a working day, over weekends and new years', () => {
    for (const [from, days, by] of [['2027-01-08T23:59:59.999Z', 0, '2027-01-08'], ['2027-01-08T10:00:00Z', 5, '2027-01-15'], ['2027-01-09T00:00:00Z', 1, '2027-01-11'], ['2027-01-10T23:00:00Z', 5, '2027-01-15'], ['2026-12-30T12:00:00Z', 3, '2027-01-04'], ['2027-01-06T12:00:00Z', 60, '2027-03-31']] as const) {
      expect(iso(shipBy(at(from), days)), `${from} + ${days}`).toBe(`${by}T23:59:59.000Z`);
    }
  });
  it('counts from when the order is paid, not from when it was placed', async () => {
    const t = setup();
    Object.assign(t.o(), { paid: false, payment_total: 0 });
    await t.sync();
    expect(t.fake.db[SO] ?? []).toHaveLength(0);
    Object.assign(t.o(), { paid: true, payment_total: 20 });
    await t.sync(at('2027-01-20T12:00:00Z'));
    expect(t.part().ship_by).toBe('2027-01-25T23:59:59.000Z');
  });
  it('stays what the shopper was promised', async () => {
    const t = setup([item('i1', P1, { quantity: 2, price_total: 40 })]);
    await t.sync();
    t.fake.find(SELLERS, A)!.handling_days = 30;
    await t.sync(NOW + DAY_MS);
    t.line('i1').quantity_canceled = 1;
    t.line('i1').price_total = 20;
    await t.sync(NOW + 2 * DAY_MS);
    expect(t.part()).toMatchObject({ status: 'to_ship', ship_by: DUE });
  });
  it('isn’t there for a download, and is each seller’s own', async () => {
    const t = setup([item('i1', P1, { delivery: null }), item('i2', P2)], { sellers: [{ id: A }, { id: B, handling_days: 1 }] });
    await t.sync();
    expect([t.part(A).ship_by, t.part(B).ship_by]).toEqual([null, '2027-01-07T23:59:59.000Z']);
  });
  it('starts again for an item added once everything had shipped', async () => {
    const t = setup();
    await t.sync();
    await t.ship('i1', NOW + DAY_MS);
    t.o().items.push(item('i2'));
    Object.assign(t.o(), { grand_total: 40, payment_total: 40 });
    const added = at('2027-01-20T12:00:00Z');
    await t.sync(added);
    expect(await t.sees(added)).toMatchObject({ status: 'part_shipped', late: false, lateOnHome: 0 });
  });
});

describe('a late order', () => {
  it('is late once its day is over everywhere, on every screen', async () => {
    const t = setup();
    await t.sync();
    expect(await t.sees(at(DUE) + 12 * HOUR_MS)).toEqual({ status: 'to_ship', late: false, waiting: 1, lateOnHome: 0, money: 'after_shipping' });
    expect(await t.sees(at(DUE) + 12 * HOUR_MS + 1)).toMatchObject({ late: true, waiting: 1, lateOnHome: 1 });
  });
  it('stays late while part of it is still to go, and not after', async () => {
    const t = setup([item('i1', P1, { quantity: 2, price_total: 40 })]);
    await t.sync();
    const day = at('2027-01-13T10:00:00Z');
    await t.ship('i1', at('2027-01-08T10:00:00Z'));
    expect(await t.sees(day)).toMatchObject({ status: 'part_shipped', late: true, waiting: 1, lateOnHome: 1 });
    await t.ship('i1', day);
    expect(await t.sees(day + HOUR_MS)).toEqual({ status: 'shipped', late: false, waiting: 0, lateOnHome: 0, money: 'scheduled' });
    expect(t.part()).toMatchObject({ date_shipped: iso(day), on_time: false });
  });
  it('is not one whose items were canceled, or that has nothing to ship', async () => {
    const t = setup([item('i1'), item('i2', P2, { delivery: null })]);
    await t.sync();
    Object.assign(t.line('i1'), { quantity_canceled: 1, price_total: 0 });
    await t.sync();
    expect(await t.sees(NOW + 30 * DAY_MS, A)).toMatchObject({ status: 'canceled', late: false, waiting: 0, lateOnHome: 0 });
    expect(await t.sees(NOW + 30 * DAY_MS, B)).toMatchObject({ status: 'shipped', late: false, waiting: 0, lateOnHome: 0 });
    expect(t.part(A).on_time).toBeNull();
  });
  it('counts against the seller by the day the parcel left, however late Swell says so', async () => {
    const t = setup([item('i1'), item('i2', P2)]);
    await t.sync();
    t.fake.db.shipments!.push({ id: 's1', order_id: O, date_created: '2027-01-12T01:00:00.000Z', items: [{ order_item_id: 'i1' }] }, { id: 's2', order_id: O, date_created: '2027-01-12T12:00:00.000Z', items: [{ order_item_id: 'i2' }] });
    for (const n of ['i1', 'i2']) t.line(n).quantity_delivered = 1;
    await t.sync(NOW + 20 * DAY_MS);
    expect([t.part(A).on_time, t.part(B).on_time]).toEqual([true, false]);
    const swell = functionsApi(t.fake.swell);
    expect([await onTimeOf(swell, A), await onTimeOf(swell, B)]).toMatchObject([{ shipped: 1 }, { shipped: 1 }]);
  });
  it('is late again when its shipment is taken back', async () => {
    const t = setup();
    await t.sync();
    await t.ship('i1', NOW + DAY_MS);
    expect(await t.sees(NOW + 10 * DAY_MS)).toMatchObject({ late: false });
    t.fake.db.shipments![0]!.canceled = true;
    t.line('i1').quantity_delivered = 0;
    await t.sync(NOW + 10 * DAY_MS);
    expect(t.part()).toMatchObject({ status: 'to_ship', ship_by: DUE, date_shipped: null, on_time: null, payable_at: null });
    expect(await t.sees(NOW + 10 * DAY_MS)).toMatchObject({ late: true, money: 'after_shipping' });
  });
});

describe('when a seller’s money is ready', () => {
  it('waits for the last item, then for the hold', async () => {
    const t = setup([item('i1', P1, { quantity: 2, price_total: 40 })]);
    await t.sync();
    await t.ship('i1', NOW + DAY_MS);
    expect(t.part()).toMatchObject({ status: 'part_shipped', payable_at: null, date_shipped: null });
    await t.ship('i1', NOW + 2 * DAY_MS);
    expect(t.part()).toMatchObject({ status: 'shipped', date_shipped: iso(NOW + 2 * DAY_MS), payable_at: iso(NOW + 9 * DAY_MS), needs_settle: false });
    // the rest is canceled instead: the parcel already sent counts
    const u = setup([item('i1', P1, { quantity: 2, price_total: 40 })]);
    await u.sync();
    await u.ship('i1', NOW + DAY_MS);
    Object.assign(u.line('i1'), { quantity_canceled: 1, price_total: 20 });
    await u.sync(NOW + 5 * DAY_MS);
    expect(u.part()).toMatchObject({ status: 'shipped', on_time: true, payable_at: iso(NOW + 8 * DAY_MS) });
  });
  it('can wait from the purchase instead, shipped or not', async () => {
    const t = setup([item('i1')], { settings: { stripe: { pay_when: 'paid', hold_days: 2 } } });
    await t.sync();
    expect(await t.sees(NOW)).toMatchObject({ status: 'to_ship', money: 'scheduled' });
    await t.ship('i1', NOW + DAY_MS);
    expect(t.part().payable_at).toBe(iso(NOW + 2 * DAY_MS));
  });
  it('puts the order in line on its day, and not before', async () => {
    const t = setup();
    await t.sync();
    await t.ship('i1', NOW);
    const ready = NOW + 7 * DAY_MS;
    await t.due(ready - 1);
    expect(t.part().needs_settle).toBe(false);
    expect(t.fake.find(SELLERS, A)!.settle_at).toBeUndefined();
    await t.due(ready); // the order is worked out once more first
    expect(t.o().$app.seller_desk.sync_at).toBe(iso(ready));
    expect(t.part().needs_settle).toBe(false);
    await t.sync(ready + 1000);
    expect(t.part().needs_settle).toBe(true);
    expect(at(t.fake.find(SELLERS, A)!.settle_at) - ready).toBeLessThan(10_000);
    expect(t.fake.find(SELLERS, B)!.settle_at).toBeUndefined();
  });
  it('goes by the order as it is, not as the event remembers it', async () => {
    for (const now of [{ pay_status: 'paid' }, { pay_status: 'none' }, { payable_at: null }, { payable_at: iso(NOW + 9 * DAY_MS) }]) {
      const t = setup([], { db: { [SO]: [{ id: id('5'), seller_id: A, pay_status: 'waiting', payable_at: iso(NOW), needs_settle: false, ...now }] } });
      await t.due(NOW + DAY_MS, { id: id('5'), seller_id: A, pay_status: 'waiting', payable_at: iso(NOW) });
      expect(t.fake.writes(), JSON.stringify(now)).toHaveLength(0);
    }
    const gone = setup([], { db: { [SO]: [] } });
    await gone.due(NOW, { id: id('5'), seller_id: A });
    expect(gone.fake.writes()).toHaveLength(0);
  });
});

describe('the daily check', () => {
  const part = (n: string, more: Obj) => ({ id: id(n), seller_id: A, status: 'to_ship', pay_status: 'waiting', payable_at: null, needs_settle: false, ship_by: iso(NOW + DAY_MS), ...more });
  const marked = (t: ReturnType<typeof setup>, field: string) => t.fake.db[SO]!.filter((p) => p[field]).map((p) => p.id[0]);
  it('tells a seller once that an order should have gone out', async () => {
    const t = setup();
    await t.sync();
    await t.check(at('2027-01-11T12:20:00Z'));
    expect(t.part().late_at).toBeUndefined();
    await t.check(at('2027-01-12T12:20:00Z'));
    expect(t.part().late_at).toBe('2027-01-12T12:20:00.000Z');
    await t.check(at('2027-01-13T12:20:00Z'));
    await t.sync(at('2027-01-13T13:00:00Z'));
    expect(t.part().late_at).toBe('2027-01-12T12:20:00.000Z');
  });
  it('says so for orders with something left to send, and no others', async () => {
    const past = { ship_by: iso(NOW - 12 * HOUR_MS - 1) };
    const t = setup([], { db: { [SO]: [part('1', past), part('2', { ...past, status: 'part_shipped' }), part('3', { ...past, status: 'shipped' }), part('4', { ...past, status: 'canceled' }), part('5', {}), part('6', { ship_by: null }), part('7', { ...past, seller_id: B })] } });
    await t.check(NOW);
    expect(marked(t, 'late_at')).toEqual(['1', '2', '7']);
  });
  it('finds what a lost event left behind, and leaves the rest alone', async () => {
    const orders = ['1', '2', '3', '4', '5'].map((n) => ({ id: id(n), paid: true, date_updated: iso(NOW - 9 * DAY_MS), $app: { seller_desk: { split: true } } }));
    const t = setup([], { db: { orders, [SO]: [
      part('1', { status: 'shipped', payable_at: iso(NOW - 2 * HOUR_MS) }), part('2', { status: 'shipped', payable_at: iso(NOW - HOUR_MS / 2) }), part('3', { status: 'shipped', payable_at: iso(NOW + DAY_MS), seller_id: B }),
      part('4', { status: 'shipped', payable_at: iso(NOW - 9 * DAY_MS), pay_status: 'paid', seller_id: B }), part('5', { seller_id: B }),
    ].map((p) => ({ ...p, order_id: p.id })) } });
    await t.check(NOW);
    expect(t.fake.db.orders!.filter((o) => o.$app.seller_desk.sync_at).map((o) => o.id[0])).toEqual(['1']);
    expect([A, B].map((s) => t.fake.find(SELLERS, s)!.settle_at)).toEqual([undefined, undefined]);
  });
  it('goes on when an order is gone for good', async () => {
    const t = setup([], { db: { [SO]: [part('1', { status: 'shipped', payable_at: iso(NOW - 2 * HOUR_MS), order_id: id('f') }), part('2', { needs_settle: true })], [SELLERS]: [{ id: A, name: 'North Pier', status: 'approved' }] } });
    await t.check(NOW);
    expect(t.fake.find(SELLERS, A)!.settle_at).toBe(iso(NOW));
  });
  it('tries a stuck payment again, unless it was just tried', async () => {
    const at = async (retry_at: string | null) => { const t = setup([], { db: { [SO]: [part('1', { needs_settle: true, retry_at })] } }); await t.check(NOW); return t.fake.find(SELLERS, A)!.settle_at; };
    expect([await at(null), await at(iso(NOW - 2 * HOUR_MS)), await at(iso(NOW - 60_000)), await at(iso(NOW + HOUR_MS))]).toEqual([iso(NOW), iso(NOW), undefined, undefined]);
  });
  it('finds paid orders nobody divided', async () => {
    const order = (n: string, more: Obj) => ({ id: id(n), paid: true, date_created: iso(NOW - 20 * DAY_MS), date_updated: iso(NOW - DAY_MS), ...more });
    const t = setup([], { db: { [SO]: [], orders: [
      order('1', {}), order('2', { paid: false }), order('3', { draft: true }), order('4', { date_updated: iso(NOW - 60_000) }), order('5', { date_updated: iso(NOW - 8 * DAY_MS) }),
      order('9', { paid: false, grand_total: 0, date_created: iso(NOW - DAY_MS) }), order('c', { paid: false, grand_total: 0 }),
      order('a', { paid: false, grand_total: 0, canceled: true, date_created: iso(NOW - DAY_MS) }), order('b', { paid: false, grand_total: 0, trial: true, date_created: iso(NOW - DAY_MS) }),
      order('6', { $app: { seller_desk: { split: true } } }), order('7', { $app: { seller_desk: { split: false } } }), order('8', { $app: { other_app: { x: 1 } } }),
    ] } });
    await t.check(NOW);
    expect(t.fake.db.orders!.filter((o) => o.$app?.seller_desk?.sync_at).map((o) => o.id[0])).toEqual(['1', '9', '8']);
    expect(t.fake.writes()).toHaveLength(3);
  });
});
