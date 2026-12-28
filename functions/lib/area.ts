// What the seller area shows and does with orders and payments. Everything is asked for with the signed-in seller's id,
// so nobody sees another seller's order, or more of the shopper's than shipping needs.
import { fromMinor, toMinor } from './money';
import { LISTING_TABS } from './listings';
import { Busy, withLock } from './lock';
import { LATE_GRACE_MS } from './orders';
import type { AppSettings } from './settings';
import { FORM, type Answer } from './sellers';
import { isPosted } from './split';
import type { StoreApi } from './store-api';
import { APP_ID, countOf, DAY_MS, isObj, isRecordId, noTags, num, oneLine, resultsOf, SELLER_ORDERS, TRANSFERS, type Obj } from './util';

export const PAGE = 25;
const iso = (ms: number) => new Date(ms).toISOString();
const escapeRegex = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---- orders ----

// When a payment is for later: what it is and why it waits, in one place for every screen
export function moneyOf(so: Obj): Obj {
  const c = String(so.currency);
  const net = toMinor(so.amounts?.net, c);
  const sent = toMinor(so.transferred, c);
  const state = net <= 0 && sent === net ? 'none' // nothing due, or a kept commission that has been collected
     : num(so.owed) > 0 ? 'owes' : sent >= net && net > 0 ? 'paid' : so.order_hold || so.pay_status === 'held' ? 'held' : so.payable_at ? 'scheduled' : 'after_shipping';
  return { state, reason: so.order_hold ?? (so.pay_status === 'held' ? so.hold_reason : null), due: fromMinor(net, c), sent: fromMinor(sent, c), owed: num(so.owed), date: state === 'scheduled' ? so.payable_at : state === 'paid' ? so.date_paid ?? null : null };
}

export const isLate = (so: Obj, now: number): boolean => ['to_ship', 'part_shipped'].includes(so.status) && Boolean(so.ship_by) && Date.parse(so.ship_by) + LATE_GRACE_MS < now;

export const orderRow = (so: Obj, now: number): Obj => ({
  id: String(so.id), number: so.number, date: so.date_ordered, buyer: so.buyer?.name || '', status: so.status, late: isLate(so, now),
  ship_by: so.ship_by ?? null, date_shipped: so.date_shipped ?? null, currency: so.currency, total: num(so.amounts?.customer_total), money: moneyOf(so),
  items: (Array.isArray(so.lines) ? so.lines : []).map((l: Obj) => ({ name: l.name, variant: l.variant ?? null, image: l.image ?? null, quantity: Math.max(0, num(l.quantity) - num(l.canceled)) })),
});

const TABS: Record<string, Obj> = {
  to_ship: { status: { $in: ['to_ship', 'part_shipped'] } },
  shipped: { status: 'shipped' },
  canceled: { status: 'canceled' },
  all: {},
};

export async function listOrders(swell: StoreApi, seller: Obj, q: { tab?: string | null; search?: string | null; page?: number }, now: number): Promise<Obj> {
  const tab = q.tab && q.tab in TABS ? q.tab : 'to_ship';
  const where: Obj = { seller_id: seller.id, ...TABS[tab] };
  const search = oneLine(q.search, 80).replace(/^#/, '');
  if (search) {
    const re = { $regex: escapeRegex(search), $options: 'i' };
    where.$or = [{ number: re }, { 'buyer.name': re }, { 'lines.name': re }, { 'lines.sku': re }];
  }
  const page = Math.max(1, Math.floor(q.page ?? 1) || 1);
  const [list, waiting] = await Promise.all([
    // what must go out first comes first
    swell.get(SELLER_ORDERS, { where, sort: tab === 'to_ship' ? 'ship_by asc' : 'date_ordered desc', limit: PAGE, page }),
    swell.get(SELLER_ORDERS, { where: { seller_id: seller.id, ...TABS.to_ship }, limit: 1, fields: 'id' }),
  ]);
  return { tab, results: resultsOf(list).map((o) => orderRow(o, now)), count: countOf(list), page, pages: Math.max(1, Math.ceil(countOf(list) / PAGE)), to_ship: countOf(waiting) };
}

export async function readSellerOrder(swell: StoreApi, seller: Obj, id: unknown): Promise<Obj | null> {
  if (!isRecordId(id)) return null;
  const so = await swell.get(`${SELLER_ORDERS}/${id}`);
  return isObj(so) && String(so.seller_id) === String(seller.id) ? so : null;
}

const own = (so: Obj) => new Set((Array.isArray(so.lines) ? so.lines : []).map((l: Obj) => String(l.item_id)));

async function shipmentsOf(swell: StoreApi, so: Obj): Promise<Obj[]> {
  const mine = own(so);
  const lines = new Map((so.lines as Obj[]).map((l) => [String(l.item_id), l]));
  return resultsOf(await swell.get('/shipments', { where: { order_id: so.order_id, canceled: { $ne: true }, draft: { $ne: true } }, sort: 'date_created asc', limit: 100 }))
    .map((s) => ({
      id: String(s.id), date: s.date_created, carrier: s.carrier_name ?? s.carrier ?? null, tracking_code: s.tracking_code ?? null, tracking_url: /^https?:\/\//.test(String(s.tracking_url)) ? s.tracking_url : null,
      // a bundle's row counts the things in it, so it's shown once and without a number
      items: (Array.isArray(s.items) ? s.items : []).filter((i: Obj, n: number, all: Obj[]) => mine.has(String(i?.order_item_id)) && (!i.bundle_item_id || all.findIndex((x) => x?.order_item_id === i.order_item_id) === n))
        .map((i: Obj) => ({ item_id: String(i.order_item_id), name: lines.get(String(i.order_item_id))?.name, variant: lines.get(String(i.order_item_id))?.variant ?? null, quantity: i.bundle_item_id ? null : num(i.quantity) })),
    })).filter((s) => s.items.length);
}

export async function orderDetail(swell: StoreApi, seller: Obj, id: unknown, now: number): Promise<Obj | null> {
  const so = await readSellerOrder(swell, seller, id);
  if (!so) return null;
  const [shipments, moves] = await Promise.all([
    shipmentsOf(swell, so),
    swell.get(TRANSFERS, { where: { seller_order_id: so.id, status: 'done' }, sort: 'date_created asc', limit: 100 }).then(resultsOf),
  ]);
  return {
    ...orderRow(so, now),
    lines: (so.lines as Obj[]).map((l) => ({ ...l, left: l.ships === true && ['to_ship', 'part_shipped'].includes(so.status) ? Math.max(0, num(l.quantity) - num(l.canceled) - num(l.shipped)) : 0 })),
    buyer: so.buyer ?? {}, amounts: so.amounts, shipments,
    payments: moves.map((m) => ({ id: String(m.id), kind: m.kind, amount: num(m.amount), date: m.date_done ?? m.date_created })),
  };
}

const CARRIERS: Record<string, string> = { ups: 'UPS', usps: 'USPS', fedex: 'FedEx', dhl: 'DHL', canada_post: 'Canada Post', royal_mail: 'Royal Mail', australia_post: 'Australia Post', evri: 'Evri', dpd: 'DPD', gls: 'GLS' };
export const CARRIER_LIST = Object.entries(CARRIERS).map(([id, name]) => ({ id, name }));

interface Quantity { item_id: string; quantity: number }

// The quantities asked for, checked against the order as it is this moment
async function quantitiesOf(swell: StoreApi, so: Obj, input: unknown, left: (item: Obj) => number): Promise<{ order: Obj; items: (Quantity & { item: Obj })[] } | { error: string }> {
  const mine = own(so);
  const order = await swell.get(`/orders/${so.order_id}`);
  if (!isObj(order) || order.canceled === true) return { error: 'This order was canceled.' };
  const items: (Quantity & { item: Obj })[] = [];
  for (const raw of Array.isArray(input) ? input : []) {
    const quantity = Number(isObj(raw) ? raw.quantity : NaN);
    if (quantity === 0) continue;
    const item = (Array.isArray(order.items) ? order.items : []).find((i: Obj) => isObj(raw) && String(i?.id) === String(raw.item_id));
    if (!item || !mine.has(String(item.id)) || !Number.isInteger(quantity) || quantity < 0) return { error: 'Check the quantities.' };
    if (items.some((x) => x.item_id === String(item.id))) return { error: 'Check the quantities.' };
    if (quantity > left(item)) return { error: 'This order changed while you had it open. Reload it and check the quantities.' };
    items.push({ item_id: String(item.id), quantity, item });
  }
  return items.length ? { order, items } : { error: 'Choose at least one item.' };
}

// Shipped items show at once; order-sync works the rest out from the shipment itself a moment later
async function showCounts(swell: StoreApi, so: Obj, field: 'shipped' | 'canceled', items: readonly Quantity[]): Promise<void> {
  const lines = (so.lines as Obj[]).map((l) => ({ ...l, [field]: num(l[field]) + (items.find((i) => i.item_id === String(l.item_id))?.quantity ?? 0) }));
  const live = lines.filter((l) => num(l.quantity) > num(l.canceled));
  const posted = live.filter((l) => l.ships === true);
  const status = !live.length ? 'canceled' : posted.every((l) => num(l.shipped) >= num(l.quantity) - num(l.canceled)) ? 'shipped' : posted.some((l) => num(l.shipped) > 0) ? 'part_shipped' : 'to_ship';
  await swell.put(`${SELLER_ORDERS}/${so.id}`, { status, ...(status === 'canceled' ? { canceled_by: 'seller' } : {}), $set: { lines } });
}

// One change at a time per order: a double click, two tabs, or shipping what is being canceled. The order is read again
// once it's this change's turn.
async function changing(swell: StoreApi, seller: Obj, id: unknown, change: (so: Obj) => Promise<Answer<{ ok: true }>>): Promise<Answer<{ ok: true }>> {
  const notYours: Answer<{ ok: true }> = { errors: { [FORM]: 'This order isn’t yours, or no longer exists.' } };
  if (!isRecordId(id)) return notYours;
  try {
    return await withLock(swell, `order:${id}`, async () => {
      const so = await readSellerOrder(swell, seller, id);
      return so ? change(so) : notYours;
    });
  } catch (err) {
    if (err instanceof Busy) return { errors: { [FORM]: 'Another change to this order is being saved. Try again in a moment.' } };
    throw err;
  }
}

// Swell's own emails print these as they are, inside the page
const trackingUrl = (v: string): string | null => {
  if (!v) return '';
  try {
    const u = new URL(v);
    return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u.href : null;
  } catch {
    return null;
  }
};

export const shipOrder = (swell: StoreApi, seller: Obj, id: unknown, body: Obj) => changing(swell, seller, id, (so) => ship(swell, seller, so, body));

async function ship(swell: StoreApi, seller: Obj, so: Obj, body: Obj): Promise<Answer<{ ok: true }>> {
  const key = /^[A-Za-z0-9-]{8,60}$/.test(String(body.key)) ? `${so.id}:${body.key}` : null;
  if (!key) return { errors: { [FORM]: 'Reload the page and try again.' } };
  if (so.status === 'canceled') return { errors: { [FORM]: 'This order was canceled or refunded. Don’t ship it.' } };
  const code = noTags(oneLine(body.tracking_code, 100));
  const carrier = oneLine(body.carrier, 40).toLowerCase();
  const name = CARRIERS[carrier] ?? noTags(oneLine(body.carrier_name, 60));
  const url = trackingUrl(oneLine(body.tracking_url, 500));
  if (url === null) return { errors: { tracking_url: 'Enter a full web address, starting with https://.' } };
  // without a link of the seller's own, Swell makes the carrier's
  const tracking: Obj = { carrier: CARRIERS[carrier] ? carrier : null, carrier_name: name || null, tracking_code: code || null, ...(url ? { tracking_url: url } : {}) };
  // the same form sent twice: the first one shipped it, and the second may correct its tracking number
  const [sent] = resultsOf(await swell.get('/shipments', { where: { order_id: so.order_id, [`$app.${APP_ID}.key`]: key }, limit: 1, fields: `id,${Object.keys(tracking)}` }));
  if (sent) {
    if (Object.keys(tracking).some((k) => (sent[k] ?? null) !== tracking[k])) await swell.put(`/shipments/${sent.id}`, tracking);
    return { ok: true };
  }
  // everything went out, or what was left of it has been refunded
  if (so.status === 'shipped') return { errors: { [FORM]: 'There’s nothing left to ship in this order.' } };
  const got = await quantitiesOf(swell, so, body.items, (i) => (isPosted(i) ? num(i.quantity) - num(i.quantity_canceled) - num(i.quantity_delivered) : 0));
  if ('error' in got) return { errors: { items: got.error } };
  await swell.post('/shipments', {
    order_id: so.order_id,
    // Swell counts a bundle as sent once each thing in it is
    items: got.items.flatMap((i) => {
      const one = (x: Obj, quantity: number) => ({ order_item_id: i.item_id, product_id: x.product_id, ...(x.variant_id ? { variant_id: x.variant_id } : {}), quantity });
      const inside: Obj[] = Array.isArray(i.item.bundle_items) ? i.item.bundle_items : [];
      return inside.length ? inside.filter((b) => b.delivery === 'shipment').map((b) => ({ ...one(b, i.quantity * (num(b.quantity) || 1)), bundle_item_id: b.id })) : [one(i.item, i.quantity)];
    }),
    ...Object.fromEntries(Object.entries(tracking).filter(([, v]) => v !== null)),
    $app: { [APP_ID]: { seller_id: seller.id, key } },
  });
  await showCounts(swell, so, 'shipped', got.items);
  return { ok: true };
}

// Items a seller can't send. The shopper's money is the store's to give back: the order shows it until it's refunded.
export const cancelItems = (swell: StoreApi, seller: Obj, id: unknown, body: Obj) => changing(swell, seller, id, (so) => cancel(swell, seller, so, body));

async function cancel(swell: StoreApi, seller: Obj, so: Obj, body: Obj): Promise<Answer<{ ok: true }>> {
  const reason = oneLine(body.reason, 300);
  if (!reason) return { errors: { reason: 'Say why, so the store can tell the shopper.' } };
  const got = await quantitiesOf(swell, so, body.items, (i) => num(i.quantity) - num(i.quantity_canceled) - num(i.quantity_delivered));
  if ('error' in got) return { errors: { items: got.error } };
  // sent twice, or from an old screen: what was canceled then isn't canceled again
  const seen = new Map((body.items as Obj[]).map((i) => [String(i.item_id), i.was]));
  if (got.items.some((i) => seen.get(i.item_id) !== undefined && num(seen.get(i.item_id)) !== num(i.item.quantity_canceled))) return { errors: { items: 'This order changed while you had it open. Reload it and check the quantities.' } };
  await swell.put(`/orders/${so.order_id}`, {
    $restock: false, // what can't be sent isn't there to sell again
    items: got.items.map((i) => ({ id: i.item_id, quantity_canceled: num(i.item.quantity_canceled) + i.quantity })),
    $app: { [APP_ID]: { cancel_note: `${seller.name}: ${got.items.map((i) => `${i.quantity} × ${oneLine(i.item.product_name, 120)}`).join(', ')}. ${reason}` } },
  });
  await showCounts(swell, so, 'canceled', got.items);
  return { ok: true };
}

// ---- money ----

export interface Totals { currency: string; upcoming: number; held: number; owed: number; next: { date: string; amount: number } | null }

// What a seller is waiting for, by currency. Added up by the store: a busy seller has thousands of orders on the way.
export async function totalsOf(swell: StoreApi, sellerId: string): Promise<Totals[]> {
  const sums = { net: { $sum: 'amounts.net' }, sent: { $sum: 'transferred' } };
  const [waiting, owed, days] = await Promise.all([
    swell.get(SELLER_ORDERS, { where: { seller_id: sellerId, pay_status: { $in: ['waiting', 'held'] } }, group: { currency: true, pay_status: true, order_hold: true, ...sums } }).then(resultsOf),
    swell.get(SELLER_ORDERS, { where: { seller_id: sellerId, owed: { $gt: 0 } }, group: { currency: true, owed: { $sum: 'owed' } } }).then(resultsOf),
    swell.get(SELLER_ORDERS, {
      where: { seller_id: sellerId, pay_status: 'waiting', order_hold: null, payable_at: { $ne: null } },
      group: { currency: true, year: { $year: 'payable_at' }, day: { $dayOfYear: 'payable_at' }, date: { $min: 'payable_at' }, ...sums },
    }).then(resultsOf),
  ]);
  const by = new Map<string, Totals>();
  const of = (r: Obj): Totals => {
    const c = String(r.currency);
    if (!by.has(c)) by.set(c, { currency: c, upcoming: 0, held: 0, owed: 0, next: null });
    return by.get(c)!;
  };
  const left = (r: Obj) => Math.max(0, toMinor(r.net, String(r.currency)) - toMinor(r.sent, String(r.currency)));
  for (const r of waiting) of(r)[r.order_hold || r.pay_status === 'held' ? 'held' : 'upcoming'] += left(r);
  for (const r of owed) of(r).owed += toMinor(r.owed, String(r.currency));
  for (const r of [...days].sort((x, y) => String(x.date).localeCompare(String(y.date)))) if (left(r) > 0) of(r).next ??= { date: r.date, amount: left(r) };
  return [...by.values()].map((t) => ({ ...t, upcoming: fromMinor(t.upcoming, t.currency), held: fromMinor(t.held, t.currency), owed: fromMinor(t.owed, t.currency), next: t.next && { ...t.next, amount: fromMinor(t.next.amount, t.currency) } }));
}

export async function paymentsView(swell: StoreApi, seller: Obj, q: { tab?: string | null; page?: number }, now: number): Promise<Obj> {
  const tab = q.tab === 'paid' ? 'paid' : 'upcoming';
  const page = Math.max(1, Math.floor(q.page ?? 1) || 1);
  const [totals, list] = await Promise.all([
    totalsOf(swell, String(seller.id)),
    tab === 'paid'
      ? swell.get(TRANSFERS, { where: { seller_id: seller.id, status: 'done' }, sort: 'date_created desc', limit: PAGE, page })
      : swell.get(SELLER_ORDERS, { where: { seller_id: seller.id, $or: [{ pay_status: { $in: ['waiting', 'held'] } }, { owed: { $gt: 0 } }] }, sort: 'date_ordered asc', limit: PAGE, page }),
  ]);
  const ids = tab === 'paid' ? [...new Set(resultsOf(list).map((r) => String(r.seller_order_id)))] : [];
  const numbers = new Map(ids.length ? resultsOf(await swell.get(SELLER_ORDERS, { where: { id: { $in: ids } }, limit: ids.length, fields: 'number' })).map((o) => [String(o.id), o.number]) : []);
  return {
    tab, totals, count: countOf(list), page, pages: Math.max(1, Math.ceil(countOf(list) / PAGE)),
    results: resultsOf(list).map((r) => (tab === 'paid'
      ? { id: String(r.id), kind: r.kind, order_id: String(r.seller_order_id), number: numbers.get(String(r.seller_order_id)) ?? r.order_number, amount: num(r.amount), currency: r.currency, date: r.date_done ?? r.date_created }
      : { ...orderRow(r, now), amounts: r.amounts })),
  };
}

const cell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // a spreadsheet runs a cell that starts with one of these as a formula
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
export const csv = (rows: readonly unknown[][]) => `\ufeff${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;

const STATEMENT_MAX = 10_000;

// A seller's own books: every order of the period, or null when it's more than one file can hold
export async function paymentsCsv(swell: StoreApi, seller: Obj, from: number, to: number): Promise<string | null> {
  const where = { seller_id: seller.id, date_ordered: { $gte: iso(from), $lt: iso(to) } };
  const rows: Obj[] = [];
  for (let last: string | null = null; ;) {
    const list = await swell.get(SELLER_ORDERS, { where: { ...where, ...(last ? { id: { $gt: last } } : {}) }, sort: 'id asc', limit: 1000, fields: 'number,date_ordered,status,currency,amounts,transferred,owed,date_paid' });
    if (rows.length + countOf(list) > STATEMENT_MAX) return null;
    const got = resultsOf(list);
    rows.push(...got);
    if (got.length < 1000) break;
    last = String(got[got.length - 1]!.id);
  }
  rows.sort((a, b) => String(a.date_ordered).localeCompare(String(b.date_ordered)));
  return csv([
    ['Order', 'Date', 'Status', 'Currency', 'Items', 'Discounts', 'Shipping', 'Tax', 'Commission', 'Fee', 'Refunds', 'Due to you', 'Paid', 'You owe', 'Date paid'],
    ...rows.map((r) => [r.number, String(r.date_ordered ?? '').slice(0, 10), r.status, r.currency, num(r.amounts?.items), -num(r.amounts?.discounts), num(r.amounts?.shipping), num(r.amounts?.tax), -num(r.amounts?.commission), -num(r.amounts?.fee), -num(r.amounts?.refunds), num(r.amounts?.net), num(r.transferred), num(r.owed), String(r.date_paid ?? '').slice(0, 10)]),
  ]);
}

// ---- home ----

export async function homeView(swell: StoreApi, settings: AppSettings, seller: Obj, now: number): Promise<Obj> {
  const at = `$app.${APP_ID}`;
  const since = now - 30 * DAY_MS;
  const listings = (where: Obj) => swell.get('/products', { where: { [`${at}.seller_id`]: seller.id, archived: { $ne: true }, ...where }, limit: 1, fields: 'id' }).then(countOf);
  const orders = (where: Obj) => swell.get(SELLER_ORDERS, { where: { seller_id: seller.id, ...where }, limit: 1, fields: 'id' }).then(countOf);
  const sold = { seller_id: seller.id, status: { $ne: 'canceled' } };
  const [first, late, toShip, changes, review, live, drafts, low, totals, byDay, before, recent] = await Promise.all([
    swell.get(SELLER_ORDERS, { where: { seller_id: seller.id, ...TABS.to_ship }, sort: 'ship_by asc', limit: 5 }).then(resultsOf),
    orders({ ...TABS.to_ship, ship_by: { $lt: iso(now - LATE_GRACE_MS) } }),
    orders(TABS.to_ship!),
    listings(LISTING_TABS.attention!), listings(LISTING_TABS.review!), listings(LISTING_TABS.live!), listings(LISTING_TABS.draft!), listings(LISTING_TABS.sold_out!),
    totalsOf(swell, String(seller.id)),
    swell.get(SELLER_ORDERS, { where: { ...sold, date_ordered: { $gte: iso(since) } }, group: { currency: true, year: { $year: 'date_ordered' }, day: { $dayOfYear: 'date_ordered' }, items: { $sum: 'amounts.items' }, orders: { $sum: 1 } } }).then(resultsOf),
    swell.get(SELLER_ORDERS, { where: { ...sold, date_ordered: { $gte: iso(since - 30 * DAY_MS), $lt: iso(since) } }, group: { currency: true, items: { $sum: 'amounts.items' } } }).then(resultsOf),
    // what sells best, by the latest thousand orders
    swell.get(SELLER_ORDERS, { where: { ...sold, date_ordered: { $gte: iso(since) } }, sort: 'date_ordered desc', limit: 1000, fields: 'currency,lines' }).then(resultsOf),
  ]);
  // sales in the currency most of them are in: adding currencies together would be a made-up number
  const uses = new Map<string, number>();
  for (const r of byDay) uses.set(String(r.currency), (uses.get(String(r.currency)) ?? 0) + num(r.orders));
  const currency = [...uses].sort((a, b) => b[1] - a[1])[0]?.[0] ?? totals[0]?.currency ?? null;
  const mine = byDay.filter((r) => String(r.currency) === currency);
  const count = (rows: Obj[]) => rows.reduce((n, r) => n + num(r.orders), 0);
  const days = Array.from({ length: 30 }, (_, i) => iso(now - (29 - i) * DAY_MS).slice(0, 10));
  const by = new Map(days.map((d) => [d, 0]));
  for (const r of mine) {
    const d = iso(Date.UTC(num(r.year), 0, num(r.day))).slice(0, 10);
    if (by.has(d)) by.set(d, by.get(d)! + toMinor(r.items, currency!));
  }
  const sum = (rows: Obj[]) => (currency ? fromMinor(rows.reduce((n, r) => n + toMinor(r.items, currency), 0), currency) : 0);
  const top = new Map<string, { name: string; image: string | null; quantity: number }>();
  for (const r of recent) if (String(r.currency) === currency) for (const l of (r.lines ?? []) as Obj[]) {
    const t = top.get(String(l.product_id)) ?? { name: l.name, image: l.image ?? null, quantity: 0 };
    t.quantity += Math.max(0, num(l.quantity) - num(l.canceled) - num(l.returned));
    top.set(String(l.product_id), t);
  }
  return {
    to_ship: toShip, late, orders: first.map((o) => orderRow(o, now)),
    listings: { changes, review, live, drafts, sold_out: low },
    totals,
    sales: { currency, total: sum(mine), before: currency ? sum(before.filter((r) => String(r.currency) === currency)) : 0, orders: count(mine), other_currencies: count(byDay) - count(mine), days: days.map((d) => ({ date: d, amount: currency ? fromMinor(by.get(d)!, currency) : 0 })) },
    top: [...top.values()].filter((t) => t.quantity > 0).sort((a, b) => b.quantity - a.quantity).slice(0, 5),
    setup: { profile: Boolean(seller.about && seller.ships_from), payments: seller.stripe?.ready === true, payments_started: Boolean(seller.stripe?.account_id), payments_required: settings.stripe.require_ready, listing: live + drafts + review + changes > 0 },
  };
}
