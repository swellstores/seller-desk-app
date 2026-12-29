// Divides an order between its sellers and keeps each seller's part (`seller-orders`) true to the order as it stands
// (docs/design.md). Called by functions/order-sync.ts, one run at a time per order.
//
// It never adds up events: every run works the whole order out again, so a missed or repeated event changes nothing.
import { fromMinor, toMinor } from './money';
import type { AppSettings } from './settings';
import { isPosted, paidByHand, rateFor, splitOrder, type Amounts, type OrderSplit, type Owner, type PaidFor, type Placed, type SellerPart, type SplitRules } from './split';
import type { StoreApi } from './store-api';
import { APP_ID, appOf, DAY_MS, DISPUTES, HOUR_MS, isDuplicate, isObj, isRecordId, num, oneLine, REFUND_DECISIONS, resultsOf, SELLER_ORDERS, SELLERS, type Obj } from './util';

export interface OrderSyncDeps { swell: StoreApi; settings: AppSettings; now: number }

// The rules an order was bought under. A later change of settings is for new orders only.
export interface OrderRules extends SplitRules { disputes_by: 'seller' | 'store' }

export interface SyncResult { sellers: number; settle: string[]; state: 'skipped' | 'store_only' | 'divided' }

const iso = (ms: number) => new Date(ms).toISOString();
const same = (a: unknown, b: unknown): boolean => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
const sorted = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(sorted);
  if (isObj(v)) return Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== null && v[k] !== undefined).map((k) => [k, sorted(v[k])]));
  return v ?? null;
};

// A ship-by day ends at 23:59 UTC, when it's still afternoon in California: an order is late once the day is over everywhere
export const LATE_GRACE_MS = 12 * HOUR_MS;

// The last moment of the working day `days` after `from`: Saturdays and Sundays don't count
export function shipBy(from: number, days: number): number {
  const d = new Date(from);
  let left = days;
  while (left > 0 || d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) left -= 1;
    if (left < 0) break; // started on a weekend: the first working day counts as day 0
  }
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 23, 59, 59);
}

const imageOf = (p: Obj | undefined, variantId: unknown): string | null => {
  const from = (o: unknown) => (isObj(o) && Array.isArray(o.images) && isObj(o.images[0]) && isObj(o.images[0].file) ? String(o.images[0].file.url ?? '') || null : null);
  const variants = isObj(p?.variants) ? resultsOf(p!.variants) : [];
  return from(variants.find((v) => String(v.id) === String(variantId))) ?? from(p);
};

// What a seller needs to post a parcel, and no more: no email, no billing, no totals of other sellers
function buyerOf(order: Obj, ships: boolean): Obj {
  const s: Obj = isObj(order.shipping) ? order.shipping : {};
  const name = oneLine(s.name, 200) || oneLine(`${s.first_name ?? ''} ${s.last_name ?? ''}`, 200);
  if (!ships) return { name };
  return {
    name, phone: oneLine(s.phone, 60), address1: oneLine(s.address1, 300), address2: oneLine(s.address2, 300), city: oneLine(s.city, 120),
    state: oneLine(s.state, 120), zip: oneLine(s.zip, 40), country: oneLine(s.country, 2),
    note: typeof order.comments === 'string' ? order.comments.trim().slice(0, 1000) : '',
  };
}

function lineOf(item: Obj, frozen: Obj, currency: string): Obj {
  return {
    ...frozen,
    quantity: num(item.quantity), canceled: num(item.quantity_canceled), returned: num(item.quantity_returned), shipped: num(item.quantity_delivered),
    price: fromMinor(toMinor(item.price, currency), currency), total: fromMinor(toMinor(item.price_total, currency), currency),
  };
}

function freeze(item: Obj, product: Obj | undefined, rate: number): Obj {
  const variant = product && isObj(product.variants) ? resultsOf(product.variants).find((v) => String(v.id) === String(item.variant_id)) : undefined;
  return {
    item_id: String(item.id), product_id: item.product_id ?? null, variant_id: item.variant_id ?? null,
    name: oneLine(item.product_name, 300) || oneLine(product?.name, 300) || 'Item',
    variant: oneLine(item.variant_name, 300) || null,
    options: (Array.isArray(item.options) ? item.options : []).filter(isObj).map((o) => `${oneLine(o.name, 60)}: ${oneLine(String(o.value ?? ''), 120)}`).join(', ').slice(0, 500) || null,
    sku: oneLine(variant?.sku ?? product?.sku, 120) || null,
    image: imageOf(product, item.variant_id),
    rate, ships: isPosted(item),
  };
}

// Who sold the items this order hasn't been asked about yet, and at what rate. An order from before a seller had their shop
// was the store's own sale, whoever has the product now.
async function newOwners(deps: OrderSyncDeps, order: Obj, items: readonly Obj[]): Promise<{ lines: Map<string, { seller_id: string; frozen: Obj }>; store: string[] }> {
  const { swell, settings } = deps;
  const lines = new Map<string, { seller_id: string; frozen: Obj }>();
  const store: string[] = [];
  const ids = [...new Set(items.map((i) => String(i.product_id ?? '')).filter(isRecordId))];
  const products = new Map((ids.length ? resultsOf(await swell.get('/products', { where: { id: { $in: ids } }, limit: 1000, expand: 'variants:1000' })) : []).map((p) => [String(p.id), p]));
  const sellerIds = [...new Set([...products.values()].map((p) => String(appOf(p).seller_id ?? '')).filter(isRecordId))];
  const sellers = new Map((sellerIds.length ? resultsOf(await swell.get(SELLERS, { where: { id: { $in: sellerIds } }, limit: 1000 })) : []).map((s) => [String(s.id), s]));
  const departments = await departmentsOf(swell, [...products.values()].filter((p) => sellers.has(String(appOf(p).seller_id)) && !isRate(sellers.get(String(appOf(p).seller_id)))));
  for (const item of items) {
    const product = products.get(String(item.product_id));
    const seller = product ? sellers.get(String(appOf(product).seller_id)) : undefined;
    if (!product || !seller || item.delivery === 'giftcard' || Date.parse(order.date_created) < Date.parse(seller.date_created)) {
      store.push(String(item.id));
      continue;
    }
    const rate = rateFor(seller, departments.get(String(product.id)) ?? [], settings.default_rate);
    lines.set(String(item.id), { seller_id: String(seller.id), frozen: freeze(item, product, rate) });
  }
  return { lines, store };
}
const isRate = (s: Obj | undefined) => typeof s?.commission_rate === 'number';

// Each product's department and its parents, closest first. Nothing is read unless some department has its own rate.
async function departmentsOf(swell: StoreApi, products: readonly Obj[]): Promise<Map<string, Obj[]>> {
  const out = new Map<string, Obj[]>();
  if (!products.length) return out;
  const rated = resultsOf(await swell.get('/categories', { where: { [`$app.${APP_ID}.commission_rate`]: { $ne: null } }, limit: 1000 }));
  if (!rated.length) return out;
  const known = new Map<string, Obj | null>(rated.map((c) => [String(c.id), c]));
  const read = async (id: string) => {
    if (!known.has(id)) known.set(id, (await swell.get(`/categories/${id}`)) ?? null);
    return known.get(id) ?? null;
  };
  for (const p of products) {
    const linked = isObj(p.category_index) && Array.isArray(p.category_index.id) ? p.category_index.id.map(String) : [];
    const chain: Obj[] = [];
    // the primary category first, then its others; a seller's own page is no department
    for (const start of [...new Set([String(p.category_id ?? ''), ...linked])].filter(isRecordId)) {
      let id: string | null = start;
      for (let depth = 0; id && depth < 8; depth++) {
        const c: Obj | null = await read(id);
        if (!c || appOf(c).seller_id) break;
        chain.push({ commission_rate: appOf(c).commission_rate });
        id = isRecordId(c.parent_id) ? String(c.parent_id) : null;
      }
      if (chain.some(isRate)) break;
    }
    out.set(String(p.id), chain);
  }
  return out;
}

const major = (a: Amounts, currency: string): Obj => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, fromMinor(v, currency)]));
const NOTHING: Amounts = { items: 0, discounts: 0, shipping: 0, tax: 0, commission: 0, fee: 0, refunds: 0, commission_back: 0, net: 0, customer_total: 0 };

// The day the last of a seller's items went out
async function shippedAt(swell: StoreApi, orderId: string, part: SellerPart, now: number): Promise<number> {
  if (!part.ships) return now;
  const shipments = resultsOf(await swell.get('/shipments', { where: { order_id: orderId, canceled: { $ne: true }, draft: { $ne: true } }, limit: 100 }));
  const own = new Set(part.item_ids);
  const dates = shipments.filter((s) => Array.isArray(s.items) && s.items.some((i: Obj) => own.has(String(i?.order_item_id)))).map((s) => Date.parse(String(s.date_created))).filter(Number.isFinite);
  return dates.length ? Math.min(now, Math.max(...dates)) : now;
}

// Placed with nothing to pay, by a coupon or because its items are free: Swell never marks such an order as paid
const isFree = (order: Obj, items: readonly Obj[]): boolean => num(order.grand_total) === 0 && order.canceled !== true && order.trial !== true && items.some((i) => num(i.quantity) > num(i.quantity_canceled));

// What was noted on an order counts for that order only: Swell copies an app's fields from an order to the subscription
// bought in it, and from there to every renewal
export const notesOf = (order: Obj): Obj => (String(appOf(order).order_id ?? '') === String(order.id) ? appOf(order) : {});

// What was marked as paid by hand, still without a payment. Swell sets the mark itself when payments reach the total, and
// keeps it when they're voided, so the amount is worked out when the mark is first seen and only goes down after that, as
// the money that was on its way arrives.
async function handPaid(swell: StoreApi, order: Obj, app: Obj, currency: string): Promise<number> {
  if (order.payment_marked !== true) return 0;
  const m = (v: unknown) => toMinor(v, currency);
  const payments = m(order.payment_total);
  if (typeof app.marked_paid === 'number') {
    const was = m(app.marked_paid);
    return was - Math.max(0, Math.min(was, payments - m(app.marked_with), payments + was - m(order.grand_total)));
  }
  const byHand = paidByHand(order, currency);
  if (!byHand || typeof app.split === 'boolean') return byHand;
  // The first look at an order, and it may have changed since it was paid: then its payments set the mark, voided ones too
  const made = resultsOf(await swell.get('/payments', { where: { order_id: order.id }, limit: 100, fields: 'amount,success' })).filter((p) => p.success === true).reduce((n, p) => n + m(p.amount), 0);
  return made > 0 && (typeof app.placed_total !== 'number' || made >= m(app.placed_total)) ? 0 : byHand;
}

export async function syncOrder(deps: OrderSyncDeps, orderId: string): Promise<SyncResult> {
  const { swell, settings, now } = deps;
  const started = Date.now();
  const order = await swell.get(`/orders/${orderId}`);
  if (!isObj(order) || !order.id) return orderDeleted(deps, orderId);
  if (order.draft === true) return { sellers: 0, settle: [], state: 'skipped' };
  const note = (data: Obj) => swell.put(`/orders/${orderId}`, { $app: { [APP_ID]: { order_id: orderId, ...data } } });
  const app = notesOf(order);
  // another order's notes go first: a later write would only be added to them
  const foreign = app === appOf(order) ? {} : Object.fromEntries(Object.keys(appOf(order)).filter((k) => k !== 'order_id' && k !== 'sync_at').map((k) => [k, null]));
  if (Object.keys(foreign).length) await note(foreign);
  const items: Obj[] = (Array.isArray(order.items) ? order.items : []).filter((i: unknown): i is Obj => isObj(i) && Boolean(i.id));
  const storeItems: string[] = Array.isArray(app.store_items) ? app.store_items.map(String) : [];
  // Read unless all of it is known to be the store's own: a run that stopped after writing some parts leaves them there,
  // and the order doesn't say it's divided
  const ownSale = app.split === false && items.every((i) => storeItems.includes(String(i.id)));
  const parts = ownSale ? [] : resultsOf(await swell.get(SELLER_ORDERS, { where: { order_id: orderId }, sort: 'date_created asc', limit: 1000 }));
  // Nobody ships or is owed anything before the order is paid once. After that a refund may leave it "unpaid".
  const due = app.split === true || parts.length > 0 || order.paid === true || isFree(order, items);
  if (!due && order.canceled === true) return { sellers: 0, settle: [], state: 'skipped' };

  const currency = String(order.currency || 'USD').toUpperCase();
  const frozen = new Map<string, { seller_id: string; frozen: Obj }>();
  for (const i of items) {
    const b = isObj(app.bought) ? app.bought[String(i.id)] : null;
    if (isObj(b)) frozen.set(String(i.id), { seller_id: String(b.seller_id), frozen: (({ seller_id, ...line }) => line)(b) });
  }
  for (const p of parts) for (const l of Array.isArray(p.lines) ? p.lines : []) frozen.set(String(l.item_id), { seller_id: String(p.seller_id), frozen: l });

  // The rules of the day of purchase, with the fee in the order's own currency. Swell can leave the rate out of an order in
  // another currency: no fee then, rather than 300 dollars for 300 yen.
  const rate = num(order.currency_rate) || (order.currency_base && String(order.currency_base).toUpperCase() !== currency ? 0 : 1);
  const rules: OrderRules = {
    ...settings.rules, fixed_fee: fromMinor(toMinor(settings.rules.fixed_fee * rate, currency), currency), disputes_by: settings.stripe.disputes_by,
    ...(isObj(app.rules) ? app.rules : {}),
  };
  const unknown = items.filter((i) => !frozen.has(String(i.id)) && !storeItems.includes(String(i.id)));
  const found = await newOwners(deps, order, unknown);
  for (const [id, v] of found.lines) frozen.set(id, v);
  storeItems.push(...found.store);
  const byHand = await handPaid(swell, order, app, currency);
  const marked = order.payment_marked === true ? { marked_paid: fromMinor(byHand, currency), marked_with: num(order.payment_total) } : { marked_paid: null, marked_with: null };
  const changed = (next: Obj) => Object.entries(next).some(([k, v]) => !same(v, app[k]));
  const paidFor: PaidFor = Object.fromEntries(Object.entries(isObj(app.paid_for) ? app.paid_for : {}).filter(([, x]) => isObj(x)).map(([id, x]) => [id, { quantity: num(x.quantity), canceled: num(x.canceled), total: toMinor(x.total, currency) }]));
  const unasked: Placed[] = Object.entries(isObj(app.refund_shares) ? app.refund_shares : {}).filter(([, x]) => isObj(x)).map(([key, x]) => ({ seller_id: key === 'store' ? null : key, amount: toMinor(x.amount, currency), placed: toMinor(x.placed ?? x.amount, currency), dropped: toMinor(x.dropped, currency), gone: toMinor(x.gone, currency) }));
  // What the next look at the order has to know
  const known = (split: OrderSplit): Obj => {
    const paid_for = Object.fromEntries(Object.entries(split.paid_for).map(([id, x]) => [id, { ...x, total: fromMinor(x.total, currency) }]));
    // While something still has to be given back it isn't known what the shares were for
    if (split.to_refund > 0) return { paid_for };
    const refund_shares = Object.fromEntries(split.placed.filter((x) => !x.of && (x.placed ?? x.amount) - (x.dropped ?? 0) > 0).map((x) => {
      const key = x.seller_id ?? 'store';
      const share = { amount: fromMinor(x.amount, currency), placed: fromMinor(x.placed ?? x.amount, currency), dropped: fromMinor(x.dropped ?? 0, currency), gone: fromMinor(x.gone ?? 0, currency) };
      const was = app.refund_shares?.[key];
      return [key, { ...share, date: isObj(was) && same(share, { ...was, date: null }) ? was.date : iso(now) }];
    }));
    return { paid_for, refund_shares };
  };
  const noteAll = async (next: Obj) => {
    if (!changed(next)) return;
    // a share that no longer counts is left out, and Swell would keep it
    const dropped = isObj(next.refund_shares) ? Object.keys(app.refund_shares ?? {}).filter((k) => !(k in next.refund_shares)).map((k) => [k, null]) : [];
    await note({ ...next, ...(dropped.length ? { refund_shares: { ...next.refund_shares, ...Object.fromEntries(dropped) } } : {}) });
  };
  if (!frozen.size) {
    // a seller's item can still be added, and then it matters what the store's own items had cost and what was refunded
    const own = due ? known(splitOrder(order, new Map(), rules, { placed: unasked, voided: await voidedOf(swell, order, [], app.refund_shares, currency), paid_by_hand: byHand, paid_for: paidFor })) : {};
    await noteAll({ split: false, store_items: storeItems, ...own, ...marked });
    return { sellers: 0, settle: [], state: 'store_only' };
  }
  if (!due) {
    // Placed but not paid yet, by bank transfer say: what is true today is kept for the day it is
    const next = { placed_total: num(order.grand_total), ...(unknown.length ? { bought: { ...app.bought, ...Object.fromEntries([...found.lines].map(([id, v]) => [id, { ...v.frozen, seller_id: v.seller_id }])) }, store_items: storeItems, rules } : {}) };
    if (changed(next)) await note(next);
    return { sellers: 0, settle: [], state: 'skipped' };
  }

  const [decisions, disputes, sellerRows] = await Promise.all([
    swell.get(REFUND_DECISIONS, { where: { order_id: orderId }, sort: 'date_created asc', limit: 100 }).then(resultsOf),
    swell.get(DISPUTES, { where: { order_id: orderId }, limit: 100 }).then(resultsOf),
    swell.get(SELLERS, { where: { id: { $in: [...new Set([...frozen.values()].map((v) => v.seller_id))] } }, limit: 1000 }).then(resultsOf),
  ]);
  const sellers = new Map(sellerRows.map((s) => [String(s.id), s]));
  const answered = decisions.filter((d) => d.status === 'placed' && Array.isArray(d.shares));
  const placed: Placed[] = [
    ...unasked,
    ...answered.flatMap((d) => (d.shares as Obj[]).map((s, i) => ({
      seller_id: s.seller_id ? String(s.seller_id) : null, amount: toMinor(s.amount, currency), of: String(d.id),
      placed: toMinor(Array.isArray(d.shares_placed) ? d.shares_placed[i]?.amount : s.amount, currency), dropped: toMinor(s.dropped, currency), gone: toMinor(d.gone?.[s.seller_id ? String(s.seller_id) : 'store'], currency),
    }))),
  ];
  const lost = disputes.filter((d) => d.status === 'lost').reduce((n, d) => n + toMinor(d.amount, currency), 0);
  const owners = new Map<string, Owner>([...frozen].map(([id, v]) => [id, { seller_id: v.seller_id, rate: num(v.frozen.rate) }]));
  const split = splitOrder(order, owners, rules, { placed, voided: await voidedOf(swell, order, answered, app.refund_shares, currency), lost_disputes: lost, disputes_by: rules.disputes_by, paid_by_hand: byHand, paid_for: paidFor });
  const hold = disputes.some((d) => d.status === 'open') ? 'dispute' : split.unpaid > 0 ? 'order_unpaid' : split.to_place > 0 ? 'refund_to_place' : null;

  const settle: string[] = [];
  const byItem = new Map(items.map((i) => [String(i.id), i]));
  const existing = new Map(parts.map((p) => [String(p.seller_id), p]));
  let created = parts.length;
  // A seller whose every item was edited out of the order still has a part: it goes to nothing
  const gone: SellerPart[] = parts.filter((p) => !split.sellers.some((s) => s.seller_id === String(p.seller_id))).map((p) => ({ seller_id: String(p.seller_id), item_ids: [], amounts: NOTHING, ship: 'canceled', ships: false }));

  for (const part of [...split.sellers, ...gone]) {
    const seller = sellers.get(part.seller_id);
    const was = existing.get(part.seller_id);
    const before: Obj[] = Array.isArray(was?.lines) ? was!.lines : [];
    const lines: Obj[] = [
      ...part.item_ids.map((id) => lineOf(byItem.get(id)!, frozen.get(id)!.frozen, currency)),
      ...before.filter((l) => !byItem.has(String(l.item_id))).map((l) => ({ ...l, canceled: num(l.quantity), total: 0 })),
    ];
    const done = part.ship === 'shipped';
    // something to send after everything had gone, or was canceled, starts a new ship-by day
    const left = (l: Obj | undefined) => num(l?.quantity) - num(l?.canceled);
    const again = !done && part.ship !== 'canceled' && (was?.status === 'canceled' || (was?.status === 'shipped' && lines.some((l) => left(l) > left(before.find((x) => String(x.item_id) === String(l.item_id))))));
    const dateShipped = done ? (was?.date_shipped ? Date.parse(String(was.date_shipped)) : await shippedAt(swell, orderId, part, now)) : null;
    const dueShip = was?.ship_by && !again ? Date.parse(String(was.ship_by)) : part.ships ? shipBy(now, typeof seller?.handling_days === 'number' ? seller.handling_days : settings.sellers.handling_days) : null;
    const ready = part.ship === 'canceled' ? false : settings.stripe.pay_when === 'paid' || done;
    const from = settings.stripe.pay_when === 'paid' && !was ? now : dateShipped ?? now;
    const payableAt = !ready ? null : was?.payable_at ? Date.parse(String(was.payable_at)) : from + (typeof seller?.hold_days === 'number' ? seller.hold_days : settings.stripe.hold_days) * DAY_MS;
    const data: Obj = {
      currency,
      amounts: major(part.amounts, currency),
      status: part.ship,
      ship_by: dueShip ? iso(dueShip) : null,
      date_shipped: dateShipped ? iso(dateShipped) : null,
      on_time: done && part.ships && dueShip ? dateShipped! <= dueShip + LATE_GRACE_MS : null,
      payable_at: payableAt ? iso(payableAt) : null,
      order_hold: hold,
      ...(again ? { late_at: null } : {}),
      ...(part.ship !== 'canceled' ? { canceled_by: null } : {}),
    };
    const buyer = part.item_ids.length ? buyerOf(order, part.ships || lines.some((l) => l.ships)) : was?.buyer ?? {};
    const net = part.amounts.net;
    const payableNow = payableAt !== null && payableAt <= now;

    if (!was) {
      const act = net < 0 || payableNow;
      const record: Obj = {
        ...data, lines, buyer,
        key: `${orderId}:${part.seller_id}`, number: `${order.number}-${++created}`,
        order_id: orderId, order_number: String(order.number ?? ''), seller_id: part.seller_id, seller_name: seller?.name ?? null, seller_email: seller?.email ?? null,
        date_ordered: order.date_created ?? iso(now), pay_status: net === 0 ? 'none' : 'waiting', transferred: 0, owed: 0, needs_settle: act,
      };
      try {
        await swell.post(SELLER_ORDERS, record);
      } catch (err) {
        // written by a run that stopped before the order said so; the next event works it out from there
        if (!isDuplicate(err, 'key')) throw err;
      }
      if (act) settle.push(part.seller_id);
      continue;
    }

    const changes: Obj = Object.fromEntries(Object.entries(data).filter(([k, v]) => !same(v, was[k])));
    const set: Obj = {};
    if (!same(lines, was.lines)) set.lines = lines;
    if (!same(buyer, was.buyer)) set.buyer = buyer;
    // `waiting` on or after its day: functions/seller-order-due.ts had the order worked out again first
    const wasPayable = was.payable_at && Date.parse(String(was.payable_at)) <= now;
    const moneyMoved = toMinor(was.amounts?.net, currency) !== net || (was.order_hold ?? null) !== hold || (payableNow && (!wasPayable || (was.pay_status === 'waiting' && was.needs_settle !== true)));
    if (moneyMoved) {
      changes.needs_settle = true;
      changes.retry_at = null;
      changes.retries = 0;
      settle.push(part.seller_id);
    }
    if (Object.keys(changes).length || Object.keys(set).length) {
      await swell.put(`${SELLER_ORDERS}/${was.id}`, { ...changes, ...(Object.keys(set).length ? { $set: set } : {}) });
    }
  }

  await placeRefund(swell, order, decisions, split, currency);
  // What a return, a cancellation or a voided refund has explained doesn't count for the next refund
  if (split.to_refund === 0) await writeDown(swell, answered, split.placed, currency);

  await noteAll({
    split: true, sellers: split.sellers.length, store_items: storeItems, rules, attention: split.to_place > 0, to_refund: fromMinor(split.to_refund, currency),
    ...known(split), ...marked,
  });
  const queue = [...new Set(settle)];
  // After the parts are written, so the seller's run finds them, and a little later than this run ends: Swell drops a run
  // that's due at once when a dozen orders of one seller change together
  for (const id of queue) await swell.put(`${SELLERS}/${id}`, { settle_at: iso(now + Date.now() - started + 5000) });
  return { sellers: split.sellers.length, settle: queue, state: 'divided' };
}

// The refunds that failed after it was known who gives them back, for each of the store's answers, and under '' for the
// shares nobody was asked about. An answer is for the refunds made since the one before it.
async function voidedOf(swell: StoreApi, order: Obj, answered: readonly Obj[], unasked: unknown, currency: string): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const dates = Object.values(isObj(unasked) ? unasked : {}).filter(isObj).map((x) => Date.parse(String(x.date)));
  const answers = [...answered.map((d) => ({ id: String(d.id), at: Date.parse(String(d.date_placed)) })), ...(dates.length ? [{ id: '', at: Math.max(...dates) }] : [])].sort((a, b) => a.at - b.at);
  if (!answers.length) return out;
  for (const r of resultsOf(await swell.get('/payments:refunds', { where: { order_id: order.id, void: true }, limit: 100, fields: 'amount,date_created' }))) {
    const answer = answers.find((d) => d.at >= Date.parse(String(r.date_created)));
    if (answer) out.set(answer.id, (out.get(answer.id) ?? 0) + toMinor(r.amount, currency));
  }
  return out;
}

// One open question per order: who gives back this much
async function placeRefund(swell: StoreApi, order: Obj, decisions: readonly Obj[], split: Pick<OrderSplit, 'to_place' | 'gone'>, currency: string) {
  const open = decisions.find((d) => d.status === 'open');
  if (split.to_place <= 0) {
    if (open) await swell.put(`${REFUND_DECISIONS}/${open.id}`, { status: 'dropped' });
    return;
  }
  const amount = fromMinor(split.to_place, currency);
  const gone = Object.fromEntries([...split.gone].map(([k, v]) => [k ?? 'store', fromMinor(v, currency)]));
  if (open) {
    if (toMinor(open.amount, currency) !== split.to_place || !same(gone, open.gone ?? {})) await swell.put(`${REFUND_DECISIONS}/${open.id}`, { amount, gone });
    return;
  }
  try {
    await swell.post(REFUND_DECISIONS, { key: `${order.id}:${decisions.length + 1}`, order_id: order.id, order_number: String(order.number ?? ''), amount, currency, gone, status: 'open' });
  } catch (err) {
    if (!isDuplicate(err, 'key')) throw err;
  }
}

// Lowers the shares of the store's answers to what still counts. The answer itself stays in `shares_placed`.
async function writeDown(swell: StoreApi, answered: readonly Obj[], left: readonly Placed[], currency: string) {
  for (const d of answered) {
    const counts = left.filter((x) => x.of === String(d.id));
    const shares = (d.shares as Obj[]).map((s, i) => ({ ...s, amount: fromMinor(counts[i]!.amount, currency), ...(counts[i]!.dropped ? { dropped: fromMinor(counts[i]!.dropped!, currency) } : {}) }));
    if (!same(shares, d.shares)) await swell.put(`${REFUND_DECISIONS}/${d.id}`, { $set: { shares, ...(Array.isArray(d.shares_placed) ? {} : { shares_placed: d.shares }) } });
  }
}

// An order deleted from the store: parts nobody was paid for end; the rest wait for the store to look
async function orderDeleted(deps: OrderSyncDeps, orderId: string): Promise<SyncResult> {
  const { swell } = deps;
  for (const p of resultsOf(await swell.get(SELLER_ORDERS, { where: { order_id: orderId }, limit: 1000 }))) {
    if (num(p.transferred) !== 0) await swell.put(`${SELLER_ORDERS}/${p.id}`, { attention: true, settle_error: 'The order was deleted after this seller was paid.' });
    else if (p.status !== 'canceled') await swell.put(`${SELLER_ORDERS}/${p.id}`, { status: 'canceled', pay_status: 'none', payable_at: null, needs_settle: false, amounts: major(NOTHING, String(p.currency)) });
  }
  return { sellers: 0, settle: [], state: 'skipped' };
}
