// The app's own functions, run the way Swell runs them, over the in-memory store and Stripe beside this file:
// - an order's totals follow Swell's formulas, and a full payment sets `payment_marked` for good
// - a shipment raises order.delivered only when it completes the order, a refund order.refunded only when all of it is
//   refunded, a payment order.paid once and payment.succeeded each time; a return or an edit raises order.updated, and
//   placing one order.submitted
// - an event wakes a function when its conditions match; a scheduled one keeps a single run per record, at its formula's
//   time, made again only when a write changes that time; one that throws is tried again after a minute; a function's own
//   writes don't wake it
import { vi } from 'vitest';
import dailyCheck from '../../functions/daily-check';
import orderPoke from '../../functions/order-poke';
import orderSync, { config as syncConfig } from '../../functions/order-sync';
import sellerOrderDue, { config as dueConfig } from '../../functions/seller-order-due';
import sellerSettle from '../../functions/seller-settle';
import { DAY_MS, MINUTE_MS, type Obj } from '../../functions/lib/util';
import { fakeStripe, type FakeStripeOptions } from './fake-stripe';
import { fakeSwell, matches, newId, requestFor } from './fake-swell';

export const SO = 'apps/seller_desk/seller-orders';
export const TR = 'apps/seller_desk/transfers';
export const SE = 'apps/seller_desk/sellers';
export const RD = 'apps/seller_desk/refund-decisions';
export const DI = 'apps/seller_desk/disputes';
const id24 = (c: string) => c.repeat(24);
export const [A, B, PA, PB, PS] = ['a', 'b', '1', '2', '3'].map(id24) as [string, string, string, string, string];
export const START = Date.parse('2027-01-04T10:00:00Z'); // a Monday
const at = (ms: number) => new Date(ms).toISOString();
const DECIMALS: Record<string, number> = { JPY: 0, KWD: 3 };
const rounded = (n: number, o: Obj) => { const k = 10 ** (DECIMALS[o.currency] ?? 2); return Math.round(n * k) / k; }; // the order's totals
const kept = (n: number) => Math.round(n * 1e4) / 1e4; // an item's: Swell doesn't round those to cents

export interface Line { product: string; price: number; quantity?: number; discount?: number; tax?: number; delivery?: string | null }

export function world(options: { settings?: Obj; stripe?: FakeStripeOptions; sellers?: Obj[] } = {}) {
  vi.useFakeTimers({ toFake: ['Date'], now: START });
  const charges: Obj = { ...options.stripe?.charges };
  const stripe = fakeStripe({ balance: 10_000_000, ...options.stripe, charges: charges as any });
  let kill: { left: number } | null = null;
  let killer: ((kind: string) => number | null) | null = null; // for a kind of function: stop it after this many calls
  let trouble: ((method: string, url: string, data: any) => boolean) | null = null; // one Swell call that fails
  const sentWith = new Map<string, string>();
  const fake = fakeSwell({
    stripe: async (path, init) => {
      // Stripe refuses a key used again with other parameters: https://docs.stripe.com/api/idempotent_requests
      const key = new Headers((init as any)?.headers).get('Idempotency-Key');
      if (key && sentWith.has(key) && sentWith.get(key) !== String((init as any).body)) return new Response(JSON.stringify({ error: { type: 'idempotency_error', message: 'Keys for idempotent requests can only be used with the same parameters they were first used with.' } }), { status: 400 });
      if (key) sentWith.set(key, String((init as any).body));
      if (kill && --kill.left < 0) throw new Error('killed');
      return stripe.handle(path, init);
    },
    fail: (method, url, data) => {
      if (kill && --kill.left < 0) return new Error('killed');
      if (trouble?.(method, url, data)) { trouble = null; return new Error('Swell answered 500'); }
      return null;
    },
    settings: { stripe: { stripe_key: 'rk_test_12345678', ...options.settings?.stripe }, commission: options.settings?.commission ?? {}, sellers: {} },
    db: {
      orders: [], payments: [], 'payments:refunds': [], shipments: [], returns: [],
      products: [PA, PB, PS].map((p, i) => ({ id: p, name: `Product ${i + 1}`, $app: { seller_desk: { seller_id: [A, B, null][i] } } })),
      [SE]: options.sellers ?? [A, B].map((s, i) => ({ id: s, name: `Seller ${i + 1}`, email: `s${i}@example.com`, status: 'active', date_created: at(START - 365 * DAY_MS), stripe: { account_id: `acct_${i + 1}`, ready: true } })),
      [SO]: [], [TR]: [], [RD]: [], [DI]: [],
    },
  });
  const db = fake.db as Record<string, Obj[]>;
  const log: string[] = [];

  // ---- Swell ----
  function totals(o: Obj) {
    for (const i of o.items) {
      const total = i.quantity - i.quantity_canceled;
      Object.assign(i, {
        price_total: kept(i.price * total), discount_total: kept(i.discount_unit * total), tax_total: kept(i.tax_unit * total),
        return_price_total: kept(i.price * i.quantity_returned), return_discount_total: kept(i.discount_unit * i.quantity_returned), return_tax_total: kept(i.tax_unit * i.quantity_returned),
      });
    }
    const sum = (f: (i: Obj) => number) => o.items.reduce((n: number, i: Obj) => n + f(i), 0);
    const taxIn = o.item_tax_included === true;
    o.shipment_total = rounded((o.shipment_price ?? 0) - (o.shipment_discount ?? 0), o);
    o.grand_total = rounded(sum((i) => i.price_total - i.discount_total + (taxIn ? 0 : i.tax_total)) + o.shipment_total + (o.shipment_tax_included ? 0 : o.shipment_tax ?? 0), o);
    o.return_total = rounded(sum((i) => i.return_price_total - i.return_discount_total + (taxIn ? 0 : i.return_tax_total)) + (o.return_credit_total ?? 0), o);
    o.payment_balance = rounded(o.payment_total - o.refund_total - o.grand_total + o.return_total, o);
    o.date_updated = at(Date.now());
    o.paid = !o.draft && !o.canceled && Boolean(o.payment_marked || (o.payment_total > 0 && o.payment_balance >= 0));
  }
  const order = (oid: string) => db.orders!.find((o) => o.id === oid)!;
  const waiting = new Map<string, number>(); // the runs to come: key → time
  const types = new Map<string, string>(); // the event a run is for
  const seen = new Map<string, string | null>(); // the time a schedule's formula gave last
  const orderChanged = (oid: string, type = 'order.updated') => {
    const o = order(oid);
    if (o && matches(o, syncConfig.model!.conditions as Obj)) { waiting.set(`sync:${oid}`, Date.now()); types.set(`sync:${oid}`, type); }
  };
  const poke = (oid: string, type = 'shipment.created') => { const key = `poke:${oid}:${newId()}`; waiting.set(key, Date.now()); types.set(key, type); };

  function schedules() {
    for (const s of db[SE]!) {
      const key = `settle:${s.id}`;
      const t = s.settle_at ?? null;
      if (t !== (seen.get(key) ?? null)) { seen.set(key, t); if (t) waiting.set(key, Date.parse(t)); else waiting.delete(key); }
    }
    for (const so of db[SO]!) {
      const key = `due:${so.id}`;
      const t = so.payable_at ?? null;
      const changed = t !== (seen.get(key) ?? null);
      seen.set(key, t);
      if (!t || !matches(so, dueConfig.model!.conditions as Obj)) waiting.delete(key);
      else if (changed || waiting.has(key)) waiting.set(key, Date.parse(t));
      else if (Date.parse(t) > Date.now()) waiting.set(key, Date.parse(t));
    }
  }

  const request = (data: Obj) => Object.assign(requestFor(fake, data), { environmentId: 'test' }) as SwellRequest;
  async function invoke(key: string) {
    const [kind, rid] = key.split(':') as [string, string];
    const syncs = new Map(db.orders!.map((o) => [o.id, o.$app?.seller_desk?.sync_at]));
    const run = async () => {
      if (kind === 'sync') return orderSync(request({ ...order(rid), id: rid, $event: { type: types.get(key) ?? 'order.updated' } }));
      if (kind === 'poke') return orderPoke(request({ id: newId(), order_id: rid, $event: { type: types.get(key) } }));
      if (kind === 'settle') return sellerSettle(request({ id: rid }));
      if (kind === 'due') return sellerOrderDue(request({ id: rid }));
      if (kind === 'daily') return dailyCheck(request({}));
    };
    let failed = false;
    vi.setSystemTime(Date.now() + 40);
    const stop = killer?.(kind) ?? null;
    if (stop !== null) kill = { left: stop };
    try { await run(); } catch (err) { failed = true; log.push(`${key} failed: ${(err as Error).message}`); }
    kill = null;
    log.push(`${at(Date.now())} ${key}${failed ? ' x' : ''}`);
    schedules();
    for (const o of db.orders!) if (o.$app?.seller_desk?.sync_at !== syncs.get(o.id)) orderChanged(o.id);
    if (failed) waiting.set(key, Math.min(waiting.get(key) ?? Infinity, Date.now() + MINUTE_MS));
  }

  // Runs everything due until `to`, the daily check at 12:20 UTC with it
  async function until(to: number) {
    schedules();
    for (let n = 0; n < 5000; n++) {
      const day = Date.parse(`${at(Date.now()).slice(0, 10)}T12:20:00Z`);
      const daily = day > Date.now() ? day : day + DAY_MS;
      const next = [...waiting].sort((a, b) => a[1] - b[1])[0];
      const time = Math.min(next?.[1] ?? Infinity, daily);
      if (time > to) break;
      if (time > Date.now()) vi.setSystemTime(time);
      if (next && next[1] <= daily) { waiting.delete(next[0]); await invoke(next[0]); }
      else { vi.setSystemTime(daily + 1); await invoke('daily'); }
    }
    if (to > Date.now()) vi.setSystemTime(to);
  }
  const settle = () => until(Date.now() + 20_000);

  let n = 0;
  const w = {
    fake, db, stripe: stripe.state, log, waiting, charges, order,
    until, settle, days: (d: number) => until(Date.now() + d * DAY_MS), invoke,
    failOnce(f: NonNullable<typeof trouble>) { trouble = f; },
    killer(f: typeof killer) { killer = f; },
    killAfter(calls: number) { kill = { left: calls }; },
    part: (seller: string, oid = db.orders![0]!.id) => db[SO]!.find((s) => s.seller_id === seller && s.order_id === oid)!,
    seller: (s: string) => db[SE]!.find((x) => x.id === s)!,
    // what the seller really got from Stripe, in minor units
    got: (account: string) => stripe.state.transfers.filter((t) => t.destination === account).reduce((x, t) => x + t.amount, 0) - stripe.state.reversals.filter((r) => stripe.state.transfers.find((t) => t.id === r.transfer)?.destination === account).reduce((x, r) => x + r.amount, 0),
    place(lines: Line[], more: Obj = {}, pay = true): string {
      const oid = (0x100000 + ++n).toString(16).padStart(24, 'c');
      const o: Obj = {
        id: oid, number: String(1000 + n), currency: 'USD', date_created: at(Date.now()), shipping: { name: 'Ana Ruiz', address1: '5 Quay St' }, payment_total: 0, refund_total: 0,
        items: lines.map((l, i) => ({ id: `${oid.slice(0, 22)}0${i}`.slice(-24), product_id: l.product, product_name: 'Item', delivery: l.delivery === undefined ? 'shipment' : l.delivery, price: l.price, quantity: l.quantity ?? 1, quantity_canceled: 0, quantity_returned: 0, quantity_delivered: 0, discount_unit: l.discount ?? 0, tax_unit: l.tax ?? 0 })),
        ...more,
      };
      o.items.forEach((i: Obj, k: number) => { i.id = `${oid}-${k}`; });
      db.orders!.push(o);
      totals(o);
      if (!o.draft) orderChanged(oid, 'order.submitted');
      if (pay) w.pay(oid, o.grand_total); // order.paid takes its place
      return oid;
    },
    pay(oid: string, amount: number, tx?: string) {
      const ch = tx ?? `ch_${oid.slice(-6)}x${db.payments!.length}`;
      const o = order(oid);
      if (!tx) charges[ch] = { amount: Math.round(amount * 100), currency: o.currency.toLowerCase() };
      db.payments!.push({ id: newId(), order_id: oid, amount, transaction_id: ch, success: true, captured: true });
      paymentTotals(oid);
      return ch;
    },
    void(oid: string) { for (const p of db.payments!.filter((x) => x.order_id === oid)) p.void = true; paymentTotals(oid, 'payment.voided'); },
    refund(oid: string, amount: number) {
      const r = { id: newId(), order_id: oid, amount, success: true, void: false, date_created: at(Date.now()) };
      db['payments:refunds']!.push(r);
      refundTotals(oid);
      return r.id;
    },
    voidRefund(rid: string) { const r = db['payments:refunds']!.find((x) => x.id === rid)!; r.void = true; refundTotals(r.order_id); },
    ship(oid: string, line: number, quantity = 1) {
      const o = order(oid);
      db.shipments!.push({ id: newId(), order_id: oid, date_created: at(Date.now()), items: [{ order_item_id: o.items[line].id, quantity }] });
      o.items[line].quantity_delivered += quantity;
      poke(oid);
      const left = o.items.reduce((n: number, i: Obj) => n + (i.delivery === 'shipment' ? i.quantity - i.quantity_canceled - i.quantity_delivered : 0), 0);
      if (left <= 0 && !o.delivered) { o.delivered = true; orderChanged(oid); }
    },
    cancel(oid: string, line: number, quantity = 1) { const o = order(oid); o.items[line].quantity_canceled += quantity; totals(o); orderChanged(oid); },
    cancelOrder(oid: string) { const o = order(oid); o.canceled = true; totals(o); orderChanged(oid); },
    giveBack(oid: string, line: number, quantity = 1, credit = 0) { const o = order(oid); o.items[line].quantity_returned += quantity; o.return_credit_total = (o.return_credit_total ?? 0) + credit; totals(o); orderChanged(oid); poke(oid); },
    add(oid: string, l: Line) { const o = order(oid); o.items.push({ id: `${oid}-${o.items.length}`, product_id: l.product, product_name: 'Item', delivery: 'shipment', price: l.price, quantity: l.quantity ?? 1, quantity_canceled: 0, quantity_returned: 0, quantity_delivered: 0, discount_unit: 0, tax_unit: 0 }); totals(o); orderChanged(oid); },
    dispute(oid: string, status: string, amount?: number) {
      const has = db[DI]!.find((d) => d.order_id === oid);
      if (has) has.status = status;
      else db[DI]!.push({ id: newId(), stripe_id: `dp_${oid}`, order_id: oid, amount: amount ?? order(oid).payment_total, currency: 'USD', status });
      poke(oid);
    },
    placed(oid: string, shares: Obj[]) { const d = db[RD]!.find((x) => x.order_id === oid && x.status === 'open')!; Object.assign(d, { status: 'placed', shares, date_placed: at(Date.now()) }); poke(oid); },
  };
  // updateOrderPaymentTotals: the order raises order.paid only, and only when `paid` turns true
  function paymentTotals(oid: string, type = 'payment.succeeded') {
    const o = order(oid);
    const was = o.paid;
    o.payment_total = rounded(db.payments!.filter((p) => p.order_id === oid && p.success && !p.void && p.captured !== false).reduce((x, p) => x + p.amount, 0), o);
    totals(o);
    o.payment_marked = Boolean(o.payment_marked) || o.payment_total >= o.grand_total;
    totals(o);
    if (o.paid && !was) orderChanged(oid, 'order.paid');
    poke(oid, type);
  }
  function refundTotals(oid: string) {
    const o = order(oid);
    o.refund_total = rounded(db['payments:refunds']!.filter((r) => r.order_id === oid && !r.void).reduce((x, r) => x + r.amount, 0), o);
    totals(o);
    if (o.refund_total > 0 && o.refund_total >= o.payment_total) orderChanged(oid, 'order.refunded');
    poke(oid, 'payment.refund.created');
  }
  return w;
}
export type World = ReturnType<typeof world>;
