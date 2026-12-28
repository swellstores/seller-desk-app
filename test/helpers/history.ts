// Random order histories over world(), and an independent account of what each seller must have at the end.
// Nothing here calls functions/lib/split.ts: `due()` works from the facts the history itself wrote down.
import { vi } from 'vitest';
import { DAY_MS, MINUTE_MS, type Obj } from '../../functions/lib/util';
import { cancelItems, shipOrder } from '../../functions/lib/area';
import { functionsApi } from '../../functions/lib/write';
import { A, B, PA, PB, PS, RD, SO, TR, world, type World } from './world';

export type Party = 'A' | 'B' | 'S';
const ID: Record<Party, string | null> = { A, B, S: null };
const PRODUCT: Record<Party, string> = { A: PA, B: PB, S: PS };
const ACCOUNT: Record<string, string> = { [A]: 'acct_1', [B]: 'acct_2' };

// ---- a small seeded generator ----
export function rng(seed: number) {
  let s = (seed * 2654435761) >>> 0;
  const next = () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { f: next, n: (k: number) => Math.floor(next() * k), pick: <T>(l: readonly T[]): T => l[Math.floor(next() * l.length)]!, chance: (p: number) => next() < p };
}

// ---- a history ----
export interface LineSpec { p: Party; price: number; q: number; disc: number; tax: number; digital: boolean } // money in the smallest amount used here
export interface OrderSpec { coupon?: number; taxRate?: number; cur: string; rate: number; settled: string | null; lines: LineSpec[]; ship: number; shipTax: number; taxIn: boolean; shipTaxIn: boolean }
export interface Rules { fixed_fee: number; commission_refunded: boolean; tax_to: 'store' | 'seller'; shipping_to: 'store' | 'seller'; discounts_by: 'store' | 'seller' }
export type Op =
  | { t: 'place'; spec: OrderSpec }
  | { t: 'pay'; o: number; how: 'all' | 'part' | 'paypal' | 'hand'; f: number }
  | { t: 'ship' | 'cancel' | 'return'; o: number; l: number; f: number; credit?: number }
  | { t: 'cancelOrder' | 'voidPay' | 'bank' | 'low' | 'refill' | 'lost' | 'down'; o: number }
  | { t: 'refund'; o: number; how: 'owed' | 'some' | 'all'; f: number }
  | { t: 'voidRefund'; o: number; f: number }
  | { t: 'add'; o: number; line: LineSpec }
  | { t: 'place_refund'; o: number; f: [number, number, number] }
  | { t: 'dispute'; o: number; f: number }
  | { t: 'close'; o: number; won: boolean }
  | { t: 'kill'; kind: string; n: number }
  | { t: 'swellFails'; n: number; after: boolean }
  | { t: 'ready' | 'suspend'; s: 0 | 1; on: boolean }
  | { t: 'during'; n: number; op: Op | null } // while a run is under way: another run of the app, or something the store or the shopper does
  | { t: 'unship' | 'unreturn' | 'uncancel' | 'more' | 'remove'; o: number; l: number; f: number }
  | { t: 'sellerShips' | 'sellerCancels'; o: number; l: number; f: number }
  | { t: 'refundMarked'; o: number }
  | { t: 'stripeSays'; status: number }
  | { t: 'newRules'; rules: Rules; rate: number }
  | { t: 'wait'; ms: number };
export interface History { seed: number; rules: Rules; default_rate: number; rates: [number | null, number | null]; pay_when: 'shipped' | 'paid'; hold: number; disputes_by: 'seller' | 'store'; ops: Op[]; calm?: boolean }

const DEC: Record<string, number> = { USD: 2, EUR: 2, JPY: 0, KWD: 3 };
const RATE: Record<string, number> = { USD: 1, EUR: 0.9, JPY: 150, KWD: 0.3 }; // units of it for a dollar
const unit = (cur: string) => (cur === 'JPY' ? 1 : 0.01); // world() keeps two decimals
const r2 = (n: number) => Math.round(n * 100) / 100;

export interface Mix { trouble?: boolean; disputes?: boolean; hand?: boolean; voids?: boolean; credits?: boolean; adds?: boolean; more?: boolean; odd?: boolean; storm?: boolean; currencies?: boolean; onePartyRefunds?: boolean }

export function generate(seed: number, mix: Mix = {}): History {
  const r = rng(seed);
  const on = (k: keyof Mix) => mix[k] !== false;
  const cur = on('currencies') ? r.pick(['USD', 'USD', 'USD', 'EUR', 'JPY', 'KWD']) : 'USD';
  const line = (): LineSpec => {
    const price = r.chance(0.05) ? 0 : 1 + r.n(r.chance(0.3) ? 300 : 9000);
    const disc = r.chance(0.25) ? (r.chance(0.2) ? price : r.n(price + 1)) : 0;
    return { p: r.pick(['A', 'A', 'B', 'B', 'S'] as const), price, q: 1 + r.n(r.chance(0.6) ? 1 : 3), disc, tax: r.chance(0.4) ? r.n(1 + Math.floor((price - disc) * 0.2)) : 0, digital: r.chance(0.12) };
  };
  const spec = (): OrderSpec => ({
    cur: on('currencies') && r.chance(0.15) ? 'USD' : cur, rate: 1, settled: cur !== 'USD' && r.chance(0.4) ? 'usd' : null,
    lines: Array.from({ length: 1 + r.n(4) }, line), ship: r.chance(0.6) ? r.n(2000) : 0, shipTax: r.chance(0.25) ? r.n(200) : 0, taxIn: r.chance(0.3), shipTaxIn: r.chance(0.3),
    ...(on('odd') && r.chance(0.3) ? { coupon: 1 + r.n(2500) } : {}), ...(on('odd') && r.chance(0.3) ? { taxRate: r.pick([8.875, 7.25, 21, 19.6]) } : {}),
  });
  const rules: Rules = { fixed_fee: r.chance(0.3) ? r.pick([0.5, 1, 5]) : 0, commission_refunded: r.chance(0.7), tax_to: r.pick(['store', 'store', 'seller']), shipping_to: r.pick(['seller', 'seller', 'store']), discounts_by: r.pick(['store', 'seller']) };
  const orders = 1 + r.n(3);
  const ops: Op[] = [{ t: 'place', spec: spec() }];
  let placed = 1;
  if (r.chance(0.9)) ops.push({ t: 'pay', o: 0, how: 'all', f: 0 });
  ops.push({ t: 'wait', ms: 20_000 });
  const steps = 2 + r.n(12);
  const heavy = r.chance(0.5);
  for (let i = 0; i < steps; i++) {
    const o = r.n(placed);
    // some histories are mostly about refunds
    const x = heavy && r.chance(0.6) ? r.pick([0.45, 0.55, 0.65, 0.7, 0.735, 0.85, 0.85, 0.85]) : r.f();
    if (placed < orders && x < 0.15) { ops.push({ t: 'place', spec: spec() }); placed += 1; if (r.chance(0.85)) ops.push({ t: 'pay', o: placed - 1, how: 'all', f: 0 }); }
    else if (x < 0.22) ops.push({ t: 'pay', o, how: on('hand') && r.chance(0.2) ? 'hand' : r.pick(['all', 'part', 'paypal']), f: r.f() });
    else if (x < 0.42) ops.push({ t: 'ship', o, l: r.n(4), f: r.f() });
    else if (x < 0.5) ops.push({ t: 'cancel', o, l: r.n(4), f: r.f() });
    else if (x < 0.53) ops.push({ t: 'cancelOrder', o });
    else if (x < 0.6) ops.push({ t: 'return', o, l: r.n(4), f: r.f(), credit: on('credits') && r.chance(0.25) ? r.n(1000) - 700 : 0 });
    else if (x < 0.72) ops.push({ t: 'refund', o, how: r.pick(['owed', 'some', 'all', 'some', 'owed']), f: r.f() });
    else if (x < 0.75 && on('voids')) ops.push({ t: 'voidRefund', o, f: r.f() });
    else if (x < 0.77 && on('voids')) ops.push({ t: 'voidPay', o });
    else if (x < 0.81 && on('adds')) ops.push({ t: 'add', o, line: { ...line(), disc: 0, tax: 0, digital: false } });
    else if (x < 0.88) ops.push({ t: 'place_refund', o, f: [r.f(), r.f(), r.f()] });
    else if (x < 0.91 && on('disputes')) ops.push(r.chance(0.6) ? { t: 'dispute', o, f: r.f() } : { t: 'close', o, won: r.chance(0.5) });
    else if (x < 0.93) ops.push({ t: 'bank', o });
    else if (on('trouble')) ops.push(r.pick<() => Op>([
      () => ({ t: 'kill', kind: r.pick(['sync', 'settle', 'settle', 'due', 'poke', 'daily']), n: r.n(18) }), () => ({ t: 'swellFails', n: r.n(25), after: r.chance(0.5) }), () => ({ t: 'lost', o }), () => ({ t: 'down', o }),
      () => ({ t: 'low', o }), () => ({ t: 'refill', o }), () => ({ t: 'ready', s: r.pick([0, 1] as const), on: r.chance(0.5) }), () => ({ t: 'suspend', s: r.pick([0, 1] as const), on: r.chance(0.5) }),
    ])());
    if (on('more') && r.chance(0.25)) {
      const x: Op = r.pick<() => Op>([
        () => ({ t: 'unship', o, l: r.n(4), f: r.f() }), () => ({ t: 'unreturn', o, l: r.n(4), f: r.f() }), () => ({ t: 'uncancel', o, l: r.n(4), f: r.f() }), () => ({ t: 'more', o, l: r.n(4), f: r.f() }), () => ({ t: 'remove', o, l: r.n(4), f: r.f() }),
        () => ({ t: 'sellerShips', o, l: r.n(4), f: r.f() }), () => ({ t: 'sellerCancels', o, l: r.n(4), f: r.f() }), () => ({ t: 'refundMarked', o }), () => ({ t: 'stripeSays', status: r.pick([400, 403, 409, 429, 500]) }),
        () => ({ t: 'newRules', rate: r.pick([10, 0, 25]), rules: { fixed_fee: r.pick([0, 2]), commission_refunded: r.chance(0.5), tax_to: r.pick(['store', 'seller']), shipping_to: r.pick(['seller', 'store']), discounts_by: r.pick(['store', 'seller']) } }),
      ])();
      ops.push(x);
    }
    if (on('more') && r.chance(0.2)) ops.push({ t: 'during', n: r.n(30), op: r.chance(0.5) ? null : r.pick<() => Op>([
      () => ({ t: 'refund', o, how: r.pick(['some', 'all', 'owed']), f: r.f() }), () => ({ t: 'ship', o, l: r.n(4), f: 0.99 }), () => ({ t: 'cancel', o, l: r.n(4), f: r.f() }), () => ({ t: 'return', o, l: r.n(4), f: r.f() }),
      () => ({ t: 'dispute', o, f: r.f() }), () => ({ t: 'place_refund', o, f: [r.f(), r.f(), r.f()] }), () => ({ t: 'cancelOrder', o }), () => ({ t: 'pay', o, how: 'all', f: 0 }), () => ({ t: 'close', o, won: r.chance(0.5) }), () => ({ t: 'voidRefund', o, f: r.f() }),
    ])() });
    if (mix.storm && r.chance(0.6)) ops.push(r.pick<() => Op>([
      () => ({ t: 'kill', kind: r.pick(['sync', 'settle', 'settle', 'settle', 'due', 'poke', 'daily']), n: r.n(20) }), () => ({ t: 'swellFails', n: r.n(40), after: r.chance(0.5) }), () => ({ t: 'lost', o }), () => ({ t: 'down', o }),
      () => ({ t: 'low', o }), () => ({ t: 'refill', o }), () => ({ t: 'bank', o }), () => ({ t: 'bank', o }), () => ({ t: 'ready', s: r.pick([0, 1] as const), on: r.chance(0.5) }), () => ({ t: 'suspend', s: r.pick([0, 1] as const), on: r.chance(0.5) }),
    ])());
    if (r.chance(0.8)) ops.push({ t: 'wait', ms: r.pick([20_000, 20_000, 10 * MINUTE_MS, DAY_MS, 3 * DAY_MS, 9 * DAY_MS]) });
  }
  return { seed, rules, default_rate: r.pick([10, 10, 0, 12.5, 100, 33.3]), rates: [r.chance(0.3) ? r.pick([5, 0, 20]) : null, null], pay_when: r.pick(['shipped', 'shipped', 'paid']), hold: r.pick([7, 7, 0, 14]), disputes_by: r.pick(['seller', 'seller', 'store']), ops };
}

// ---- the facts of an order, as the history made them, in the smallest unit of its currency ----
interface Given { shares: Map<Party, number>; first: Map<Party, number>; gone: Map<Party, number>; refunds: string[]; placed: number }
interface FLine { p: Party; price: number; q: number; disc: number; tax: number; ships: boolean; rate: number; paidFor: { q: number; canceled: number } | null; canceled: number; returned: number; delivered: number }
interface Facts {
  id: string; cur: string; dec: number; lines: FLine[]; ship: number; shipTax: number; taxIn: boolean; shipTaxIn: boolean; rules: Rules; fee: number;
  paid: { a: number; void: boolean }[]; hand: number; refunds: { id: string; a: number; void: boolean; cause?: number }[]; credit: number; canceled: boolean; marked: boolean; gone: FLine[]; rateNow: number;
  dispute: { a: number; status: 'open' | 'won' | 'lost' } | null;
  decisions: Given[]; // what the store answered, and what of it still counts
  auto: Given; // what was given back without asking
  goneSeen: Map<Party, number>; // at the last run
  pending: (readonly [Map<Party, number>, Map<Party, number>])[] | null;
  due: boolean; sent: Partial<Record<Party, number>>; unsure: boolean; ready: [number, Partial<Record<Party, number | null>>][]; notes: string[];
}
const sum = <T>(l: readonly T[], f: (x: T) => number) => l.reduce((n, x) => n + f(x), 0);

export interface Due { stands: number; standing: number; standingBy: Map<Party, number>; standsOf: Map<Given, Map<Party, number>>; gone: Map<Party, number>; short: number; value: number; keeps: number; extra: number; unpaid: number; toRefund: number; idle: number; parties: Party[]; customer: Map<Party, number>; before: Map<Party, number>; income: Map<Party, number> }

// What the order is worth to each party before refunds, straight from the rules
export function due(f: Facts): Due {
  const kept = (l: FLine) => (f.canceled ? 0 : l.q - l.canceled - l.returned);
  const ordered = (l: FLine) => (f.canceled ? 0 : l.q - l.canceled);
  const parties = [...new Set(f.lines.map((l) => l.p))];
  const of = (p: Party) => f.lines.filter((l) => l.p === p);
  const live = (p: Party) => of(p).some((l) => ordered(l) > 0);
  let w = new Map(parties.map((p) => [p, sum(of(p).filter((l) => l.ships), (l) => (l.paidFor || ordered(l) > 0 || f.lines.every((x) => !x.paidFor) ? l.price * l.q : 0))]));
  if (![...w.values()].some((v) => v > 0)) w = new Map(parties.map((p) => [p, of(p).some((l) => l.ships) ? 1 : 0]));
  if (![...w.values()].some((v) => v > 0)) w = new Map(parties.map((p) => [p, 1]));
  const all = sum([...w.values()], (v) => v);
  const share = (n: number, p: Party) => (f.canceled || !live(p) ? 0 : (n * w.get(p)!) / all);
  const idle = f.canceled ? 0 : sum(parties, (p) => (live(p) ? 0 : ((f.ship + (f.shipTaxIn ? 0 : f.shipTax)) * w.get(p)!) / all));
  const customer = new Map(parties.map((p) => [p, sum(of(p), (l) => kept(l) * (l.price - l.disc + (f.taxIn ? 0 : l.tax))) + share(f.ship + (f.shipTaxIn ? 0 : f.shipTax), p)]));
  const before = new Map<Party, number>();
  const income = new Map<Party, number>();
  for (const p of parties) {
    const lineBase = (l: FLine) => l.price - (f.rules.discounts_by === 'seller' ? l.disc : 0) - (f.taxIn ? l.tax : 0); // before tax
    const goods = sum(of(p), (l) => kept(l) * lineBase(l));
    const tax = f.rules.tax_to === 'seller' ? sum(of(p), (l) => kept(l) * l.tax) + (f.rules.shipping_to === 'seller' ? share(f.shipTax, p) : 0) : 0;
    const shipping = f.rules.shipping_to === 'seller' ? share(f.ship - (f.shipTaxIn ? f.shipTax : 0), p) : 0;
    const commission = sum(of(p), (l) => ((f.rules.commission_refunded ? kept(l) : ordered(l)) * lineBase(l) * l.rate) / 100);
    const fee = of(p).some((l) => l.price > 0 && (f.rules.commission_refunded ? kept(l) : ordered(l)) > 0) ? f.fee : 0;
    income.set(p, goods + tax + shipping);
    before.set(p, goods + tax + shipping - commission - fee);
  }
  const value = sum([...customer.values()], (v) => v) + idle;
  const line = (l: FLine) => l.price - l.disc + (f.taxIn ? 0 : l.tax);
  const byCard = sum(f.paid.filter((x) => !x.void), (x) => x.a);
  const paid = byCard + f.hand;
  const refunded = f.marked ? Math.max(paid, sum(f.refunds.filter((x) => !x.void), (x) => x.a)) : sum(f.refunds.filter((x) => !x.void), (x) => x.a);
  const lost = f.dispute?.status === 'lost' ? f.dispute.a : 0;
  const keeps = paid - refunded - lost;
  // what the bank gave back is given back; only when the store carries it, the sellers' part doesn't change
  const taken = refunded + (f.lostBySeller ? lost : 0);
  const short = value - (paid - taken) - Math.min(0, f.credit);
  // what of each party's items was paid for and came back, or was canceled since: that had its own refund
  const worth = (l: FLine) => line(l) * (l.paidFor ? Math.min(l.paidFor.q, Math.max(0, l.canceled - l.paidFor.canceled) + l.returned) : l.returned);
  const off = f.gone.filter((l) => l.paidFor); // taken off the order after it was paid for
  const back = sum(f.lines, worth) + sum(off, (l) => l.paidFor!.q * line(l));
  const first = [...f.lines, ...f.gone].every((l) => !l.paidFor);
  const stillPaid = sum([...f.lines, ...f.gone], (l) => (first ? (f.gone.includes(l) ? 0 : ordered(l)) : l.paidFor?.q ?? 0) * line(l)) - back;
  const theirs = Math.max(0, Math.min(back + Math.min(0, f.credit), paid - stillPaid - (f.canceled ? 0 : f.ship + (f.shipTaxIn ? 0 : f.shipTax))));
  const gone = new Map(([...new Set([...parties, ...off.map((l) => l.p)])]).map((p) => [p, sum(of(p), worth) + sum(off.filter((l) => l.p === p), (l) => l.paidFor!.q * line(l)) + (live(p) || f.canceled ? 0 : ((f.ship + (f.shipTaxIn ? 0 : f.shipTax)) * (w.get(p) ?? 0)) / all)]));
  // a share stands but for what came back of the same party after it was given, and never above their part
  let stands = 0; const standingBy = new Map<Party, number>(); const standsOf = new Map<Given, Map<Party, number>>();
  if (!f.canceled) for (const p of new Set([f.auto, ...f.decisions].flatMap((x) => [...x.shares.keys()]))) {
    let used = 0; let counts = 0;
    for (const x of [...f.decisions].reverse().concat(f.auto)) {
      const v = x.shares.get(p) ?? 0;
      const lowered = Math.max(0, (x.first.get(p) ?? 0) - v);
      const cut = Math.min(v, Math.max(0, (gone.get(p) ?? 0) - (x.gone.get(p) ?? 0) - used - lowered));
      used += lowered + cut; counts += v - cut; if (v > 0) { if (!standsOf.has(x)) standsOf.set(x, new Map()); standsOf.get(x)!.set(p, v - cut); }
    }
    standingBy.set(p, p === 'S' ? counts : Math.min(counts, customer.get(p) ?? 0)); stands += standingBy.get(p)!;
  }
  const standing = stands;
  stands = Math.min(taken, stands);
  const rest = Math.max(0, short - stands);
  const extra = Math.min(value, stands + Math.max(0, Math.min(rest, taken - stands - theirs)));
  return { value, keeps, extra, unpaid: Math.max(0, short - extra), toRefund: Math.max(0, paid - refunded - lost - value + Math.min(0, f.credit) + Math.max(stands, f.credit)), idle, parties, customer, before, income, stands, standing, standingBy, standsOf, gone, short };
}
interface Facts { lostBySeller: boolean }

// Swell keeps a line's discount and tax to four decimals and rounds only the order's totals;
// world() rounds every line. These take over from it.
export function exactTotals(o: Obj, dec: number) {
  const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
  const fix = (n: number) => Number((Math.round(Number(`${n.toFixed(6)}e${dec}`)) / 10 ** dec).toFixed(dec));
  const own = (x: Obj, name: string, get: () => number) => Object.defineProperty(x, name, { get, set() {}, enumerable: true, configurable: true });
  const watch = (i: Obj) => {
    if (Object.getOwnPropertyDescriptor(i, 'price_total')?.get) return;
    const n = () => i.quantity - i.quantity_canceled;
    own(i, 'price_total', () => r4(i.price * n())); own(i, 'discount_total', () => r4(i.discount_unit * n())); own(i, 'tax_total', () => r4(i.tax_unit * n()));
    own(i, 'return_price_total', () => r4(i.price * i.quantity_returned)); own(i, 'return_discount_total', () => r4(i.discount_unit * i.quantity_returned)); own(i, 'return_tax_total', () => r4(i.tax_unit * i.quantity_returned));
  };
  const total = (f: (i: Obj) => number) => { o.items.forEach(watch); return o.items.reduce((n: number, i: Obj) => n + f(i), 0); };
  const taxIn = o.item_tax_included === true;
  own(o, 'grand_total', () => fix(total((i) => i.price_total - i.discount_total + (taxIn ? 0 : i.tax_total)) + (o.shipment_price ?? 0) + (o.shipment_tax_included ? 0 : o.shipment_tax ?? 0)));
  own(o, 'return_total', () => fix(total((i) => i.return_price_total - i.return_discount_total + (taxIn ? 0 : i.return_tax_total)) + (o.return_credit_total ?? 0)));
  own(o, 'payment_balance', () => fix(o.payment_total - o.refund_total - o.grand_total + o.return_total));
}

// ---- playing it ----
export interface Played { w: World; facts: Facts[]; steps: string[]; h: History; early: string[] }
const major = (f: { dec: number }, n: number) => Number((n / 10 ** f.dec).toFixed(3));

export async function play(h: History, options: { finish?: boolean } = {}): Promise<Played> {
  vi.restoreAllMocks();
  // the test runner allows ten thousand timers at once, and every Stripe call starts one of six seconds
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => new AbortController().signal);
  const w = world({ settings: { stripe: { pay_when: h.pay_when, hold_days: h.hold, disputes_by: h.disputes_by }, commission: { ...h.rules, default_rate: h.default_rate } } });
  [A, B].forEach((s, i) => { if (h.rates[i as 0 | 1] !== null) w.seller(s).commission_rate = h.rates[i as 0 | 1]; });
  const facts: Facts[] = [];
  let rulesNow = h.rules; let rateNow = h.default_rate;
  const steps: string[] = [];
  const early: string[] = [];
  let armed: { kind: string; n: number } | null = null;
  let trouble = false; // something is about to go wrong: give it time to be tried again before the next step
  let failing = false;
  let after: number | null = null; // a write that works but whose answer is lost
  // `during`: at a call of a run, another run starts, or the store or the shopper does something
  let during: { n: number; op: Op | null } | null = null;
  let current = '';
  let acting = false;
  const drop = w.waiting.delete.bind(w.waiting);
  w.waiting.delete = (k: string) => { if (!acting) next = k; return drop(k); };
  let next = '';
  for (const m of ['get', 'post', 'put'] as const) {
    const real = (w.fake.swell as any)[m];
    (w.fake.swell as any)[m] = async (...a: any[]) => {
      if (during && current && !acting && --during.n < 0) {
        const { op } = during; during = null;
        const [mine, at] = [current, next];
        if (op) { acting = true; say(`  (during ${mine.split(':')[0]})`); await act(op); acting = false; }
        else {
          const other = [...w.waiting].filter(([k, t]) => t <= Date.now() + 1000 && k !== mine).map(([k]) => k)[0];
          if (other) { say(`  (during ${mine.split(':')[0]}: ${other.split(':')[0]} runs)`); acting = true; drop(other); acting = false; await w.invoke(other); }
        }
        current = mine; next = at;
      }
      return real(...a);
    };
  }
  w.killer((kind) => { current = next.startsWith(kind) || kind === 'daily' ? (kind === 'daily' ? 'daily' : next) : current; if (armed && armed.kind === kind) { const { n } = armed; armed = null; return n; } return null; });
  for (const m of ['post', 'put'] as const) {
    const real = (w.fake.swell as any)[m];
    (w.fake.swell as any)[m] = async (url: string, d: any) => { const x = await real(url, d); if (after !== null && --after < 0) { after = null; throw new Error('the answer was lost'); } return x; };
  }
  const quiet = async (work: () => Promise<unknown>) => { acting = true; try { await work(); } catch (err) { if (!/Swell answered|answer was lost/.test(JSON.stringify((err as any).body ?? '') + (err as Error).message)) throw err; } finally { acting = false; } };
  const say = (s: string) => steps.push(`${new Date().toISOString().slice(5, 16)} ${s}`);
  const lineTotal = (f: Facts, l: FLine) => l.price - l.disc + (f.taxIn ? 0 : l.tax);
  const chargeFor = (f: Facts, spec: OrderSpec, amount: number) => {
    const ch = `ch_${f.id.slice(-6)}x${w.db.payments!.length}`;
    w.charges[ch] = { amount, currency: f.cur.toLowerCase(), ...(spec.settled ? { settled: spec.settled, rate: 1 / RATE[f.cur]! } : {}) };
    return ch;
  };
  const specs: OrderSpec[] = [];
  const paidOf = (f: Facts) => sum(f.paid.filter((x) => !x.void), (x) => x.a);
  const refundedOf = (f: Facts) => sum(f.refunds.filter((x) => !x.void), (x) => x.a);
  const step = (f: { cur: string; dec: number }) => Math.round(unit(f.cur) * 10 ** f.dec);
  const whole = (f: Facts, n: number) => Math.max(0, Math.round(n / step(f)) * step(f));

  // The day each seller's items had all gone out (or the order was paid), noted as it happens
  function track() {
    for (const f of facts) {
      if (!f.due) f.due = w.order(f.id).paid === true || (w.order(f.id).grand_total === 0 && !f.canceled && f.lines.some((l) => l.q > l.canceled));
      const now: Partial<Record<Party, number | null>> = {};
      for (const p of new Set(f.lines.map((l) => l.p))) {
        const own = f.lines.filter((l) => l.p === p && l.q > l.canceled);
        const out = f.due && !f.canceled && own.length > 0 && (own.every((l) => !l.ships || l.delivered >= l.q - l.canceled) || (own.some((l) => l.delivered > 0) && holdOf(f, due(f), countsOf(f)).everything)); // refunded in full: the rest isn't to be sent
        const was = f.ready.at(-1)?.[1][p] ?? null;
        now[p] = !f.due ? null : h.pay_when === 'paid' ? was ?? Date.now() : out ? was ?? f.sent[p] ?? Date.now() : null;
      }
      f.ready.push([Date.now(), now]);
    }
  }

  // What the app has seen once it has had the time: the shares given count for as much as is still unexplained
  function seen() {
    for (const f of facts) {
      if (f.pending) [f.auto, ...f.decisions].forEach((x, i) => { if (f.pending![i]) [x.shares, x.first] = f.pending![i]!; });
      let d = due(f);
      const all = [f.auto, ...f.decisions];
      const kept = all.map((x) => [new Map(x.shares), new Map(x.first)] as const);
      // a voided refund that wasn't made again takes what was given for it along
      for (const x of all) {
        const failed = sum(f.refunds.filter((y) => y.void && x.refunds.includes(y.id)), (y) => y.a);
        const s = sum([...x.shares.values()], (v) => v);
        const on = d.standsOf.get(x) ?? new Map<Party, number>();
        const st = sum([...on.values()], (v) => v);
        const less = Math.min(st, s - Math.max(0, x.placed - failed), d.standing - Math.max(0, d.short - d.idle));
        if (failed && less > 0 && x === f.auto && [...x.first.values()].filter((v) => v > 0).length > 1) { for (const [p, v] of on) { x.shares.set(p, x.shares.get(p)! - v); x.first.set(p, x.first.get(p)! - v); } d = due(f); }
        else if (failed && less > 0) { for (const [p, v] of on) { x.shares.set(p, x.shares.get(p)! - (v * less) / st); x.first.set(p, x.first.get(p)! - (v * less) / st); } if (less < st - 1 && on.size > 1) f.unsure = true; d = due(f); }
      }
      if (d.unpaid <= f.lines.length && f.due) { const first = f.lines.every((l) => !l.paidFor); for (const l of f.lines) if (l.q > l.canceled || first) { const c = Math.min(l.canceled, l.paidFor?.canceled ?? l.canceled); l.paidFor = { canceled: c, q: Math.max(l.paidFor?.q ?? 0, l.q - c) }; } }
      f.goneSeen = due(f).gone;
      f.pending = null;
      // something still has to go back: what the shares were for isn't known yet
      if (d.toRefund > Math.max(1, f.lines.length)) f.pending = kept;
      // more than their part is worth by now doesn't count
      for (const [p, c] of d.customer) {
        let above = p === 'S' ? 0 : sum(all, (x) => d.standsOf.get(x)?.get(p) ?? 0) - c;
        for (const x of all) { const n = Math.min(above, d.standsOf.get(x)?.get(p) ?? 0); if (n > 0) { x.shares.set(p, x.shares.get(p)! - n); x.first.set(p, x.first.get(p)! - n); above -= n; } }
      }
      const left = Math.max(d.stands, d.extra - d.idle);
      let over = sum([...countsOf(f).values()], (v) => v) - left;
      // an item that came back explains what its own seller gave
      for (const p of d.gone.keys()) {
        let used = 0;
        for (const x of [...f.decisions].reverse().concat(f.auto)) {
          const v = x.shares.get(p) ?? 0;
          const lowered = Math.max(0, (x.first.get(p) ?? 0) - v);
          const cut = Math.min(v, over, Math.max(0, d.gone.get(p)! - (x.gone.get(p) ?? 0) - used - lowered));
          if (cut > 0) { x.shares.set(p, v - cut); over -= cut; }
          used += lowered + Math.max(0, cut);
        }
      }
      if (over > 1) {
        const holders = new Set(all.flatMap((x) => [...x.shares].filter(([, v]) => v > 0).map(([p]) => p)));
        if (holders.size > 1 && left > 1) { f.unsure = true; f.notes.push('who gives back less isn’t certain'); }
        const k = Math.max(0, left / (left + over));
        for (const x of all) for (const [p, v] of x.shares) x.shares.set(p, v * k);
      }
      // one party, or everything refunded: nobody is asked, and it's known all the same
      const everything = left > 0 && left >= sum([...d.customer.values()], (v) => v) - f.lines.length - 3;
      if (!f.pending && left > 0 && (d.parties.length === 1 || everything)) {
        const shares = new Map(d.parties.map((p) => [p, Math.max(0, (everything ? d.customer.get(p)! : Math.min(left, d.customer.get(p)!)) - sum(f.decisions, (x) => x.shares.get(p) ?? 0))]));
        if (everything) { let above = sum([...f.decisions], (x) => x.shares.get('S') ?? 0) - (d.customer.get('S') ?? 0) - d.idle; for (const x of [...f.decisions].reverse()) { const n = Math.min(above, x.shares.get('S') ?? 0); if (n > 0) { x.shares.set('S', x.shares.get('S')! - n); x.first.set('S', x.first.get('S')! - n); above -= n; } } }
        f.auto = { shares, first: new Map(shares), gone: new Map(d.gone), placed: sum([...shares.values()], (v) => v), refunds: f.refunds.filter((r) => !f.decisions.some((q) => q.refunds.includes(r.id))).map((r) => r.id) };
      }
    }
    if (!trouble && !early.length) for (const [n, f] of facts.entries()) early.push(...judgeOrder(w, n, f).map((b) => `${b} [after: ${steps.at(-1)}]`));
  }
  async function wait(ms: number) {
    await w.until(Date.now() + (trouble ? Math.max(ms, 10 * MINUTE_MS) : ms));
    if (!armed && !during && !w.stripe.next.length && !failing && after === null) trouble = false;
    seen();
  }

  async function step1(op: Op): Promise<void> {
    if (op.t === 'wait') { await wait(op.ms); return; }
    if (op.t === 'place') {
      const s = op.spec; const u = unit(s.cur);
      const f: Facts = { id: '', cur: s.cur, dec: DEC[s.cur]!, lines: s.lines.map((l) => ({ p: l.p, price: l.price * step({ cur: s.cur, dec: DEC[s.cur]! } as Facts), q: l.q, disc: l.disc * step({ cur: s.cur, dec: DEC[s.cur]! } as Facts), tax: l.tax * step({ cur: s.cur, dec: DEC[s.cur]! } as Facts), ships: !l.digital, rate: l.p === 'S' ? 0 : h.rates[l.p === 'A' ? 0 : 1] ?? rateNow, paidFor: null, canceled: 0, returned: 0, delivered: 0 })),
        ship: 0, shipTax: 0, taxIn: s.taxIn, shipTaxIn: s.shipTaxIn, rules: rulesNow, fee: 0, paid: [], hand: 0, refunds: [], credit: 0, canceled: false, marked: false, gone: [], rateNow: 0, dispute: null, decisions: [], auto: { shares: new Map(), first: new Map(), gone: new Map(), refunds: [], placed: 0 }, goneSeen: new Map(), pending: null, due: false, sent: {}, unsure: false, ready: [], notes: [], lostBySeller: h.disputes_by === 'seller' };
      f.ship = s.ship * step(f); f.shipTax = Math.min(s.shipTax, s.ship) * step(f);
      f.fee = Math.round(rulesNow.fixed_fee * RATE[s.cur]! * 10 ** f.dec);
      const goods = sum(f.lines, (l) => l.price * l.q);
      const off = s.coupon ? Math.min(s.coupon * step(f), goods) : 0;
      const small = 10 ** (4 - f.dec); // four decimals of the currency, in its smallest unit
      for (const l of f.lines) {
        if (s.coupon && goods > 0 && !s.taxRate) l.tax = 0;
        if (s.coupon && goods > 0) l.disc = Math.round(((off * l.price) / goods) * small) / small;
        if (s.taxRate) l.tax = Math.round((s.taxIn ? (l.price - l.disc) * (1 - 1 / (1 + s.taxRate / 100)) : ((l.price - l.disc) * s.taxRate) / 100) * small) / small;
      }
      f.id = w.place(s.lines.map((l, i) => ({ product: PRODUCT[l.p], price: r2(l.price * u), quantity: l.q, discount: Number((f.lines[i]!.disc / 10 ** f.dec).toFixed(6)), tax: Number((f.lines[i]!.tax / 10 ** f.dec).toFixed(6)), delivery: l.digital ? null : 'shipment' })), { currency: s.cur, currency_rate: RATE[s.cur], item_tax_included: s.taxIn, shipment_price: major(f, f.ship), shipment_tax: major(f, f.shipTax), shipment_tax_included: s.shipTaxIn }, false);
      exactTotals(w.order(f.id), f.dec); w.cancel(f.id, 0, 0);
      facts.push(f); specs.push(s);
      say(`order ${facts.length - 1} placed: ${s.lines.map((l) => `${l.p} ${l.q}×${r2(l.price * u)}${l.disc ? ` -${r2(l.disc * u)}` : ''}${l.tax ? ` tax ${r2(l.tax * u)}` : ''}${l.digital ? ' digital' : ''}`).join(', ')}; shipping ${major(f, f.ship)}${f.shipTax ? ` tax ${major(f, f.shipTax)}${s.shipTaxIn ? ' inside' : ''}` : ''}; ${s.cur}${s.settled ? ' settled in usd' : ''}${s.taxIn ? ', tax inside' : ''}${s.coupon ? `; coupon of ${major(f, off)}` : ''}${s.taxRate ? `; tax ${s.taxRate}%` : ''}; total ${w.order(f.id).grand_total}`);
      return;
    }
    if (op.t === 'during') { during = { n: op.n, op: op.op }; trouble = true; say(`at call ${op.n + 1} of what runs next, ${op.op ? `someone does: ${op.op.t}` : 'another run starts'}`); return; }
    if (op.t === 'stripeSays') { w.stripe.next.push({ status: op.status, code: op.status === 429 ? 'rate_limit' : 'something', message: `Stripe says ${op.status}` }); trouble = true; say(`Stripe’s next answer is ${op.status}`); return; }
    if (op.t === 'newRules') { await wait(20_000); rulesNow = op.rules; rateNow = op.rate; w.fake.setSettings({ stripe: { stripe_key: 'rk_test_12345678', pay_when: h.pay_when, hold_days: h.hold, disputes_by: h.disputes_by }, commission: { ...op.rules, default_rate: op.rate }, sellers: {} }); say(`the store changes its rules: ${JSON.stringify(op.rules)}, ${op.rate}%`); return; }
    if (op.t === 'kill') { armed = { kind: op.kind, n: op.n }; trouble = true; say(`next ${op.kind} run dies after ${op.n} calls`); return; }
    if (op.t === 'swellFails') { trouble = true; if (op.after) after = op.n; else { let n = op.n; failing = true; w.failOnce(() => { if (--n < 0) { failing = false; return true; } return false; }); } say(`Swell call ${op.n + 1} from now ${op.after ? 'works but its answer is lost (writes only)' : 'fails'}`); return; }
    if (op.t === 'ready') { const s = w.seller(op.s ? B : A); if (s.stripe.ready === op.on) return; s.stripe.ready = op.on; if (op.on) s.settle_at = new Date().toISOString(); say(`seller ${'AB'[op.s]} ${op.on ? 'ready' : 'not ready'}`); return; }
    if (op.t === 'suspend') { const s = w.seller(op.s ? B : A); if ((s.status === 'suspended') === op.on) return; s.status = op.on ? 'suspended' : 'active'; if (!op.on) s.settle_at = new Date().toISOString(); say(`seller ${'AB'[op.s]} ${op.on ? 'suspended' : 'open again'}`); return; }
    if (op.t === 'bank') { for (const a of Object.keys(w.stripe.accounts)) w.stripe.accounts[a] = 0; say('Stripe pays the sellers’ banks'); return; }
    if (op.t === 'low') { w.stripe.balance = 0; say('the store’s Stripe balance is empty'); return; }
    if (op.t === 'refill') { w.stripe.balance = 10_000_000; say('and filled'); return; }
    if (op.t === 'lost' || op.t === 'down') { w.stripe.next.push(op.t); trouble = true; say(op.t === 'lost' ? 'Stripe’s next answer is lost' : 'Stripe is down for one call'); return; }

    if (!('o' in op)) return;
    const f = facts[op.o]; const spec = specs[op.o];
    if (!f || !spec) return;
    const o = w.order(f.id);
    const d = due(f);
    if (op.t === 'pay') {
      if (f.marked) return;
      const owes = Math.round(sum(f.lines, (l) => (l.q - l.canceled) * lineTotal(f, l)) + f.ship + (f.shipTaxIn ? 0 : f.shipTax)) - paidOf(f) - f.hand;
      const left = Math.min(Math.round(d.unpaid), Math.max(0, owes)) <= 0 && !f.hand ? Math.round(d.unpaid) : f.hand || f.refunds.length || f.lines.some((l) => l.canceled || l.returned) ? Math.round(d.unpaid) : owes;
      if (f.canceled || left <= 0) return;
      if (op.how === 'hand') {
        if (o.payment_marked) return;
        f.hand += left; o.payment_marked = true; w.cancel(f.id, 0, 0); say(`order ${op.o}: marked as paid by hand (${major(f, left)})`); return;
      }
      const a = op.how === 'part' ? Math.max(step(f), whole(f, left * op.f)) : left;
      w.pay(f.id, major(f, a), op.how === 'paypal' ? `PP-${w.db.payments!.length}` : chargeFor(f, spec, a));
      f.paid.push({ a, void: false }); say(`order ${op.o}: paid ${major(f, a)}${op.how === 'paypal' ? ' by PayPal' : ''}`); return;
    }
    if (op.t === 'voidPay') { if (!paidOf(f) || f.refunds.length || f.dispute || f.canceled) return; w.void(f.id); f.paid.forEach((x) => { x.void = true; }); say(`order ${op.o}: payment voided`); return; }
    if (op.t === 'refund') {
      const most = paidOf(f) - refundedOf(f) - (f.dispute && f.dispute.status !== 'won' ? f.dispute.a : 0);
      const a = Math.min(most, op.how === 'all' ? most : op.how === 'owed' ? whole(f, d.toRefund) : Math.max(step(f), whole(f, most * op.f)));
      if (a <= 0) return;
      const id = w.refund(f.id, major(f, a)); f.refunds.push({ id, a, void: false }); say(`order ${op.o}: refunded ${major(f, a)}`); return;
    }
    if (op.t === 'voidRefund') { const l = f.refunds.filter((x) => !x.void); const x = l[Math.floor(op.f * l.length)]; if (!x) return; w.voidRefund(x.id); x.void = true; say(`order ${op.o}: refund of ${major(f, x.a)} failed (voided)`); return; }
    if (op.t === 'cancelOrder') { if (f.canceled || f.lines.some((l) => l.delivered)) return; w.cancelOrder(f.id); f.canceled = true; say(`order ${op.o}: canceled`); return; }
    if (op.t === 'dispute') {
      const most = paidOf(f) - refundedOf(f);
      if (f.dispute || most <= 0 || f.canceled || f.marked) return;
      const l = f.lines[Math.floor(op.f * f.lines.length)]!;
      const a = op.f < 0.5 ? most : Math.min(most, whole(f, lineTotal(f, l) * l.q));
      if (a <= 0) return;
      w.dispute(f.id, 'open', major(f, a)); f.dispute = { a, status: 'open' }; say(`order ${op.o}: dispute of ${major(f, a)} opened`); return;
    }
    if (op.t === 'close') { if (f.dispute?.status !== 'open') return; f.dispute.status = op.won ? 'won' : 'lost'; w.dispute(f.id, f.dispute.status); say(`order ${op.o}: dispute ${f.dispute.status}`); return; }
    if (op.t === 'place_refund') { placeRefund(op.o, op.f); return; }
    if (op.t === 'refundMarked') { if (!f.due || o.refund_marked || f.dispute) return; o.refund_marked = true; w.cancel(f.id, 0, 0); f.marked = true; say(`order ${op.o}: marked as refunded by hand`); return; }
    if (f.canceled) return;
    if (op.t === 'add') {
      // an order of the store's own items gets its rules with the first seller's
      if (op.line.p !== 'S' && f.lines.every((l) => l.p === 'S') && !f.gone.some((l) => l.p !== 'S')) { f.rules = rulesNow; f.fee = Math.round(rulesNow.fixed_fee * RATE[f.cur]! * 10 ** f.dec); }
      const l = op.line; w.add(f.id, { product: PRODUCT[l.p], price: r2(l.price * unit(f.cur)), quantity: l.q }); o.items.at(-1).id = `${f.id}-n${steps.length}`;
      if (l.p !== 'S' && f.refunds.length && f.lines.every((x) => x.p === 'S')) f.unsure = true; // nobody was told of a refund of the store's own order
      f.lines.push({ p: l.p, price: l.price * step(f), q: l.q, disc: 0, tax: 0, ships: true, rate: l.p === 'S' ? 0 : h.rates[l.p === 'A' ? 0 : 1] ?? rateNow, paidFor: null, canceled: 0, returned: 0, delivered: 0 });
      say(`order ${op.o}: item added, ${l.p} ${l.q}×${r2(l.price * unit(f.cur))}`); return;
    }
    if (!('l' in op)) return;
    const n = op.l % f.lines.length; const l = f.lines[n]!;
    const many = (left: number) => (left <= 0 ? 0 : 1 + Math.floor(op.f * left));
    if (op.t === 'ship') {
      const part = l.p === 'S' ? null : w.db[SO]!.find((s) => s.order_id === f.id && s.seller_id === ID[l.p]);
      if (!f.due || !l.ships || (l.p !== 'S' && (!part || part.status === 'canceled'))) return;
      const k = many(l.q - l.canceled - l.delivered); if (!k) return;
      w.ship(f.id, n, k); l.delivered += k; f.sent[l.p] = Date.now(); say(`order ${op.o}: ${l.p} ships ${k} of line ${n}`); return;
    }
    if (op.t === 'sellerShips' || op.t === 'sellerCancels') {
      if (l.p === 'S' || !f.due) return;
      const so = partOf(w, f, l.p); if (!so) return;
      const k = many(l.q - l.canceled - l.delivered - (op.t === 'sellerCancels' ? l.returned : 0)); if (!k || (op.t === 'sellerShips' && !l.ships)) return;
      const api = functionsApi(w.fake.swell); const who = w.seller(ID[l.p]!); const item = o.items[n]!.id;
      let ok = false;
      await quiet(async () => { const x: any = op.t === 'sellerShips' ? await shipOrder(api, who, so.id, { key: `key-${steps.length}-${n}-${k}-x`, items: [{ item_id: item, quantity: k }] }) : await cancelItems(api, who, so.id, { reason: 'Sold out', items: [{ item_id: item, quantity: k }] }); ok = x.ok === true; });
      if (!ok && op.t === 'sellerCancels' && o.items[n].quantity_canceled === l.canceled + k) ok = true;
      if (!ok) return;
      if (op.t === 'sellerShips') { w.db.shipments!.pop(); w.ship(f.id, n, k); l.delivered += k; f.sent[l.p] = Date.now(); say(`order ${op.o}: ${l.p} ships ${k} of line ${n} from the seller area`); }
      else { w.cancel(f.id, n, 0); l.canceled += k; say(`order ${op.o}: ${l.p} cancels ${k} of line ${n} in the seller area`); }
      return;
    }
    if (op.t === 'unship') { const k = many(l.delivered - l.returned); if (!k || !f.due) return; o.items[n].quantity_delivered -= k; l.delivered -= k; w.waiting.set(`poke:${f.id}:u${steps.length}`, Date.now()); say(`order ${op.o}: shipment of ${k} of line ${n} (${l.p}) deleted`); return; }
    if (op.t === 'unreturn') { const k = many(l.returned); if (!k) return; w.giveBack(f.id, n, -k); l.returned -= k; say(`order ${op.o}: return of ${k} of line ${n} (${l.p}) undone`); return; }
    if (op.t === 'uncancel') { const k = many(l.canceled); if (!k) return; w.cancel(f.id, n, -k); l.canceled -= k; say(`order ${op.o}: ${k} of line ${n} (${l.p}) no longer canceled`); return; }
    if (op.t === 'more') { const k = 1 + Math.floor(op.f * 2); o.items[n].quantity += k; w.cancel(f.id, n, 0); l.q += k; say(`order ${op.o}: ${k} more of line ${n} (${l.p})`); return; }
    if (op.t === 'remove') { if (f.lines.length < 2 || l.delivered || f.decisions.length) return; o.items.splice(n, 1); w.cancel(f.id, 0, 0); f.lines.splice(n, 1); f.gone.push(l); say(`order ${op.o}: line ${n} (${l.p}) taken off the order`); return; }
    if (op.t === 'cancel') { const k = many(l.q - l.canceled - l.delivered - l.returned); if (!k) return; w.cancel(f.id, n, k); l.canceled += k; say(`order ${op.o}: ${k} of line ${n} (${l.p}) canceled`); return; }
    if (op.t === 'return') {
      if (!f.due) return;
      const k = many((l.ships ? l.delivered : l.q - l.canceled) - l.returned); if (!k) return;
      const worth = k * lineTotal(f, l);
      const credit = op.credit ? Math.max(-whole(f, worth), op.credit * step(f)) : 0;
      w.giveBack(f.id, n, k, major(f, credit)); l.returned += k; f.credit += credit; say(`order ${op.o}: ${k} of line ${n} (${l.p}) returned${credit ? `, credit ${major(f, credit)}` : ''}`);
    }
  }

  // The store divides an open refund, within what the dashboard lets it (functions/lib/admin.ts, placeRefund)
  function placeRefund(n: number, x: [number, number, number]): boolean {
    const f = facts[n]!;
    const open = w.db[RD]!.find((q) => q.order_id === f.id && q.status === 'open');
    if (!open) return false;
    const amount = Math.round(open.amount * 10 ** f.dec);
    const had = (s: string) => sum(w.db[RD]!.filter((q) => q.order_id === f.id && q.status === 'placed'), (q) => sum((q.shares as Obj[]).filter((y) => y.seller_id === s), (y) => Math.round(y.amount * 10 ** f.dec))) + Math.round((w.order(f.id).$app?.seller_desk?.refund_shares?.[s]?.amount ?? 0) * 10 ** f.dec);
    const parts = w.db[SO]!.filter((s) => s.order_id === f.id);
    let left = amount;
    const shares: Obj[] = [];
    const mine = new Map<Party, number>();
    const take = (p: Party, a: number) => { if (a > 0) { shares.push({ seller_id: ID[p], amount: Number((a / 10 ** f.dec).toFixed(f.dec)) }); mine.set(p, a); left -= a; } };
    const max = (p: Party) => { const s = parts.find((q) => q.seller_id === ID[p]); return s ? Math.max(0, Math.round(s.amounts.customer_total * 10 ** f.dec) - had(s.seller_id)) : 0; };
    const sellers = (['A', 'B'] as const).filter((p) => parts.some((q) => q.seller_id === ID[p]));
    const order = x[2] < 0.5 ? sellers : [...sellers].reverse();
    order.forEach((p, i) => take(p, Math.min(left, max(p), x[2] > 0.8 || x[2] < 0.2 ? left : Math.round(left * x[i]!))));
    if (left > 0) {
      const hasStore = f.lines.some((l) => l.p === 'S');
      if (!hasStore) for (const p of order) { const more = Math.min(left, max(p) - (mine.get(p) ?? 0)); if (more > 0) { const s = shares.find((y) => y.seller_id === ID[p]); if (s) { s.amount = Number((((mine.get(p) ?? 0) + more) / 10 ** f.dec).toFixed(f.dec)); mine.set(p, mine.get(p)! + more); left -= more; } else take(p, more); } }
      take('S', left);
    }
    w.placed(f.id, shares);
    f.decisions.push({ shares: mine, first: new Map(mine), gone: new Map(f.goneSeen), placed: amount, refunds: f.refunds.filter((r) => !f.decisions.some((q) => q.refunds.includes(r.id))).map((r) => r.id) });
    say(`order ${n}: refund of ${open.amount} divided ${[...mine].map(([p, a]) => `${p} ${major(f, a)}`).join(', ')}`);
    return true;
  }

  const act = async (op: Op) => { await step1(op); if (op.t !== 'wait') track(); };
  for (const op of h.ops) { vi.setSystemTime(Date.now() + 1000); await act(op); if (h.calm && op.t !== 'wait') await wait(30_000); }
  if (options.finish !== false) {
    await wait(20 * MINUTE_MS);
    armed = null; during = null; after = null; failing = false; w.failOnce(() => false); w.stripe.next.length = 0;
    w.stripe.balance = 1_000_000_000;
    [A, B].forEach((s) => Object.assign(w.seller(s), { status: 'active', settle_at: new Date().toISOString(), stripe: { ...w.seller(s).stripe, ready: true } }));
    say('all is well again; the rest is finished');
    await wait(DAY_MS + 20 * MINUTE_MS);
    const r = rng(h.seed + 7);
    for (let round = 0; round < 6; round++) {
      let did = false;
      const before = steps.length;
      for (let i = 0; i < facts.length; i++) {
        const f = facts[i]!;
        await act({ t: 'close', o: i, won: r.chance(0.5) }); await wait(20_000);
        if (f.due) { await act({ t: 'pay', o: i, how: 'all', f: 0 }); await wait(20_000); }
        did = placeRefund(i, [r.f(), r.f(), r.f()]) || did; await wait(20_000);
        for (let l = 0; l < f.lines.length; l++) { await act({ t: 'ship', o: i, l, f: 0.999 }); await wait(20_000); }
      }
      if (steps.length === before && !did) break;
    }
    say('40 days pass');
    await wait(40 * DAY_MS);
  }
  return { w, facts, steps, h, early };
}

// ---- judging it ----
const partOf = (w: World, f: Facts, q: Party) => w.db[SO]!.find((x) => x.order_id === f.id && x.seller_id === ID[q]);
function holdOf(f: Facts, d: Due, counts: Map<Party, number>) {
  const shared = Math.max(Math.min(d.stands, d.value), d.extra - d.idle);
  const tol = f.lines.length + 3;
  const near = f.dec === 3 ? 60 : 20;
  const everything = shared >= sum([...d.customer.values()], (v) => v) - tol;
  const capped = sum(d.parties, (p) => Math.max(0, (counts.get(p) ?? 0) - d.customer.get(p)!));
  const placed = sum([...counts], ([p, v]) => (p === 'S' ? v : Math.min(v, d.customer.get(p) ?? 0)));
  const hold = f.dispute?.status === 'open' ? 'dispute' : d.unpaid > tol ? 'order_unpaid' : d.parties.length > 1 && !everything && shared - placed > 2 && shared > tol ? 'refund_to_place' : null;
  return { shared, everything, hold, capped, close: Math.abs(d.unpaid - tol) < near || Math.abs(shared - tol) < near || (shared - placed > 0 && shared - placed < near) || Math.abs(shared - sum([...d.customer.values()], (v) => v)) < 2 * tol + near };
}
function countsOf(f: Facts) { const c = new Map<Party, number>(); for (const x of [f.auto, ...f.decisions]) for (const [q, v] of x.shares) c.set(q, (c.get(q) ?? 0) + v); return c; }

// The order's side: is it divided as the rules say, and is what the store has to do right?
function judgeOrder(w: World, n: number, f: Facts): string[] {
  const bad: string[] = [];
  const o = w.order(f.id);
  const parts = w.db[SO]!.filter((s) => s.order_id === f.id);
  const minor = (v: unknown) => Math.round((typeof v === 'number' ? v : 0) * 10 ** f.dec);
  if (!f.due) return parts.length ? [`order ${n}: divided before it was paid`] : [];
  const d = due(f);
  const tol = f.lines.length + 3;
  const app = o.$app?.seller_desk ?? {};
  const sellers = d.parties.filter((q) => q !== 'S');
  if (!sellers.length && f.gone.length) return parts.some((s) => s.amounts.net !== 0) ? [`order ${n}: its last seller’s item was taken off, and they are still due something`] : [];
  if (!sellers.length) return parts.length ? [`order ${n}: the store’s own order was divided`] : [];
  if (app.split !== true) return !f.canceled && (d.unpaid <= tol || o.paid === true) && f.lines.some((l) => l.p !== 'S' && l.q > l.canceled) ? [`order ${n}: never divided`] : [];
  if (!f.unsure && !(f.credit > 0 && d.stands > 0) && Math.abs(minor(app.to_refund) - d.toRefund) > tol + 1) bad.push(`order ${n}: to_refund ${minor(app.to_refund)}, should be ${d.toRefund.toFixed(1)}`);
  const counts = countsOf(f);
  const { shared, everything, hold, close } = holdOf(f, d, counts);
  let nets = 0;
  for (const q of sellers) {
    const s = partOf(w, f, q);
    if (!s) { bad.push(`order ${n}: no part for ${q}`); continue; }
    const c = d.customer.get(q)!;
    const back = shared <= 0 ? 0 : d.parties.length === 1 ? Math.min(shared, c) : everything ? c : Math.min(c, counts.get(q) ?? 0);
    const base = f.rules.commission_refunded ? d.before.get(q)! : d.income.get(q)!;
    const net = d.before.get(q)! - (everything && shared > 0 ? base : c > 0 ? (base * back) / c : 0);
    nets += minor(s.amounts.net);
    if (!close && !(f.unsure && [s.order_hold ?? null, hold].includes('refund_to_place')) && (s.order_hold ?? null) !== hold) bad.push(`order ${n} ${q}: hold ${s.order_hold ?? null}, should be ${hold}`);
    // a few units a refund share can be off by, more when a seller gets more than the shopper paid (a discount the store pays for)
    const slack = tol + (c > 0 && back > 0 ? (4 * Math.abs(base)) / c : 0);
    if (!f.unsure && !(hold === 'order_unpaid' && f.credit < 0) && !(close && back !== 0) && Math.abs(minor(s.amounts.net) - net) > slack) bad.push(`order ${n} ${q}: net ${minor(s.amounts.net)}, should be ${net.toFixed(1)} (gives back ${back.toFixed(1)} of ${c.toFixed(1)}; app: refunds ${minor(s.amounts.refunds)})`);
  }
  // together never more than the shopper's money, and what the store pays of the discounts
  const gives = f.rules.discounts_by === 'store' ? sum(f.lines, (l) => (f.canceled ? 0 : l.q - l.canceled - l.returned) * l.disc) : 0;
  const keeps = f.lostBySeller || f.dispute?.status !== 'lost' ? d.keeps : d.keeps + f.dispute!.a;
  const offered = Math.max(0, (counts.get('S') ?? 0) - (d.customer.get('S') ?? 0)); // the store said it gives more than its own part
  if (!parts.some((s) => s.order_hold) && nets > Math.max(0, keeps) + gives + offered + tol + 1) bad.push(`order ${n}: sellers are due ${nets}, the shopper’s money left is ${keeps}${gives ? ` and the store’s discounts ${gives}` : ''}`);
  return bad;
}

export function judge(p: Played): string[] {
  const { w, facts } = p;
  const bad: string[] = [...p.early];
  const moves = w.db[TR]!;
  for (const [n, f] of facts.entries()) {
    const parts = w.db[SO]!.filter((s) => s.order_id === f.id);
    const minor = (v: unknown) => Math.round((typeof v === 'number' ? v : 0) * 10 ** f.dec);
    bad.push(...judgeOrder(w, n, f));
    const small = f.dec === 3 ? 20 : 0; // Stripe takes dinars in tens of fils
    for (const s of parts) {
      const q = s.seller_id === A ? 'A' : 'B';
      const held = sum(moves.filter((m) => m.status === 'done' && m.seller_order_id === s.id), (m) => minor(m.amount)) - sum(moves.filter((m) => m.status === 'done' && m.kind === 'offset' && m.offset_order_id === s.id), (m) => minor(m.amount));
      if (held !== minor(s.transferred)) bad.push(`order ${n} ${q}: transferred says ${minor(s.transferred)}, the movements ${held}`);
      const target = minor(s.amounts.net);
      if (s.order_hold) { if (held > target && !s.owed) bad.push(`order ${n} ${q}: holds ${held}, due ${target}, on hold and nothing owed`); continue; }
      const out = f.ready.at(-1)![1][q];
      if (target > 0 && !out) { if (held > 0) bad.push(`order ${n} ${q}: paid ${held} before it all shipped`); continue; }
      if (Math.abs(held - minor(s.owed) - target) > small) bad.push(`order ${n} ${q}: has ${held}, owes ${minor(s.owed)}, due ${target} (${s.status}, ${s.pay_status}, ${s.hold_reason ?? ''}, payable ${s.payable_at}, ${s.settle_error ?? ''})`);
      if (s.needs_settle || s.claimed_at || s.retry_at) bad.push(`order ${n} ${q}: still to settle (${JSON.stringify({ needs: s.needs_settle, claimed: s.claimed_at, retry: s.retry_at, error: s.settle_error })})`);
      if (s.pay_status !== (held > target ? 'owes' : target > 0 ? 'paid' : 'none')) bad.push(`order ${n} ${q}: pay_status ${s.pay_status} with ${held} of ${target}`);
      // paid too early
      for (const m of moves.filter((x) => x.seller_order_id === s.id && x.kind === 'transfer' && x.status === 'done')) {
        const t = Date.parse(m.date_created);
        const since = [...f.ready].reverse().find(([x]) => x <= t)?.[1][q] ?? null;
        const until = moves.slice(0, moves.indexOf(m) + 1).filter((x) => x.status === 'done');
        const then = sum(until.filter((x) => x.seller_order_id === s.id), (x) => minor(x.amount)) - sum(until.filter((x) => x.offset_order_id === s.id), (x) => minor(x.amount));
        const justBefore = [...f.ready].reverse().find(([x]) => x <= t - MINUTE_MS)?.[1][q] ?? null; // something that happened while it was sent
        if (then > 0 && [since, justBefore].every((x) => x === null || t < x + p.h.hold * DAY_MS - MINUTE_MS)) bad.push(`order ${n} ${q}: ${m.amount} sent at ${m.date_created}, ready ${since && new Date(since).toISOString()} + ${p.h.hold} days`);
      }
    }
  }
  // Stripe and the records say the same
  const st = w.stripe;
  for (const m of moves.filter((x) => x.status === 'pending')) bad.push(`movement ${m.key} is still pending`);
  const done = moves.filter((m) => m.status === 'done' && m.kind !== 'offset');
  for (const s of [A, B]) {
    const recorded = sum(done.filter((m) => m.seller_id === s), (m) => (m.kind === 'reversal' ? -m.stripe_amount : m.stripe_amount));
    if (recorded !== w.got(ACCOUNT[s]!)) bad.push(`${ACCOUNT[s]}: Stripe sent ${w.got(ACCOUNT[s]!)}, the records say ${recorded}`);
  }
  if (new Set(st.transfers.map((t) => t.metadata?.swell_key)).size !== st.transfers.length) bad.push('one movement sent twice');
  if (st.transfers.length !== done.filter((m) => m.kind === 'transfer').length) bad.push('a transfer nobody wrote down');
  return bad;
}

// ---- making a failure small ----
export const kindOf = (bad: string[]) => (bad[0] ?? '').replace(/order \d+/g, 'order').replace(/ [AB]:/, ':').replace(/-?\d+(\.\d+)?/g, '#').replace(/[([].*/, '').slice(0, 70);
export async function check(h: History): Promise<string[]> {
  try { return judge(await play(h)); } catch (err) { return [`threw: ${(err as Error).stack?.slice(0, 600)}`]; }
}
export async function shrink(h: History, kind: string): Promise<History> {
  const fails = async (x: History) => (await check(x)).some((b) => kindOf([b]) === kind);
  let best = h;
  const attempt = async (x: History) => { if (await fails(x)) { best = x; return true; } return false; };
  for (let round = 0; round < 3; round++) {
    const size = JSON.stringify(best).length;
    for (let k = Math.ceil(best.ops.length / 2); k >= 1; k = Math.floor(k / 2)) for (let i = best.ops.length - k; i >= 1; i -= k) if (i < best.ops.length) await attempt({ ...best, ops: [...best.ops.slice(0, i), ...best.ops.slice(i + k)] });
    const D: [string, unknown][] = [['fixed_fee', 0], ['commission_refunded', true], ['tax_to', 'store'], ['shipping_to', 'seller'], ['discounts_by', 'store']];
    for (const [k, v] of D) if ((best.rules as any)[k] !== v) await attempt({ ...best, rules: { ...best.rules, [k]: v } });
    for (const x of [{ default_rate: 10 }, { default_rate: 0 }, { rates: [null, null] as [null, null] }, { pay_when: 'shipped' as const }, { hold: 7 }, { disputes_by: 'seller' as const }]) if (JSON.stringify({ ...best, ...x }) !== JSON.stringify(best)) await attempt({ ...best, ...x });
    for (let i = 0; i < best.ops.length; i++) {
      const op = best.ops[i]!;
      const set = (x: Op) => ({ ...best, ops: best.ops.map((y, j) => (j === i ? x : y)) });
      if (op.t === 'place') {
        for (let l = op.spec.lines.length - 1; l >= 0 && (best.ops[i] as any).spec.lines.length > 1; l--) { const s = (best.ops[i] as any).spec as OrderSpec; await attempt(set({ t: 'place', spec: { ...s, lines: s.lines.filter((_, j) => j !== l) } })); }
        for (const x of [{ ship: 0, shipTax: 0 }, { shipTax: 0 }, { taxIn: false }, { shipTaxIn: false }, { cur: 'USD', settled: null }, { settled: null }, { coupon: undefined }, { taxRate: undefined }, { coupon: 1000 }, { ship: 1000 }]) { const s = (best.ops[i] as any).spec as OrderSpec; if (JSON.stringify({ ...s, ...x }) !== JSON.stringify(s)) await attempt(set({ t: 'place', spec: { ...s, ...x } })); }
        for (let l = 0; l < (best.ops[i] as any).spec.lines.length; l++) for (const x of [{ q: 1 }, { disc: 0 }, { tax: 0 }, { digital: false }, { price: 10000 }, { price: 6000 }, { price: 4000 }]) {
          const s = (best.ops[i] as any).spec as OrderSpec; const line = s.lines[l]!; if (JSON.stringify({ ...line, ...x }) === JSON.stringify(line) || ('price' in x && [10000, 6000, 4000].includes(line.price)) || ('price' in x && (line.disc > x.price! || line.tax > x.price!))) continue;
          await attempt(set({ t: 'place', spec: { ...s, lines: s.lines.map((y, j) => (j === l ? { ...y, ...x } : y)) } }));
        }
      }
      if (op.t === 'wait' && op.ms !== 20_000) await attempt(set({ t: 'wait', ms: 20_000 }));
      if ('credit' in op && op.credit) await attempt(set({ ...op, credit: 0 }));
      if ('f' in op && typeof op.f === 'number' && op.f !== 0.5) await attempt(set({ ...op, f: 0.5 } as Op));
    }
    if (JSON.stringify(best).length === size) break;
  }
  return best;
}
export async function report(h: History): Promise<string> {
  const p = await play(h);
  const { ops, ...rest } = h;
  return [`${JSON.stringify(rest)}`, ...p.steps, ...judge(p).map((b) => `  ✗ ${b}`), ...p.facts.flatMap((f, i) => (f.notes.length ? [`  (order ${i}: ${f.notes.join('; ')})`] : []))].join('\n');
}

// Plays `n` histories; one line per kind of failure, with the seeds
export async function batch(from: number, n: number, mix: Mix = {}, options: { skip?: RegExp; ms?: number; shrinkBest?: boolean; calm?: boolean } = {}): Promise<string> {
  const real = performance.now();
  const kinds = new Map<string, number[]>();
  let i = 0;
  for (; i < n; i++) {
    const bad = (await check({ ...generate(from + i, mix), calm: options.calm })).filter((b) => !options.skip?.test(b));
    if (bad.length) { const k = kindOf(bad); kinds.set(k, [...(kinds.get(k) ?? []), from + i]); }
  }
  void real;
  return `${i} histories, ${[...kinds.values()].reduce((x, y) => x + y.length, 0)} fail\n` + [...kinds].sort((a, b) => b[1].length - a[1].length).map(([k, s]) => `${s.length} × ${k}: ${s.slice(0, 8).join(' ')}`).join('\n');
}
