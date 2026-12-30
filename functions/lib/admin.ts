// What the store sees and decides in the dashboard: applications, sellers, listings to review, orders, payments, refunds
// to divide and disputes. Only signed-in store users get this far (frontend/lib/admin.ts).
import { CARRIER_LIST, moneyOf, orderRow, totalsOf } from './area';
import { refreshAccount, stripeProblem } from './connect';
import { fileOf } from './files';
import { combinations, listingDetail, listingRow, LISTING_TABS, readOwn, reviewListing } from './listings';
import { Busy, withLock } from './lock';
import { onTimeOf } from './market';
import { fromMinor, toMinor } from './money';
import { LATE_GRACE_MS, notesOf } from './orders';
import { canSell, FORM, isEmail, profileOf, type Answer } from './sellers';
import { keyProblem, type AppSettings } from './settings';
import type { StoreApi } from './store-api';
import type { Stripe } from './stripe';
import {
  APP_ID, appOf, APPLICATIONS, countOf, DAY_MS, DISPUTES, isDuplicate, isObj, isRecordId, LISTING_REVIEWS, mapLimit, multiLine, num, oneLine, REFUND_DECISIONS, resultsOf, SELLER_ORDERS, SELLERS, TRANSFERS, type Obj,
} from './util';

export const PAGE = 25;
const at = `$app.${APP_ID}`;
const iso = (ms: number) => new Date(ms).toISOString();
const like = (text: string) => ({ $regex: text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' });
const url = (f: unknown) => (isObj(f) && typeof f.url === 'string' ? f.url : null);
const wrong = (message: string, field = FORM): { errors: Record<string, string> } => ({ errors: { [field]: message } });

export interface Query { tab?: string | null; search?: string | null; seller?: string | null; page?: number }
const pageOf = (q: Query) => Math.max(1, Math.floor(Number(q.page)) || 1);
const paged = (list: unknown, page: number) => ({ count: countOf(list), page, pages: Math.max(1, Math.ceil(countOf(list) / PAGE)) });
const tabOf = <T extends string>(q: Query, tabs: Record<T, unknown>, first: NoInfer<T>): T => (q.tab && Object.prototype.hasOwnProperty.call(tabs, q.tab) ? (q.tab as T) : first);
const countWhere = (swell: StoreApi, path: string, where: Obj): Promise<number> => swell.get(path, { where, limit: 1, fields: 'id' }).then(countOf);
const countTabs = async <T extends string>(swell: StoreApi, path: string, tabs: Record<T, Obj>, which: readonly T[], extra: Obj = {}): Promise<Record<string, number>> =>
  Object.fromEntries(await Promise.all(which.map(async (t) => [t, await countWhere(swell, path, { ...extra, ...tabs[t] })])));

const SELLER_FIELDS = 'id,name,status,logo,email';
async function sellersBy(swell: StoreApi, ids: readonly unknown[], fields = SELLER_FIELDS): Promise<Map<string, Obj>> {
  const wanted = [...new Set(ids.map(String).filter(isRecordId))];
  if (!wanted.length) return new Map();
  return new Map(resultsOf(await swell.get(SELLERS, { where: { id: { $in: wanted } }, limit: 1000, fields })).map((s) => [String(s.id), s]));
}
const sellerRef = (s: Obj | undefined, id: unknown, name?: unknown) => ({ id: String(id ?? ''), name: String(s?.name ?? name ?? 'Deleted seller'), logo: url(s?.logo) });

// ---- what waits for the store ----

const OPEN_LINES = { $in: ['to_ship', 'part_shipped'] };
// Payments that won't go out without the store: refused by Stripe, short of balance, or given up on after a day
const STUCK: Obj = { $or: [{ attention: true }, { pay_status: 'held', hold_reason: { $in: ['balance_low', 'stripe_error'] } }] };
// Sellers Stripe could pay once and can't any more
const BLOCKED: Obj = { 'stripe.date_ready': { $ne: null }, 'stripe.ready': { $ne: true }, status: { $nin: ['closed'] } };
const lateWhere = (now: number): Obj => ({ status: OPEN_LINES, ship_by: { $lt: iso(now - LATE_GRACE_MS) } }); // as isLate()
const TO_REFUND: Obj = { [`${at}.to_refund`]: { $gt: 0 } };
const NOT_DELETED: Obj = { archived: { $ne: true }, [`${at}.seller_id`]: { $ne: null } };

export interface Counts { applications: number; listings: number; refunds: number; to_refund: number; payments: number; disputes: number; blocked: number; late: number }

export async function countsOf(swell: StoreApi, now: number): Promise<Counts> {
  const [applications, listings, refunds, to_refund, payments, disputes, blocked, late] = await Promise.all([
    countWhere(swell, APPLICATIONS, { status: 'new' }),
    countWhere(swell, '/products', { ...NOT_DELETED, ...LISTING_TABS.review }),
    countWhere(swell, REFUND_DECISIONS, { status: 'open' }),
    countWhere(swell, '/orders', TO_REFUND),
    countWhere(swell, SELLER_ORDERS, STUCK),
    countWhere(swell, DISPUTES, { status: 'open' }),
    countWhere(swell, SELLERS, BLOCKED),
    countWhere(swell, SELLER_ORDERS, lateWhere(now)),
  ]);
  return { applications, listings, refunds, to_refund, payments, disputes, blocked, late };
}

// ---- overview ----

export interface Sales { currency: string; sales: number; before: number; orders: number; commission: number; commission_before: number; days: { date: string; amount: number }[] }

// What the store keeps of its commission and fee, after what went back with refunds
const keptOf = (a: Obj | undefined, c: string): number => toMinor(a?.commission, c) + toMinor(a?.fee, c) - toMinor(a?.commission_back, c);

// Thirty days of sales and what the store kept, against the thirty before, a currency at a time
export function salesOf(rows: readonly Obj[], now: number): Sales[] {
  const days = Array.from({ length: 30 }, (_, i) => iso(now - (29 - i) * DAY_MS).slice(0, 10));
  const by = new Map<string, Obj>();
  for (const r of rows) {
    const c = String(r.currency);
    const s = by.get(c) ?? { sales: 0, before: 0, orders: 0, commission: 0, commission_before: 0, days: new Map(days.map((d) => [d, 0])) };
    by.set(c, s);
    const day = iso(Date.UTC(num(r.year), 0, num(r.day))).slice(0, 10);
    const items = toMinor(r.items, c);
    const kept = keptOf(r, c);
    if (s.days.has(day)) {
      s.sales += items;
      s.commission += kept;
      s.orders += num(r.orders);
      s.days.set(day, s.days.get(day) + items);
    } else {
      s.before += items;
      s.commission_before += kept;
    }
  }
  return [...by].map(([c, s]) => ({
    currency: c, sales: fromMinor(s.sales, c), before: fromMinor(s.before, c), orders: s.orders, commission: fromMinor(s.commission, c), commission_before: fromMinor(s.commission_before, c),
    days: days.map((d) => ({ date: d, amount: fromMinor(s.days.get(d), c) })),
  })).sort((a, b) => b.orders - a.orders || b.before - a.before);
}

export interface Due { currency: string; due: number; held: number; owed: number; orders: number }

// What sellers are still due, what of it is held up, and what they owe the store back
export async function dueOf(swell: StoreApi, where: Obj = {}): Promise<Due[]> {
  const group = { currency: true, pay_status: true, order_hold: true, net: { $sum: 'amounts.net' }, sent: { $sum: 'transferred' }, owed: { $sum: 'owed' }, orders: { $sum: 1 } };
  const [waiting, owing] = await Promise.all([
    swell.get(SELLER_ORDERS, { where: { ...where, pay_status: { $in: ['waiting', 'held'] } }, group }).then(resultsOf),
    swell.get(SELLER_ORDERS, { where: { ...where, owed: { $gt: 0 } }, group: { currency: true, owed: { $sum: 'owed' } } }).then(resultsOf),
  ]);
  const by = new Map<string, Due>();
  const of = (c: string) => by.get(c) ?? (by.set(c, { currency: c, due: 0, held: 0, owed: 0, orders: 0 }), by.get(c)!);
  for (const r of waiting) {
    const c = String(r.currency);
    const left = Math.max(0, toMinor(r.net, c) - toMinor(r.sent, c));
    const d = of(c);
    d.due += left;
    d.orders += num(r.orders);
    if (r.pay_status === 'held' || r.order_hold) d.held += left;
  }
  for (const r of owing) of(String(r.currency)).owed += toMinor(r.owed, String(r.currency));
  return [...by.values()].map((d) => ({ ...d, due: fromMinor(d.due, d.currency), held: fromMinor(d.held, d.currency), owed: fromMinor(d.owed, d.currency) })).sort((a, b) => b.orders - a.orders);
}

const amountsOf = (rows: readonly Obj[]) => rows.map((r) => ({ currency: String(r.currency), amount: fromMinor(toMinor(r.amount, String(r.currency)), String(r.currency)) })).filter((r) => r.amount > 0);

export async function overview(swell: StoreApi, settings: AppSettings, environment: string | null | undefined, now: number): Promise<Obj> {
  const since = now - 30 * DAY_MS;
  // whole days, so the chart's first day isn't cut in half
  const from = `${iso(now - 59 * DAY_MS).slice(0, 10)}T00:00:00.000Z`;
  const [application, listing, dispute, blocked, late, refunds, toRefund, stuck, byDay, due, top, statuses] = await Promise.all([
    swell.get(APPLICATIONS, { where: { status: 'new' }, sort: 'date_created asc', limit: 1, fields: 'shop_name,date_created' }).then(resultsOf),
    swell.get('/products', { where: { ...NOT_DELETED, ...LISTING_TABS.review }, sort: `${at}.date_submitted asc`, limit: 1, fields: 'name,$app' }).then(resultsOf),
    swell.get(DISPUTES, { where: { status: 'open' }, sort: 'date_evidence_due asc', limit: 1, fields: 'date_evidence_due' }).then(resultsOf),
    swell.get(SELLERS, { where: BLOCKED, limit: 3, fields: 'id,name' }).then(resultsOf),
    swell.get(SELLER_ORDERS, { where: lateWhere(now), sort: 'ship_by asc', limit: 1, fields: 'ship_by,seller_name' }).then(resultsOf),
    swell.get(REFUND_DECISIONS, { where: { status: 'open' }, group: { currency: true, amount: { $sum: 'amount' } } }).then(resultsOf),
    swell.get('/orders', { where: TO_REFUND, group: { currency: true, amount: { $sum: `${at}.to_refund` } } }).then(resultsOf),
    swell.get(SELLER_ORDERS, { where: STUCK, group: { hold_reason: true, orders: { $sum: 1 } } }).then(resultsOf),
    swell.get(SELLER_ORDERS, {
      where: { status: { $ne: 'canceled' }, date_ordered: { $gte: from } },
      group: { currency: true, year: { $year: 'date_ordered' }, day: { $dayOfYear: 'date_ordered' }, items: { $sum: 'amounts.items' }, commission: { $sum: 'amounts.commission' }, fee: { $sum: 'amounts.fee' }, commission_back: { $sum: 'amounts.commission_back' }, orders: { $sum: 1 } },
    }).then(resultsOf),
    dueOf(swell),
    swell.get(SELLER_ORDERS, { where: { status: { $ne: 'canceled' }, date_ordered: { $gte: iso(since) } }, group: { seller_id: true, currency: true, items: { $sum: 'amounts.items' }, orders: { $sum: 1 } } }).then(resultsOf),
    swell.get(SELLERS, { group: { status: true, sellers: { $sum: 1 } } }).then(resultsOf),
  ]);
  const sales = salesOf(byDay, now);
  // the best sellers in the currency most orders are in: amounts in two currencies don't compare
  const best = top.filter((t) => t.currency === sales[0]?.currency).sort((a, b) => num(b.items) - num(a.items)).slice(0, 5);
  const names = await sellersBy(swell, best.map((t) => t.seller_id));
  const sellers = Object.fromEntries(statuses.map((s) => [String(s.status), num(s.sellers)]));
  return {
    details: {
      application: application[0] ? { name: application[0].shop_name, date: application[0].date_created } : null,
      listing: listing[0] ? { name: appOf(listing[0]).pending_changes?.name ?? listing[0].name, date: appOf(listing[0]).date_submitted ?? null } : null,
      dispute: dispute[0] ? { due: dispute[0].date_evidence_due ?? null } : null,
      blocked: blocked.map((s) => s.name),
      late: late[0] ? { seller: late[0].seller_name, ship_by: late[0].ship_by } : null,
      refunds: amountsOf(refunds), to_refund: amountsOf(toRefund),
      payments: stuck.map((s) => ({ reason: s.hold_reason ?? null, orders: num(s.orders) })),
    },
    sales, due, sellers,
    top: best.map((t) => ({ ...sellerRef(names.get(String(t.seller_id)), t.seller_id), amount: fromMinor(toMinor(t.items, String(t.currency)), String(t.currency)), currency: t.currency, orders: num(t.orders) })),
    setup: setupOf(settings, environment, Object.values(sellers).reduce((a, b) => a + b, 0)),
  };
}

// Where setting up stands. It's done once Stripe can be reached and someone sells.
export function setupOf(settings: AppSettings, environment: string | null | undefined, sellers: number): Obj {
  const problem = keyProblem(settings.stripe.key, environment);
  return {
    done: !problem && sellers > 0,
    stripe: { ok: !problem, started: Boolean(settings.stripe.key), problem },
    commission: { rate: settings.default_rate, fixed_fee: settings.rules.fixed_fee, pay_when: settings.stripe.pay_when, hold_days: settings.stripe.hold_days },
    applications: { open: settings.sellers.applications, auto: settings.sellers.auto_approve, terms: Boolean(settings.sellers.terms_url), review: settings.sellers.listing_review },
    sellers,
  };
}

// ---- applications ----

const APPLICATION_TABS = { new: { status: 'new' }, approved: { status: 'approved' }, declined: { status: 'declined' }, all: {} };

export async function listApplications(swell: StoreApi, q: Query): Promise<Obj> {
  const text = oneLine(q.search, 80);
  const tab = tabOf(q, APPLICATION_TABS, text ? 'all' : 'new');
  const page = pageOf(q);
  const where: Obj = { ...APPLICATION_TABS[tab], ...(text ? { $or: ['shop_name', 'contact_name', 'email', 'sells'].map((f) => ({ [f]: like(text) })) } : {}) };
  const [list, counts] = await Promise.all([
    // who has waited longest comes first
    swell.get(APPLICATIONS, { where, sort: tab === 'new' ? 'date_created asc' : 'date_created desc', limit: PAGE, page }),
    countTabs(swell, APPLICATIONS, APPLICATION_TABS, ['new', 'approved', 'declined']),
  ]);
  return {
    tab, counts, ...paged(list, page),
    results: resultsOf(list).map((a) => ({
      id: String(a.id), shop_name: a.shop_name, contact_name: a.contact_name, email: a.email, phone: a.phone ?? null, website: a.website || null, country: a.country ?? null, ships_from: a.ships_from ?? null, sells: a.sells ?? '',
      status: a.status, decline_reason: a.decline_reason ?? null, seller_id: a.seller_id ?? null, account_id: a.account_id ?? null, date: a.date_created, date_reviewed: a.date_reviewed ?? null, automatic: a.reviewed_by === 'automatic', terms_accepted: a.terms_accepted ?? null,
    })),
  };
}

// What the store knows about an applicant besides what they wrote
export async function applicationContext(swell: StoreApi, id: unknown): Promise<Obj | null> {
  if (!isRecordId(id)) return null;
  const a = await swell.get(`${APPLICATIONS}/${id}`);
  if (!isObj(a) || !a.id) return null;
  const [account, namesake, earlier] = await Promise.all([
    isRecordId(a.account_id) ? swell.get(`/accounts/${a.account_id}`, { fields: 'id,name,email,date_created,order_count,order_value,currency' }) : null,
    swell.get(SELLERS, { where: { name: like(String(a.shop_name ?? '')) }, limit: 5, fields: 'id,name,application_id' }).then(resultsOf),
    swell.get(APPLICATIONS, { where: { account_id: a.account_id, id: { $ne: a.id } }, sort: 'date_created desc', limit: 5, fields: 'status,decline_reason,date_created,shop_name' }).then(resultsOf),
  ]);
  const same = namesake.find((s) => String(s.name).trim().toLowerCase() === String(a.shop_name).trim().toLowerCase() && String(s.application_id) !== String(a.id));
  return {
    id: String(a.id),
    account: isObj(account) && account.id ? { id: String(account.id), since: account.date_created ?? null, orders: num(account.order_count), spent: num(account.order_value), currency: account.currency ?? null } : null,
    same_name: same ? { id: String(same.id), name: same.name } : null,
    earlier: earlier.map((e) => ({ id: String(e.id), shop_name: e.shop_name, status: e.status, reason: e.decline_reason ?? null, date: e.date_created })),
  };
}

export async function decideApplication(swell: StoreApi, id: unknown, body: Obj, user: string, now: number): Promise<Answer<{ status: string }>> {
  if (body.decision !== 'approve' && body.decision !== 'decline') return wrong('Approve or decline.');
  const a = isRecordId(id) ? await swell.get(`${APPLICATIONS}/${id}`) : null;
  if (!isObj(a) || !a.id) return wrong('This application no longer exists.');
  const approve = body.decision === 'approve';
  // someone declined can still be approved; an approved one is a seller by now
  if (a.status !== 'new' && !(approve && a.status === 'declined')) return wrong('Someone has already decided this one.');
  const status = approve ? 'approved' : 'declined';
  // the change of status is the event that makes the seller and sends the email
  await swell.put(`${APPLICATIONS}/${id}`, { status, decline_reason: approve ? null : multiLine(body.reason, 1000) || null, reviewed_by: user, date_reviewed: iso(now) });
  return { status };
}

// ---- sellers ----

const SELLER_TABS = {
  open: { status: { $in: ['active', 'away'] } }, setup: { status: 'setup' }, blocked: BLOCKED, suspended: { status: 'suspended' }, closed: { status: 'closed' }, all: {},
};

// Stripe's names for what it still wants, in words. Many mean the same to a person, so each is said once.
const DUE_WORDS: [RegExp, string][] = [
  [/external_account/, 'a bank account'], [/tos_acceptance/, 'Stripe’s terms accepted'], [/verification\.(additional_)?document|documents/, 'an ID document'], [/ssn_last_4|id_number/, 'an ID number'],
  [/tax_id|vat_id/, 'a business tax ID'], [/\.dob/, 'a date of birth'], [/address/, 'an address'], [/business_profile\.url|product_description/, 'a website or a description of the business'], [/business_profile\.mcc/, 'the kind of business'],
  [/business_type/, 'the type of business'], [/owners|directors|executives|representative/, 'the people behind the business'], [/first_name|last_name|\bname\b/, 'a name'], [/email/, 'an email address'], [/phone/, 'a phone number'],
];
export const dueWords = (due: unknown): string[] => [...new Set((Array.isArray(due) ? due : []).map((d) => DUE_WORDS.find(([re]) => re.test(String(d)))?.[1] ?? 'more details'))];

export type StripeStage = 'none' | 'started' | 'checking' | 'ready' | 'needs' | 'stopped' | 'disconnected';
// Where a seller stands with Stripe, in plain words
export function stripeOf(seller: Obj): { stage: StripeStage; ready: boolean; needs: string[]; date_ready: string | null; date_checked: string | null; account_id: string | null } {
  const s: Obj = isObj(seller.stripe) ? seller.stripe : {};
  const ready = s.ready === true;
  const reason = String(s.disabled_reason ?? '');
  const stage: StripeStage = !s.account_id ? 'none' : reason === 'disconnected' ? 'disconnected' : ready ? 'ready' : s.details_submitted !== true ? 'started'
    : /rejected|platform_paused/.test(reason) ? 'stopped' : Array.isArray(s.due) && s.due.length ? 'needs' : 'checking';
  return { stage, ready, needs: dueWords(s.due), date_ready: s.date_ready ?? null, date_checked: s.date_checked ?? null, account_id: s.account_id ?? null };
}

const perSeller = (rows: readonly Obj[], amount: (r: Obj, c: string) => number): Map<string, { currency: string; amount: number }[]> => {
  const by = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const mine = by.get(String(r.seller_id)) ?? new Map<string, number>();
    by.set(String(r.seller_id), mine);
    mine.set(String(r.currency), (mine.get(String(r.currency)) ?? 0) + amount(r, String(r.currency)));
  }
  return new Map([...by].map(([id, m]) => [id, [...m].filter(([, v]) => v !== 0).map(([currency, v]) => ({ currency, amount: fromMinor(v, currency) }))]));
};

export async function listSellers(swell: StoreApi, q: Query, now: number): Promise<Obj> {
  const text = oneLine(q.search, 80);
  const tab = tabOf(q, SELLER_TABS, text ? 'all' : 'open');
  const page = pageOf(q);
  const [list, counts] = await Promise.all([
    swell.get(SELLERS, { where: { $and: [SELLER_TABS[tab], text ? { $or: ['name', 'email', 'contact_name'].map((f) => ({ [f]: like(text) })) } : {}] }, sort: tab === 'setup' ? 'date_created desc' : 'name asc', limit: PAGE, page }),
    countTabs(swell, SELLERS, SELLER_TABS, ['open', 'setup', 'blocked', 'suspended', 'closed']),
  ]);
  const rows = resultsOf(list);
  const where = { seller_id: { $in: rows.map((s) => s.id) } };
  const [sales, due, owed, live] = !rows.length ? [[], [], [], []] : await Promise.all([
    swell.get(SELLER_ORDERS, { where: { ...where, status: { $ne: 'canceled' }, date_ordered: { $gte: iso(now - 30 * DAY_MS) } }, group: { seller_id: true, currency: true, items: { $sum: 'amounts.items' } } }).then(resultsOf),
    swell.get(SELLER_ORDERS, { where: { ...where, pay_status: { $in: ['waiting', 'held'] } }, group: { seller_id: true, currency: true, net: { $sum: 'amounts.net' }, sent: { $sum: 'transferred' } } }).then(resultsOf),
    swell.get(SELLER_ORDERS, { where: { ...where, owed: { $gt: 0 } }, group: { seller_id: true, currency: true, owed: { $sum: 'owed' } } }).then(resultsOf),
    swell.get('/products', { where: { archived: { $ne: true }, [`${at}.listing_status`]: 'live', [`${at}.seller_id`]: { $in: rows.map((s) => s.id) } }, group: { [`${at}.seller_id`]: true, listings: { $sum: 1 } } }).then(resultsOf),
  ]);
  const sold = perSeller(sales, (r, c) => toMinor(r.items, c));
  const owing = perSeller(owed, (r, c) => toMinor(r.owed, c));
  const waiting = perSeller(due, (r, c) => Math.max(0, toMinor(r.net, c) - toMinor(r.sent, c)));
  const listed = new Map(live.map((r) => [String(appOf(r).seller_id), num(r.listings)]));
  return {
    tab, counts, ...paged(list, page),
    results: rows.map((s) => ({
      ...sellerRef(s, s.id), email: s.email ?? null, contact_name: s.contact_name ?? null, status: s.status, away_until: s.away_until ?? null, stripe: stripeOf(s), rate: s.commission_rate ?? null,
      listings: listed.get(String(s.id)) ?? 0, sales: sold.get(String(s.id)) ?? [], due: waiting.get(String(s.id)) ?? [], owed: owing.get(String(s.id)) ?? [], since: s.date_active ?? s.date_created ?? null,
    })),
  };
}

export async function sellerDetail(swell: StoreApi, settings: AppSettings, id: unknown, now: number): Promise<Obj | null> {
  if (!isRecordId(id)) return null;
  const s = await swell.get(`${SELLERS}/${id}`);
  if (!isObj(s) || !s.id) return null;
  const mine: Obj = { ...NOT_DELETED, [`${at}.seller_id`]: s.id };
  const listings = (where: Obj) => countWhere(swell, '/products', { ...mine, ...where });
  const [totals, record, sales, orders, late, moves, application, live, review, hidden, drafts, page, account] = await Promise.all([
    totalsOf(swell, String(s.id)), onTimeOf(swell, String(s.id)),
    swell.get(SELLER_ORDERS, { where: { seller_id: s.id, status: { $ne: 'canceled' }, date_ordered: { $gte: iso(now - 30 * DAY_MS) } }, group: { currency: true, items: { $sum: 'amounts.items' }, commission: { $sum: 'amounts.commission' }, fee: { $sum: 'amounts.fee' }, commission_back: { $sum: 'amounts.commission_back' }, orders: { $sum: 1 } } }).then(resultsOf),
    swell.get(SELLER_ORDERS, { where: { seller_id: s.id }, sort: 'date_ordered desc', limit: 5 }),
    countWhere(swell, SELLER_ORDERS, { seller_id: s.id, ...lateWhere(now) }),
    swell.get(TRANSFERS, { where: { seller_id: s.id }, sort: 'date_created desc', limit: 5 }),
    isRecordId(s.application_id) ? swell.get(`${APPLICATIONS}/${s.application_id}`) : null,
    listings(LISTING_TABS.live!), listings(LISTING_TABS.review!), listings(LISTING_TABS.hidden!), listings(LISTING_TABS.draft!),
    isRecordId(s.category_id) ? swell.get(`/categories/${s.category_id}`, { fields: 'id,slug,active' }) : null,
    isRecordId(s.account_id) ? swell.get(`/accounts/${s.account_id}`, { fields: ACCOUNT_FIELDS }) : null,
  ]);
  return {
    seller: {
      ...sellerRef(s, s.id), status: s.status, email: s.email ?? '', contact_name: s.contact_name ?? '', phone: s.phone ?? '', country: s.country ?? '', ships_from: s.ships_from ?? '', specialty: s.specialty ?? '', about: s.about ?? '', banner: url(s.banner),
      shipping_policy: s.shipping_policy ?? '', returns_policy: s.returns_policy ?? '', handling_days: s.handling_days ?? null, account_id: s.account_id ?? null, category_id: s.category_id ?? null, slug: page?.slug ?? s.slug ?? null, page_live: page?.active === true,
      away_until: s.away_until ?? null, away_message: s.away_message ?? null, suspend_reason: s.suspend_reason ?? null, internal_notes: s.internal_notes ?? '',
      commission_rate: s.commission_rate ?? null, hold_days: s.hold_days ?? null, listing_review: s.listing_review ?? 'default', date_active: s.date_active ?? null, date_created: s.date_created ?? null, terms_accepted: s.terms_accepted ?? null,
    },
    // null when the customer was deleted: nobody can sign in to this shop
    account: accountRef(account), stripe: stripeOf(s),
    defaults: { rate: settings.default_rate, hold_days: settings.stripe.hold_days, pay_when: settings.stripe.pay_when, handling_days: settings.sellers.handling_days, listing_review: settings.sellers.listing_review, trusted_after: settings.sellers.trusted_after, require_ready: settings.stripe.require_ready },
    totals, record, late,
    sales: resultsOf({ results: sales }).map((r) => ({ currency: String(r.currency), sales: fromMinor(toMinor(r.items, String(r.currency)), String(r.currency)), commission: fromMinor(keptOf(r, String(r.currency)), String(r.currency)), orders: num(r.orders) })),
    orders: { count: countOf(orders), results: resultsOf(orders).map((o) => partRow(o, now)) },
    moves: { count: countOf(moves), results: resultsOf(moves).map(moveRow) },
    listings: { live, review, hidden, drafts },
    application: isObj(application) && application.id ? { id: String(application.id), date: application.date_created, sells: application.sells ?? '', website: application.website || null } : null,
  };
}

const LISTING_REVIEW = ['default', 'always', 'never'];
const accountRef = (a: unknown) => (isObj(a) && a.id ? { id: String(a.id), name: oneLine(a.name, 200) || null, email: String(a.email ?? ''), orders: num(a.order_count), date: a.date_created ?? null } : null);
const ACCOUNT_FIELDS = 'id,name,email,order_count,date_created';

// The customer with this email, and the shop they already have: for giving a seller another account to sign in with
export async function accountFor(swell: StoreApi, email: unknown): Promise<Obj> {
  const text = oneLine(email, 320).toLowerCase();
  if (!isEmail(text)) return { account: null, shop: null };
  const account = accountRef(resultsOf(await swell.get('/accounts', { where: { email: text }, limit: 1, fields: ACCOUNT_FIELDS }))[0]);
  const shop = account && resultsOf(await swell.get(SELLERS, { where: { account_id: account.id }, limit: 1, fields: 'id,name' }))[0];
  return { account, shop: shop ? { id: String(shop.id), name: shop.name } : null };
}

export async function updateSeller(swell: StoreApi, id: unknown, body: Obj): Promise<Answer<{ ok: true }>> {
  if (!isRecordId(id)) return wrong('Unknown seller');
  const errors: Record<string, string> = {};
  const data: Obj = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
  const empty = (v: unknown) => v === null || (typeof v === 'string' && v.trim() === '');
  if (has('commission_rate')) {
    const n = empty(body.commission_rate) ? null : Number(body.commission_rate);
    if (n !== null && !(n >= 0 && n <= 100)) errors.commission_rate = 'Enter a percentage from 0 to 100, or leave it empty.';
    else data.commission_rate = n === null ? null : Math.round(n * 100) / 100;
  }
  if (has('hold_days')) {
    const n = empty(body.hold_days) ? null : Number(body.hold_days);
    if (n !== null && !(Number.isInteger(n) && n >= 0 && n <= 180)) errors.hold_days = 'Enter a number of days from 0 to 180, or leave it empty.';
    else data.hold_days = n;
  }
  if (has('listing_review')) {
    if (!LISTING_REVIEW.includes(body.listing_review)) errors.listing_review = 'Choose when to review this seller’s listings.';
    else data.listing_review = body.listing_review;
  }
  if (has('internal_notes')) data.internal_notes = multiLine(body.internal_notes, 5000) || null;
  const contact = Object.fromEntries(['name', 'email', 'contact_name', 'phone'].filter(has).map((k) => [k, body[k]]));
  if (Object.keys(contact).length) {
    const p = profileOf(contact);
    if (p.errors) Object.assign(errors, p.errors);
    else Object.assign(data, p.data);
  }
  // Who signs in to run the shop. One account runs one shop: `unique` on the field stops two of these at once.
  const taken = 'This customer already runs another shop.';
  if (has('account_id')) {
    const account = isRecordId(body.account_id) ? accountRef(await swell.get(`/accounts/${body.account_id}`, { fields: ACCOUNT_FIELDS })) : null;
    if (!account) errors.account_id = 'This customer no longer exists.';
    else if (countOf(await swell.get(SELLERS, { where: { account_id: account.id, id: { $ne: id } }, limit: 1, fields: 'id' }))) errors.account_id = taken;
    else data.account_id = account.id;
  }
  if (Object.keys(errors).length) return { errors };
  if (!Object.keys(data).length) return wrong('Nothing to save.');
  if (data.email) {
    // the address before is told of the change
    const before = (await swell.get(`${SELLERS}/${id}`, { fields: 'email' }))?.email;
    if (before && before !== data.email) data.previous_email = before;
  }
  try {
    await swell.put(`${SELLERS}/${id}`, data);
  } catch (err) {
    if (isDuplicate(err, 'account_id')) return wrong(taken, 'account_id');
    throw err;
  }
  return { ok: true };
}

// The seller's own Away goes through the same lock, so a request they started before being suspended can't undo it
export async function setSellerState(swell: StoreApi, settings: AppSettings, id: unknown, body: Obj, now: number): Promise<Answer<{ status: string }>> {
  if (!isRecordId(id)) return wrong('Unknown seller');
  try {
    return await withLock(swell, `seller:${id}`, () => changeState(swell, settings, id, body, now));
  } catch (err) {
    if (err instanceof Busy) return wrong('Another change to this seller is being saved. Try again in a moment.');
    throw err;
  }
}

async function changeState(swell: StoreApi, settings: AppSettings, id: string, body: Obj, now: number): Promise<Answer<{ status: string }>> {
  const s = await swell.get(`${SELLERS}/${id}`);
  if (!isObj(s) || !s.id) return wrong('Unknown seller');
  const reason = multiLine(body.reason, 1000);
  const gone = wrong('This seller has changed since you opened the page. Reload to see where they stand.');
  if (body.action === 'suspend') {
    if (!['setup', 'active', 'away'].includes(s.status)) return gone;
    if (!reason) return wrong('Say why. The seller gets this by email.', 'reason');
    await swell.put(`${SELLERS}/${s.id}`, { status: 'suspended', suspend_reason: reason });
    return { status: 'suspended' };
  }
  if (body.action === 'close') {
    if (s.status === 'closed') return gone;
    await swell.put(`${SELLERS}/${s.id}`, { status: 'closed', suspend_reason: reason || null });
    return { status: 'closed' };
  }
  if (body.action === 'reopen') {
    if (!['suspended', 'closed'].includes(s.status)) return gone;
    const status = canSell(s, settings) ? 'active' : 'setup';
    // payments held while they were suspended go out now
    await swell.put(`${SELLERS}/${s.id}`, { status, suspend_reason: null, settle_at: iso(now), ...(status === 'active' && !s.date_active ? { date_active: iso(now) } : {}) });
    return { status };
  }
  return wrong('Unknown action');
}

// Asks Stripe again where a seller stands, for when they say it's done and the page says it isn't
export async function checkSeller(swell: StoreApi, stripe: Stripe | null, id: unknown, now: number): Promise<Answer<{ stripe: Obj }>> {
  if (!stripe) return wrong('Add your Stripe key in Seller Desk’s settings first.');
  const s = isRecordId(id) ? await swell.get(`${SELLERS}/${id}`) : null;
  if (!isObj(s) || !s.id) return wrong('Unknown seller');
  if (!s.stripe?.account_id) return wrong('This seller hasn’t started with Stripe yet.');
  try {
    return { stripe: stripeOf(await refreshAccount(swell, stripe, s, now)) };
  } catch (err) {
    return wrong(stripeProblem(err));
  }
}

// ---- listings to review ----

const REVIEW_TABS: Record<string, Obj> = {
  review: LISTING_TABS.review!, sent_back: LISTING_TABS.attention!, live: LISTING_TABS.live!, taken_down: { [`${at}.listing_status`]: 'hidden', [`${at}.hidden_by`]: 'store' }, all: {},
};

export async function listReview(swell: StoreApi, q: Query): Promise<Obj> {
  const text = oneLine(q.search, 80);
  const tab = tabOf(q, REVIEW_TABS, text ? 'all' : 'review');
  const page = pageOf(q);
  const base: Obj = { ...NOT_DELETED, ...(isRecordId(q.seller) ? { [`${at}.seller_id`]: q.seller } : {}) };
  const [list, counts, seller] = await Promise.all([
    swell.get('/products', {
      where: { $and: [base, REVIEW_TABS[tab]!, text ? { $or: ['name', 'sku', 'attributes.sold_by', `${at}.pending_changes.name`].map((f) => ({ [f]: like(text) })) } : {}] },
      // who has waited longest comes first
      sort: tab === 'review' ? `${at}.date_submitted asc` : 'date_updated desc', limit: PAGE, page, expand: 'variants:100',
    }),
    countTabs(swell, '/products', REVIEW_TABS, ['review', 'sent_back', 'taken_down'], base),
    isRecordId(q.seller) ? sellersBy(swell, [q.seller]) : null,
  ]);
  const rows = resultsOf(list);
  const sellers = await sellersBy(swell, rows.map((p) => appOf(p).seller_id), 'id,name,status,logo,sku_prefix');
  return {
    tab, counts, ...paged(list, page), seller: seller ? sellerRef(seller.get(String(q.seller)), q.seller) : null,
    results: rows.map((p) => {
      const app = appOf(p);
      const s = sellers.get(String(app.seller_id));
      const row = listingRow(s ?? {}, p);
      return { ...row, name: row.pending ? app.pending_changes.name : row.name, seller: sellerRef(s, app.seller_id), kind: row.pending ? 'edit' : 'new', hidden_by: app.hidden_by ?? null, waiting: isWaiting(app), date_submitted: app.date_submitted ?? null };
    }),
  };
}

const isWaiting = (app: Obj): boolean => app.listing_status === 'in_review' || app.changes_status === 'in_review';

export interface Piece { type: 'same' | 'gone' | 'new'; text: string }

// What changed in a text, by words. A long rewrite is shown as the old text and the new one.
export function wordDiff(before: string, after: string): Piece[] {
  const words = (t: string): string[] => t.match(/\s+|\S+/g) ?? [];
  const [a, b] = [words(before), words(after)];
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const steps: Piece[] = [];
  if (x.length * y.length > 1_000_000) steps.push(...x.map((text) => ({ type: 'gone' as const, text })), ...y.map((text) => ({ type: 'new' as const, text })));
  else {
    // longest common run of words, from the end back
    const w = y.length + 1;
    const table = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) table[i * w + j] = x[i] === y[j] ? table[(i + 1) * w + j + 1]! + 1 : Math.max(table[(i + 1) * w + j]!, table[i * w + j + 1]!);
    for (let i = 0, j = 0; i < x.length || j < y.length;) {
      if (i < x.length && j < y.length && x[i] === y[j]) steps.push({ type: 'same', text: x[i++]! }), j++;
      else if (j >= y.length || (i < x.length && table[(i + 1) * w + j]! >= table[i * w + j + 1]!)) steps.push({ type: 'gone', text: x[i++]! });
      else steps.push({ type: 'new', text: y[j++]! });
    }
  }
  // one old and one new passage per change: a space alone between two changed words belongs to both
  const out: Piece[] = [];
  const add = (type: Piece['type'], text: string) => {
    if (!text) return;
    if (out[out.length - 1]?.type === type) out[out.length - 1]!.text += text;
    else out.push({ type, text });
  };
  add('same', a.slice(0, start).join(''));
  let [gone, fresh] = ['', ''];
  const flush = () => { add('gone', gone); add('new', fresh); [gone, fresh] = ['', '']; };
  steps.forEach((s, i) => {
    if (s.type === 'gone') gone += s.text;
    else if (s.type === 'new') fresh += s.text;
    else if (!s.text.trim() && !s.text.includes('\n') && (gone || fresh) && steps[i + 1] && steps[i + 1]!.type !== 'same') (gone += s.text), (fresh += s.text);
    else { flush(); add('same', s.text); }
  });
  flush();
  add('same', a.slice(a.length - end).join(''));
  return out;
}

// What a seller's edits change on a listing that's on sale, field by field
export function changesOf(live: Obj, next: Obj, departments: ReadonlyMap<string, string>): Obj {
  const out: Obj = {};
  const department = (id: unknown) => (id ? departments.get(String(id)) ?? 'A deleted department' : null);
  if (live.name !== next.name) out.name = wordDiff(String(live.name ?? ''), String(next.name ?? ''));
  if (live.description !== next.description) out.description = wordDiff(String(live.description ?? ''), String(next.description ?? ''));
  if ((live.department_id ?? null) !== (next.department_id ?? null)) out.department = { before: department(live.department_id), after: department(next.department_id) };
  if ((live.weight ?? null) !== (next.weight ?? null)) out.weight = { before: live.weight ?? null, after: next.weight ?? null };

  const [was, now]: [Obj[], Obj[]] = [live.images ?? [], next.images ?? []];
  const images = {
    added: now.filter((i) => !was.some((x) => x.id === i.id)), removed: was.filter((i) => !now.some((x) => x.id === i.id)),
    captions: now.flatMap((i) => { const x = was.find((o) => o.id === i.id); return x && (x.caption ?? '') !== (i.caption ?? '') ? [{ ...i, before: x.caption ?? '' }] : []; }),
    first: Boolean(was.length && now.length && was[0]!.id !== now[0]!.id),
  };
  const kept = (list: Obj[], other: Obj[]) => list.filter((i) => other.some((x) => x.id === i.id)).map((i) => i.id).join();
  const moved = kept(was, now) !== kept(now, was);
  if (images.added.length || images.removed.length || images.captions.length || moved) out.images = { ...images, moved, before: was, after: now };

  const low = (v: unknown) => String(v).toLowerCase();
  const options = [...(next.options as Obj[]).map((o) => {
    const x = (live.options as Obj[]).find((l) => low(l.name) === low(o.name));
    const has = (list: string[], v: string) => list.some((y) => low(y) === low(v));
    return { name: o.name, state: x ? 'kept' : 'new', added: o.values.filter((v: string) => !x || !has(x.values, v)), removed: x ? x.values.filter((v: string) => !has(o.values, v)) : [], kept: x ? o.values.filter((v: string) => has(x.values, v)) : [] };
  }), ...(live.options as Obj[]).filter((l) => !(next.options as Obj[]).some((o) => low(o.name) === low(l.name))).map((l) => ({ name: l.name, state: 'gone', added: [], removed: l.values, kept: [] }))].filter((o) => o.state !== 'kept' || o.added.length || o.removed.length);
  if (options.length) out.options = options;

  const [liveRows, nextRows]: [Obj[], Obj[]] = [live.variant_rows ?? [], next.variant_rows ?? []];
  // by id: a version's key follows the order of the options. One that's still to come has none.
  const has = (rows: Obj[], v: Obj) => rows.some((x) => (v.id ? x.id === v.id : x.key === v.key));
  const versions = {
    added: nextRows.filter((v) => !has(liveRows, v)).map((v) => ({ name: v.values.join(' / '), price: v.price ?? next.price ?? null, stock: v.stock, sku: v.sku || null, active: v.active !== false })),
    removed: liveRows.filter((v) => !has(nextRows, v)).map((v) => ({ name: v.values.join(' / '), price: v.price ?? live.price ?? null, stock: v.stock })),
    kept: nextRows.filter((v) => has(liveRows, v)).length,
  };
  if (versions.added.length || versions.removed.length) out.versions = versions;
  return out;
}

// A mark of what the store was shown, so an approval never covers something the seller changed since
export async function stampOf(d: Obj): Promise<string> {
  const seen = JSON.stringify([d.name, d.description, d.department_id ?? null, (d.images ?? []).map((i: Obj) => [i.id, i.caption]), d.options, d.weight ?? null, d.live ? null : [d.price, d.sale_price ?? null], (d.variant_rows ?? []).filter((v: Obj) => !d.live || v.id === null).map((v: Obj) => [v.key, v.price, v.active])]);
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(seen));
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function readListing(swell: StoreApi, id: unknown): Promise<{ p: Obj; seller: Obj; next: Obj; live: Obj | null } | null> {
  if (!isRecordId(id)) return null;
  const p = await swell.get(`/products/${id}`, { expand: 'variants:1000' });
  const app = appOf(p);
  if (!isObj(p) || !p.id || p.archived === true || !isRecordId(app.seller_id)) return null;
  const waiting: Obj[] = Array.isArray(app.pending_changes?.images) ? app.pending_changes.images : [];
  const [seller, files] = await Promise.all([
    swell.get(`${SELLERS}/${app.seller_id}`),
    waiting.length ? swell.get('/:files', { where: { id: { $in: waiting.map((i) => i.id) } }, limit: waiting.length }).then((r) => new Map(resultsOf(r).map((f) => [String(f.id), f]))) : new Map<string, Obj>(),
  ]);
  if (!isObj(seller) || !seller.id) return null;
  const pictures = waiting.flatMap((i) => (files.has(String(i.id)) ? [{ ...fileOf(files.get(String(i.id))), caption: i.caption ?? '' }] : []));
  const next = listingDetail(seller, p, pictures);
  return { p, seller, next, live: isObj(app.pending_changes) ? listingDetail(seller, { ...p, $app: { [APP_ID]: { ...app, pending_changes: null } } }) : null };
}

export async function reviewDetail(swell: StoreApi, id: unknown, userId: string | null): Promise<Obj | null> {
  const found = await readListing(swell, id);
  if (!found) return null;
  const { p, seller, next, live } = found;
  const app = appOf(p);
  const ids = [next.department_id, live?.department_id].filter(isRecordId);
  const [departments, history, onSale] = await Promise.all([
    ids.length ? swell.get('/categories', { where: { id: { $in: ids } }, limit: 10, fields: 'id,name' }).then((r) => new Map(resultsOf(r).map((c) => [String(c.id), String(c.name)]))) : new Map<string, string>(),
    swell.get(LISTING_REVIEWS, { where: { product_id: p.id }, sort: 'date_created desc', limit: 20 }).then(resultsOf),
    countWhere(swell, '/products', { ...NOT_DELETED, ...LISTING_TABS.live, [`${at}.seller_id`]: seller.id }),
  ]);
  return {
    ...next, stamp: await stampOf(next), kind: live ? 'edit' : 'new', waiting: isWaiting(app), hidden_by: app.hidden_by ?? null, slug: p.slug ?? null, date_submitted: app.date_submitted ?? null,
    department: next.department_id ? departments.get(String(next.department_id)) ?? null : null, sku: next.sku || null, sale_price: next.sale_price ?? null,
    changes: live ? changesOf(live, next, departments) : null,
    seller: { ...sellerRef(seller, seller.id), status: seller.status, live: onSale, open: seller.status === 'active', stripe: stripeOf(seller).ready },
    history: history.map((h) => ({ id: String(h.id), decision: h.decision, note: h.note ?? null, date: h.date_created, you: Boolean(userId) && String(h.user_id) === userId, someone: Boolean(h.user_id) })),
  };
}

export async function decideListing(swell: StoreApi, id: unknown, body: Obj, userId: string | null, now: number): Promise<Answer<{ status: string; on_sale: boolean }>> {
  const decision = body.decision;
  if (!['approve', 'changes', 'hide', 'show'].includes(decision)) return wrong('Unknown decision');
  const note = multiLine(body.note, 2000);
  if (decision === 'changes' && !note) return wrong('Tell the seller what to change.', 'note');
  if (!isRecordId(id)) return wrong('This listing no longer exists.');
  try {
    // the seller's own saves take the same lock, so nothing changes between the check below and the approval
    return await withLock(swell, `listing:${id}`, () => decide(swell, id, body, note, userId, now));
  } catch (err) {
    if (err instanceof Busy) return wrong('Another change to this listing is being saved. Try again in a moment.');
    throw err;
  }
}

async function decide(swell: StoreApi, id: string, body: Obj, note: string, userId: string | null, now: number): Promise<Answer<{ status: string; on_sale: boolean }>> {
  const decision = body.decision as 'approve' | 'changes' | 'hide' | 'show';
  const found = await readListing(swell, id);
  if (!found) return wrong('This listing no longer exists.');
  const app = appOf(found.p);
  if ((decision === 'approve' || decision === 'changes') && !isWaiting(app)) return wrong('This listing isn’t waiting any more: someone has decided, or the seller took it back.');
  if (decision === 'show' && app.hidden_by !== 'store') return wrong('Only the seller can put this listing back.');
  if (decision === 'approve' && body.stamp !== (await stampOf(found.next))) return wrong('The seller changed this listing while you had it open. Look at it again.', 'stamp');
  const answer = await reviewListing(swell, id, decision, note, now, userId);
  // a listing put back is where it was before it was taken down, which isn't always on sale
  return answer.errors ? answer : { status: answer.status, on_sale: answer.status === 'live' && found.seller.status === 'active' };
}

// ---- orders ----

export const partRow = (so: Obj, now: number): Obj => ({
  ...orderRow(so, now), order_id: String(so.order_id ?? ''), order_number: so.order_number ?? null, seller: { id: String(so.seller_id ?? ''), name: so.seller_name ?? 'Deleted seller' },
  commission: fromMinor(keptOf(so.amounts, String(so.currency)), String(so.currency)), canceled_by: so.canceled_by ?? null, attention: so.attention === true, error: so.settle_error ?? null, retry_at: so.retry_at ?? null, trying: so.needs_settle === true && !so.retry_at,
});
const moveRow = (m: Obj): Obj => ({
  id: String(m.id), kind: m.kind, status: m.status, amount: num(m.amount), currency: m.currency, date: m.date_done ?? m.date_created ?? null, error: m.error ?? null, stripe_id: m.stripe_id ?? null,
  order_id: m.order_id ? String(m.order_id) : null, order_number: m.order_number ?? null, seller_order_id: String(m.seller_order_id ?? ''),
});

const orderTabs = (now: number) => ({ to_ship: { status: OPEN_LINES }, late: lateWhere(now), shipped: { status: 'shipped' }, canceled: { status: 'canceled' }, all: {} });

export async function listParts(swell: StoreApi, q: Query, now: number): Promise<Obj> {
  const TABS = orderTabs(now);
  const text = oneLine(q.search, 80).replace(/^#/, '');
  const tab = tabOf(q, TABS, text || q.seller ? 'all' : 'to_ship');
  const page = pageOf(q);
  const mine: Obj = isRecordId(q.seller) ? { seller_id: q.seller } : {};
  const [list, counts, seller] = await Promise.all([
    swell.get(SELLER_ORDERS, {
      where: { ...mine, ...TABS[tab], ...(text ? { $or: ['number', 'seller_name', 'buyer.name', 'lines.name', 'lines.sku'].map((f) => ({ [f]: like(text) })) } : {}) },
      sort: tab === 'to_ship' || tab === 'late' ? 'ship_by asc' : 'date_ordered desc', limit: PAGE, page,
    }),
    countTabs(swell, SELLER_ORDERS, TABS, ['to_ship', 'late'], mine),
    isRecordId(q.seller) ? sellersBy(swell, [q.seller]) : null,
  ]);
  return { tab, counts, ...paged(list, page), seller: seller ? sellerRef(seller.get(String(q.seller)), q.seller) : null, results: resultsOf(list).map((o) => partRow(o, now)) };
}

const byOrder = (rows: readonly Obj[]) => rows.reduce<Map<string, Obj[]>>((m, r) => m.set(String(r.order_id), [...(m.get(String(r.order_id)) ?? []), r]), new Map());

// One order with every seller's part of it: what was sold, how each one's money was worked out, and what has moved
export async function orderView(swell: StoreApi, id: unknown, now: number): Promise<Obj | null> {
  if (!isRecordId(id)) return null;
  const [order, parts, moves, decisions, disputes, refunds, shipments] = await Promise.all([
    swell.get(`/orders/${id}`),
    swell.get(SELLER_ORDERS, { where: { order_id: id }, sort: 'number asc', limit: 200 }).then(resultsOf),
    swell.get(TRANSFERS, { where: { order_id: id }, sort: 'date_created asc', limit: 500 }).then(resultsOf),
    swell.get(REFUND_DECISIONS, { where: { order_id: id }, sort: 'date_created asc', limit: 100 }).then(resultsOf),
    swell.get(DISPUTES, { where: { order_id: id }, limit: 20 }).then(resultsOf),
    refundsOf(swell, [String(id)]),
    swell.get('/shipments', { where: { order_id: id, canceled: { $ne: true }, draft: { $ne: true } }, sort: 'date_created asc', limit: 100 }).then(resultsOf),
  ]);
  const exists = isObj(order) && Boolean(order.id);
  if (!exists && !parts.length) return null;
  const app = appOf(order);
  const storeItems: string[] = Array.isArray(app.store_items) ? app.store_items.map(String) : [];
  const names = await sellersBy(swell, parts.map((p) => p.seller_id));
  const first = parts[0] ?? {};
  return {
    id: String(id), exists, number: exists ? order.number : first.order_number, date: (exists ? order.date_created : first.date_ordered) ?? null, currency: String((exists ? order.currency : first.currency) ?? 'USD'),
    total: exists ? num(order.grand_total) : null, paid: exists ? num(order.payment_total) : null, refunded: exists ? num(order.refund_total) : null, canceled: exists && order.canceled === true, buyer: first.buyer?.name || (exists ? order.shipping?.name : '') || '',
    to_refund: num(app.to_refund), cancel_note: app.cancel_note ?? null,
    store_items: exists ? (order.items ?? []).filter((i: Obj) => storeItems.includes(String(i.id))).map((i: Obj) => ({ name: i.product_name ?? 'Item', quantity: num(i.quantity) - num(i.quantity_canceled), total: num(i.price_total) })) : [],
    parts: parts.map((p) => {
      const items = new Set((p.lines ?? []).map((l: Obj) => String(l.item_id)));
      return {
        ...partRow(p, now), seller: sellerRef(names.get(String(p.seller_id)), p.seller_id, p.seller_name), lines: p.lines ?? [], amounts: p.amounts ?? {},
        moves: moves.filter((m) => String(m.seller_order_id) === String(p.id)).map(moveRow),
        shipments: shipments.filter((s) => (s.items ?? []).some((i: Obj) => items.has(String(i?.order_item_id)))).map((s) => ({ id: String(s.id), date: s.date_created, carrier: CARRIER_LIST.find((c) => c.id === s.carrier)?.name ?? s.carrier_name ?? null, tracking_code: s.tracking_code ?? null, tracking_url: /^https?:\/\//.test(String(s.tracking_url)) ? s.tracking_url : null })),
      };
    }),
    refunds: refunds.get(String(id)) ?? [], decisions: decisions.filter((d) => d.status !== 'dropped').map((d) => decisionRow(d, names)),
    disputes: disputes.map(disputeRow),
  };
}

// The order page's sidebar card: each seller's part, how its shipping and payment stand
export async function orderCard(swell: StoreApi, id: unknown, now: number): Promise<Obj | null> {
  if (!isRecordId(id)) return null;
  const [order, parts, disputes, open] = await Promise.all([
    swell.get(`/orders/${id}`, { fields: 'id,paid,currency,$app' }),
    swell.get(SELLER_ORDERS, { where: { order_id: id }, sort: 'number asc', limit: 50 }).then(resultsOf),
    countWhere(swell, DISPUTES, { order_id: id, status: 'open' }),
    swell.get(REFUND_DECISIONS, { where: { order_id: id, status: 'open' }, limit: 1 }).then(resultsOf),
  ]);
  const app = appOf(order);
  return {
    marketplace: parts.length > 0, currency: String(order?.currency ?? parts[0]?.currency ?? 'USD'), to_refund: num(app.to_refund), cancel_note: app.cancel_note ?? null, store_items: Array.isArray(app.store_items) ? app.store_items.length : 0, disputed: disputes > 0,
    to_divide: open[0] ? num(open[0].amount) : 0,
    parts: parts.map((p) => { const r = partRow(p, now); return { id: r.id, seller: r.seller, status: r.status, late: r.late, ship_by: r.ship_by, date_shipped: r.date_shipped, money: r.money, attention: r.attention, items: r.items.reduce((n: number, i: Obj) => n + i.quantity, 0), total: num(p.amounts?.items) }; }),
  };
}

// ---- payments ----

const PAYMENT_TABS: Record<string, Obj> = {
  attention: STUCK, upcoming: { pay_status: 'waiting', order_hold: null, payable_at: { $ne: null } }, unshipped: { pay_status: 'waiting', order_hold: null, payable_at: null }, held: { $or: [{ pay_status: 'held' }, { pay_status: 'waiting', order_hold: { $ne: null } }] }, owed: { owed: { $gt: 0 } }, sent: {},
};

export async function listPayments(swell: StoreApi, q: Query, now: number): Promise<Obj> {
  const tab = tabOf(q, PAYMENT_TABS, 'upcoming');
  const page = pageOf(q);
  const mine: Obj = isRecordId(q.seller) ? { seller_id: q.seller } : {};
  const text = oneLine(q.search, 80).replace(/^#/, '');
  const find = (fields: string[]) => (text ? [{ $or: fields.map((f) => ({ [f]: like(text) })) }] : []);
  const [due, counts, list, seller] = await Promise.all([
    dueOf(swell, mine),
    countTabs(swell, SELLER_ORDERS, PAYMENT_TABS, ['attention', 'held', 'owed'], mine),
    tab === 'sent'
      ? swell.get(TRANSFERS, { where: { $and: [mine, ...find(['order_number', 'stripe_id'])] }, sort: 'date_created desc', limit: PAGE, page })
      : swell.get(SELLER_ORDERS, { where: { $and: [mine, PAYMENT_TABS[tab]!, ...find(['number', 'seller_name'])] }, sort: tab === 'upcoming' ? 'payable_at asc' : 'date_ordered desc', limit: PAGE, page }),
    isRecordId(q.seller) ? sellersBy(swell, [q.seller]) : null,
  ]);
  const rows = resultsOf(list);
  const names = await sellersBy(swell, rows.map((r) => r.seller_id));
  return {
    tab, due, counts, ...paged(list, page), seller: seller ? sellerRef(seller.get(String(q.seller)), q.seller) : null,
    results: rows.map((r) => ({ ...(tab === 'sent' ? moveRow(r) : partRow(r, now)), seller: sellerRef(names.get(String(r.seller_id)), r.seller_id, r.seller_name) })),
  };
}

// Tries payments again now, instead of at their next turn. The seller's own queue does the paying, as always.
export async function retryPayments(swell: StoreApi, body: Obj, now: number): Promise<Answer<{ done: number }>> {
  const ids: string[] = (Array.isArray(body.ids) ? body.ids : []).filter(isRecordId).slice(0, 100);
  if (!ids.length && body.all !== true) return wrong('Choose a payment.');
  const rows = resultsOf(await swell.get(SELLER_ORDERS, { where: body.all === true ? STUCK : { id: { $in: ids } }, limit: 200, fields: 'id,seller_id' }));
  if (!rows.length) return wrong('There’s nothing to try again.');
  await mapLimit(rows, 5, (r) => swell.put(`${SELLER_ORDERS}/${r.id}`, { needs_settle: true, retry_at: null, retries: 0, attention: false }));
  await mapLimit([...new Set(rows.map((r) => String(r.seller_id)))].filter(isRecordId), 5, (id) => swell.put(`${SELLERS}/${id}`, { settle_at: iso(now) }));
  return { done: rows.length };
}

// ---- refunds ----

async function refundsOf(swell: StoreApi, orderIds: readonly string[]): Promise<Map<string, Obj[]>> {
  if (!orderIds.length) return new Map();
  const rows = resultsOf(await swell.get('/payments:refunds', { where: { order_id: { $in: orderIds } }, sort: 'date_created desc', limit: 500 }));
  return new Map([...byOrder(rows.filter((r) => r.success !== false))].map(([id, list]) => [id, list.map((r) => ({ id: String(r.id), amount: num(r.amount), currency: r.currency, reason: oneLine(r.reason, 300) || null, date: r.date_created ?? null }))]));
}

const decisionRow = (d: Obj, names: ReadonlyMap<string, Obj>): Obj => ({
  id: String(d.id), order_id: String(d.order_id), order_number: d.order_number ?? null, amount: num(d.amount), currency: d.currency, status: d.status, date: d.date_created ?? null, date_placed: d.date_placed ?? null,
  // as the store divided it: when less was left to divide later (a return, say), `shares` is what still counts
  shares: (Array.isArray(d.shares_placed) ? d.shares_placed : Array.isArray(d.shares) ? d.shares : []).map((s: Obj) => ({ seller: s.seller_id ? sellerRef(names.get(String(s.seller_id)), s.seller_id) : null, amount: num(s.amount) })),
});

export interface Party { seller_id: string; name: string; logo: string | null; paid: number; placed: number; max: number; base: number; items: string[]; status: string }

// Who can carry a refund and how far: up to what the shopper paid for each part, less what was placed there before.
// `base` is what the seller keeps of `paid`: giving back half of `paid` costs them half of `base`.
export function partiesOf(parts: readonly Obj[], decisions: readonly Obj[], order: Obj, names: ReadonlyMap<string, Obj>): Party[] {
  const { rules = {}, refund_shares: unasked = {} } = notesOf(order); // with one seller, or all of it refunded, nobody had to be asked
  return parts.map((p) => {
    const c = String(p.currency);
    const m = (v: unknown) => toMinor(v, c);
    const a: Obj = p.amounts ?? {};
    const placed = decisions.filter((d) => d.status === 'placed').flatMap((d) => (Array.isArray(d.shares) ? d.shares : [])).filter((s: Obj) => String(s.seller_id) === String(p.seller_id)).reduce((n: number, s: Obj) => n + m(s.amount), m(unasked[String(p.seller_id)]?.amount));
    const base = m(a.net) + m(a.refunds) + (rules.commission_refunded === false ? m(a.commission) + m(a.fee) : 0);
    const ref = sellerRef(names.get(String(p.seller_id)), p.seller_id, p.seller_name);
    return {
      seller_id: ref.id, name: ref.name, logo: ref.logo, paid: num(a.customer_total), placed: fromMinor(placed, c), max: fromMinor(Math.max(0, m(a.customer_total) - placed), c), base: fromMinor(base, c), status: p.status,
      items: (p.lines ?? []).filter((l: Obj) => num(l.quantity) > num(l.canceled)).map((l: Obj) => `${num(l.quantity) - num(l.canceled)} × ${l.name}`),
    };
  });
}

const REFUND_TABS: Record<string, Obj> = { open: { status: 'open' }, back: {}, done: { status: 'placed' } };

export async function listRefunds(swell: StoreApi, q: Query): Promise<Obj> {
  const page = pageOf(q);
  const [open, back] = await Promise.all([countWhere(swell, REFUND_DECISIONS, { status: 'open' }), countWhere(swell, '/orders', TO_REFUND)]);
  // opens where the work is
  const tab = tabOf(q, REFUND_TABS, !open && back ? 'back' : 'open');
  const counts = { open, back };
  if (tab === 'back') {
    const list = await swell.get('/orders', { where: TO_REFUND, sort: 'date_updated desc', limit: PAGE, page, fields: 'id,number,currency,date_created,$app' });
    return { tab, counts, ...paged(list, page), results: resultsOf(list).map((o) => ({ id: String(o.id), order_id: String(o.id), order_number: o.number, currency: o.currency, date: o.date_created ?? null, amount: num(appOf(o).to_refund), note: appOf(o).cancel_note ?? null })) };
  }
  const list = await swell.get(REFUND_DECISIONS, { where: REFUND_TABS[tab], sort: tab === 'open' ? 'date_created asc' : 'date_placed desc', limit: PAGE, page });
  const rows = resultsOf(list);
  if (tab === 'done') {
    const names = await sellersBy(swell, rows.flatMap((d) => (d.shares_placed ?? d.shares ?? []).map((s: Obj) => s.seller_id)));
    return { tab, counts, ...paged(list, page), results: rows.map((d) => decisionRow(d, names)) };
  }
  const ids = rows.map((d) => String(d.order_id));
  const [parts, orders, earlier, refunds] = !ids.length ? [[], [], [], new Map<string, Obj[]>()] as const : await Promise.all([
    swell.get(SELLER_ORDERS, { where: { order_id: { $in: ids } }, sort: 'number asc', limit: 1000 }).then(resultsOf),
    swell.get('/orders', { where: { id: { $in: ids } }, limit: PAGE, fields: 'id,date_created,refund_total,grand_total,$app' }).then(resultsOf),
    swell.get(REFUND_DECISIONS, { where: { order_id: { $in: ids }, status: 'placed' }, limit: 500 }).then(resultsOf),
    refundsOf(swell, ids),
  ]);
  const names = await sellersBy(swell, parts.map((p) => p.seller_id));
  return {
    tab, counts, ...paged(list, page),
    results: rows.map((d) => {
      const order = orders.find((o) => String(o.id) === String(d.order_id));
      const mine = (r: Obj) => String(r.order_id) === String(d.order_id);
      return {
        ...decisionRow(d, names), buyer: parts.find(mine)?.buyer?.name ?? '', refunds: refunds.get(String(d.order_id)) ?? [], keeps_commission: appOf(order).rules?.commission_refunded === false,
        parties: partiesOf(parts.filter(mine), earlier.filter(mine), order ?? {}, names),
      };
    }),
  };
}

export async function placeRefund(swell: StoreApi, id: unknown, body: Obj, user: string, now: number): Promise<Answer<{ ok: true }>> {
  if (!isRecordId(id)) return wrong('Unknown refund');
  try {
    return await withLock(swell, `refund:${id}`, async () => {
      const d = await swell.get(`${REFUND_DECISIONS}/${id}`);
      if (!isObj(d) || d.status !== 'open') return wrong('This refund has already been divided, or no longer has to be.');
      const c = String(d.currency);
      const amount = toMinor(d.amount, c);
      if (toMinor(Number(body.amount), c) !== amount) return wrong('The amount to divide changed while you had it open. Look at it again.', 'stamp');
      const [order, parts, earlier] = await Promise.all([
        swell.get(`/orders/${d.order_id}`, { fields: 'id,$app' }),
        swell.get(SELLER_ORDERS, { where: { order_id: d.order_id }, limit: 200 }).then(resultsOf),
        swell.get(REFUND_DECISIONS, { where: { order_id: d.order_id, status: 'placed' }, limit: 100 }).then(resultsOf),
      ]);
      const parties = partiesOf(parts, earlier, order ?? {}, new Map());
      const shares: { seller_id: string | null; amount: number }[] = [];
      for (const raw of Array.isArray(body.shares) ? body.shares : []) {
        const part = Number(isObj(raw) ? raw.amount : NaN);
        const minor = toMinor(part, c);
        if (!Number.isFinite(part) || part < 0) return wrong('Enter each share as an amount, like 12.50.');
        if (minor === 0) continue;
        const seller = raw.seller_id === null ? null : parties.find((p) => p.seller_id === String(raw.seller_id));
        if (seller === undefined || shares.some((s) => s.seller_id === (seller?.seller_id ?? null))) return wrong('Check the shares: one per seller in this order.');
        if (seller && minor > toMinor(seller.max, c)) return wrong(`${String(parts.find((p) => String(p.seller_id) === seller.seller_id)?.seller_name ?? 'A seller')} can’t give back more than the shopper paid for their items.`, `share:${seller.seller_id}`);
        shares.push({ seller_id: seller?.seller_id ?? null, amount: fromMinor(minor, c) });
      }
      if (shares.reduce((n, s) => n + toMinor(s.amount, c), 0) !== amount) return wrong('The shares have to add up to the refund.');
      await swell.put(`${REFUND_DECISIONS}/${id}`, { status: 'placed', shares, placed_by: user, date_placed: iso(now) });
      return { ok: true };
    });
  } catch (err) {
    if (err instanceof Busy) return wrong('Someone else is dividing this refund right now. Reload in a moment.');
    throw err;
  }
}

// ---- disputes ----

const disputeRow = (d: Obj): Obj => ({
  id: String(d.id), stripe_id: d.stripe_id ?? null, order_id: String(d.order_id ?? ''), order_number: d.order_number ?? null, amount: num(d.amount), currency: d.currency, reason: d.reason ?? '', status: d.status, due: d.date_evidence_due ?? null, date: d.date_created ?? null, date_closed: d.date_closed ?? null,
});

export async function listDisputes(swell: StoreApi, settings: AppSettings, q: Query): Promise<Obj> {
  const TABS: Record<string, Obj> = { open: { status: 'open' }, closed: { status: { $in: ['won', 'lost'] } } };
  const tab = tabOf(q, TABS, 'open');
  const page = pageOf(q);
  const [list, counts] = await Promise.all([
    swell.get(DISPUTES, { where: TABS[tab], sort: tab === 'open' ? 'date_evidence_due asc' : 'date_closed desc', limit: PAGE, page }),
    countTabs(swell, DISPUTES, TABS, ['open']),
  ]);
  const rows = resultsOf(list);
  const parts = rows.length ? resultsOf(await swell.get(SELLER_ORDERS, { where: { order_id: { $in: rows.map((d) => d.order_id) } }, limit: 1000, fields: 'order_id,seller_id,seller_name,currency,amounts,transferred,pay_status,owed,order_hold,hold_reason,payable_at,date_paid' })) : [];
  return {
    tab, counts, ...paged(list, page), paid_by: settings.stripe.disputes_by,
    results: rows.map((d) => ({ ...disputeRow(d), sellers: parts.filter((p) => String(p.order_id) === String(d.order_id)).map((p) => ({ id: String(p.seller_id), name: p.seller_name ?? 'Deleted seller', money: moneyOf(p) })) })),
  };
}
