// What each seller in an order is due, worked out from the order as it stands (docs/design.md, "What a seller is due").
// Pure: no Swell, no Stripe, no clock. Every rule about who gets what is in this file and tested in test/unit/split.test.ts.
//
// All amounts here are whole minor units of the order's currency.
import { allocate, percentOf, portion, toMinor } from './money';
import { isObj, num, type Obj } from './util';

export interface SplitRules {
  fixed_fee: number; // major units, in the order's currency
  commission_refunded: boolean; // false: the store keeps its commission on returned and refunded items
  tax_to: 'store' | 'seller';
  shipping_to: 'store' | 'seller';
  discounts_by: 'store' | 'seller';
}

// Who sold an order item and at what commission: frozen on the seller's order at purchase
export interface Owner { seller_id: string; rate: number }

export interface Amounts {
  items: number;
  discounts: number; // what the seller pays of the discounts, positive
  shipping: number;
  tax: number;
  commission: number;
  fee: number;
  refunds: number; // refunds beyond the kept quantities, positive
  commission_back: number; // the store's commission and fee given back with those refunds, positive
  net: number;
  customer_total: number; // what the shopper paid for this seller's part, before extra refunds
}

export type ShipState = 'to_ship' | 'part_shipped' | 'shipped' | 'canceled';

export interface SellerPart {
  seller_id: string;
  item_ids: string[];
  amounts: Amounts;
  ship: ShipState;
  ships: boolean; // false: nothing of theirs is posted (digital items)
}

export interface OrderSplit {
  currency: string;
  sellers: SellerPart[];
  store_total: number; // the shopper's money for the store's own items, and shipping nobody earned
  extra_refund: number; // refunded beyond the kept quantities
  to_place: number; // the part of it the store has to place
  unpaid: number; // what the shopper still owes on the order
  to_refund: number; // paid for items since canceled or returned, and not given back yet
  placed: Placed[]; // what still counts of the shares given: a later return, or a voided refund, explains part of them
  gone: Map<string | null, number>; // the worth of each party's items that came back or were canceled after they were paid for
  paid_for: PaidFor;
}

// A share of an extra refund: seller_id null is the store's own. `of` is the store's answer it belongs to; without one it
// was given without asking, because one party carried all of it.
export interface Placed {
  seller_id: string | null;
  amount: number; // what still counts
  of?: string;
  placed?: number; // what was given at first
  dropped?: number; // the part of that whose refund failed, or that was more than their part is worth by now
  gone?: number; // the worth of their items that had come back or been canceled by then: those had their own refund
}

// The items the shopper has paid for, as they were then. An item canceled before that never had anything to refund, and
// one that was added later isn't what an earlier refund was for.
export type PaidFor = Record<string, { quantity: number; canceled: number; total: number }>;

const STORE = '';

// Something of it is posted. Swell leaves a bundle's own delivery empty: its contents carry it.
export const isPosted = (item: Obj): boolean => item.delivery === 'shipment' || (Array.isArray(item.bundle_items) && item.bundle_items.some((b: unknown) => isObj(b) && b.delivery === 'shipment'));

// What the store marks as paid by hand, on the day it does: Swell also sets the mark when payments reach the total, which
// leaves nothing here
export const paidByHand = (order: Obj, currency: string): number => (order.payment_marked === true ? Math.max(0, toMinor(order.grand_total, currency) - toMinor(order.payment_total, currency)) : 0);

interface Line {
  id: string;
  seller: string;
  rate: number;
  ships: boolean;
  items: number;
  discount: number;
  tax: number;
  returned_items: number;
  returned_discount: number;
  returned_tax: number;
  price: number;
  quantity: number;
  canceled: number;
  returned: number;
  ordered: number; // ordered less canceled
  kept: number;
  delivered: number;
  charged: number; // for the ordered quantity, returned ones included
}

function linesOf(order: Obj, owners: ReadonlyMap<string, Owner>, currency: string): Line[] {
  const canceled = order.canceled === true;
  const m = (v: unknown) => toMinor(v, currency);
  return (Array.isArray(order.items) ? order.items : []).filter((i: unknown): i is Obj => isObj(i) && Boolean(i.id)).map((i) => {
    const owner = owners.get(String(i.id));
    const ordered = canceled ? 0 : Math.max(0, num(i.quantity) - num(i.quantity_canceled));
    const returned = Math.min(ordered, num(i.quantity_returned));
    const off = ordered === 0;
    // never more back than was charged: Swell counts a free trial's return at the full price
    const back = (total: unknown, returnTotal: unknown) => (off ? 0 : Math.min(m(total), m(returnTotal)));
    const returnedItems = back(i.price_total, i.return_price_total);
    const returnedDiscount = back(i.discount_total, i.return_discount_total);
    const returnedTax = back(i.tax_total, i.return_tax_total);
    return {
      id: String(i.id),
      seller: owner?.seller_id ?? STORE,
      rate: owner?.rate ?? 0,
      ships: isPosted(i),
      items: off ? 0 : m(i.price_total) - returnedItems,
      discount: off ? 0 : m(i.discount_total) - returnedDiscount,
      tax: off ? 0 : m(i.tax_total) - returnedTax,
      returned_items: returnedItems,
      returned_discount: returnedDiscount,
      returned_tax: returnedTax,
      price: m(i.price),
      quantity: num(i.quantity),
      canceled: num(i.quantity_canceled),
      returned,
      ordered,
      kept: ordered - returned,
      delivered: num(i.quantity_delivered),
      charged: off ? 0 : m(i.price_total) - m(i.discount_total) + (order.item_tax_included === true ? 0 : m(i.tax_total)),
    };
  });
}

export function shipStateOf(lines: readonly Pick<Line, 'ordered' | 'delivered' | 'ships'>[]): ShipState {
  const live = lines.filter((l) => l.ordered > 0);
  if (!live.length) return 'canceled';
  const posted = live.filter((l) => l.ships);
  if (posted.every((l) => l.delivered >= l.ordered)) return 'shipped';
  return posted.some((l) => l.delivered > 0) ? 'part_shipped' : 'to_ship';
}

// How much of what was paid for each item is no longer kept: canceled or returned since, or lowered in price
function goneOf(lines: readonly Line[], paidFor: PaidFor, owners: ReadonlyMap<string, Owner>): Map<string, number> {
  const gone = new Map<string, number>();
  const add = (seller: string, n: number) => gone.set(seller, (gone.get(seller) ?? 0) + n);
  for (const l of lines) {
    const p = paidFor[l.id];
    // not seen yet: only what came back, since that was sent
    if (!p) { add(l.seller, l.returned_items - l.returned_discount + l.returned_tax); continue; }
    const units = Math.min(p.quantity, Math.max(0, l.canceled - p.canceled) + l.returned + Math.max(0, p.quantity + p.canceled - l.quantity));
    const each = l.ordered > 0 ? l.charged / l.ordered : 0;
    add(l.seller, Math.max(0, p.total - Math.round(each * (p.quantity - units))));
  }
  // taken off the order
  for (const [id, p] of Object.entries(paidFor)) if (!lines.some((l) => l.id === id)) add(owners.get(id)?.seller_id ?? STORE, p.total);
  return gone;
}

// The same with what's in the order now, once it's paid. The first time, that's also what was canceled before: nothing of
// it was paid, but it was bought.
function paidForNow(lines: readonly Line[], was: PaidFor): PaidFor {
  const next: PaidFor = { ...was };
  const first = !Object.keys(was).length;
  for (const l of lines) {
    const p = was[l.id];
    if (!p) {
      if (l.ordered > 0 || first) next[l.id] = { quantity: l.ordered, canceled: l.canceled, total: l.charged };
      continue;
    }
    const canceled = Math.min(p.canceled, l.canceled);
    const more = l.quantity - canceled - p.quantity;
    if (more > 0 && l.ordered > 0) next[l.id] = { quantity: p.quantity + more, canceled, total: p.total + Math.round((l.charged / l.ordered) * more) };
  }
  return next;
}

export interface SplitOptions {
  placed?: readonly Placed[]; // the shares given so far, the oldest first
  voided?: ReadonlyMap<string, number>; // for each of the store's answers ('' for the shares nobody was asked about), the refunds it was for that failed since
  lost_disputes?: number;
  disputes_by?: 'seller' | 'store'; // who carries those
  paid_by_hand?: number;
  paid_for?: PaidFor;
}

export function splitOrder(order: Obj, owners: ReadonlyMap<string, Owner>, rules: SplitRules, options: SplitOptions = {}): OrderSplit {
  const currency = String(order.currency || 'USD').toUpperCase();
  const m = (v: unknown) => toMinor(v, currency);
  const lines = linesOf(order, owners, currency);
  const taxIn = order.item_tax_included === true;
  const canceled = order.canceled === true;

  // Who is in the order, sellers in the order their items appear; the store's own items are one more party
  const parties = [...new Set(lines.map((l) => l.seller))];
  const of = (seller: string) => lines.filter((l) => l.seller === seller);
  const sum = <T>(list: readonly T[], f: (x: T) => number) => list.reduce((n, x) => n + f(x), 0);

  // Shipping (and its tax) goes with the items that ship, by the value first bought, so canceling one seller's items
  // never moves shipping to another seller. The share of a party with nothing left to ship is the store's (`idle`).
  const shipping = canceled ? 0 : m(order.shipment_total);
  const shippingTax = canceled || order.shipment_tax_included === true ? 0 : m(order.shipment_tax);
  const active = parties.map((p) => of(p).some((l) => l.ordered > 0));
  const paidFor = options.paid_for ?? {};
  const first = !Object.keys(paidFor).length; // nothing of it was seen paid yet
  const weights = [
    // an item added later and canceled before it was paid for never had a share
    parties.map((p) => sum(of(p).filter((l) => l.ships && (first || l.ordered > 0 || Boolean(paidFor[l.id]))), (l) => l.price * l.quantity)),
    parties.map((p) => (of(p).some((l) => l.ships) ? 1 : 0)), // the items that ship were free
    parties.map(() => 1), // nothing ships
  ].find((w) => w.some((v) => v > 0)) ?? [];
  const shares = (amount: number) => {
    const all = allocate(amount, weights);
    const unearned = all.map((v, i) => (active[i] ? 0 : v));
    return { of: all.map((v, i) => (active[i] ? v : 0)), unearned, idle: unearned.reduce((a, b) => a + b, 0) };
  };
  const shipShare = shares(shipping);
  const shipTaxShare = shares(shippingTax);
  // tax inside the shipping price: the store takes it out again when it remits the tax
  const shipTaxInside = shares(!canceled && order.shipment_tax_included === true ? m(order.shipment_tax) : 0);
  const idle = shipShare.idle + shipTaxShare.idle;

  // What the shopper pays for each party's part as it stands
  const customer = parties.map((p, i) => sum(of(p), (l) => l.items - l.discount + (taxIn ? 0 : l.tax)) + shipShare.of[i]! + shipTaxShare.of[i]!);
  const parts = customer.reduce((a, b) => a + b, 0);
  const value = parts + idle;

  // Paid and refunded so far. What was marked as paid or refunded by hand counts without payments. A lost dispute is a
  // refund the bank made; one the store carries itself only lowers what it still has to give back.
  const paid = m(order.payment_total) + (options.paid_by_hand ?? 0);
  const lost = Math.max(0, options.lost_disputes ?? 0);
  const storeCarries = options.disputes_by === 'store';
  const refunded = (order.refund_marked === true ? Math.max(m(order.refund_total), paid) : m(order.refund_total)) + (storeCarries ? 0 : lost);
  // what a return itself added for the shopper, or kept from them (a restocking fee)
  const credit = m(order.return_credit_total) + m(order.return_credit_tax);
  const restocking = Math.max(0, -credit);
  // Swell rounds the order's totals and not its lines, so an order can differ from its parts by a cent a line
  const tolerance = Math.max(1, lines.length);
  const short = value + restocking - (paid - refunded);

  const gone = goneOf(lines, paidFor, owners);
  const cameBack = sum([...gone.values()], (v) => v);
  // That much of the refunds is theirs, as far as they're still paid for: a payment can be voided instead of refunded
  const kept = (first ? sum(lines, (l) => l.charged) : sum(Object.values(paidFor), (p) => p.total)) - cameBack;
  const explained = Math.max(0, Math.min(cameBack - restocking, paid - kept - shipping - shippingTax));
  // with their items goes their shipping
  parties.forEach((p, i) => gone.set(p, (gone.get(p) ?? 0) + shipShare.unearned[i]! + shipTaxShare.unearned[i]!));

  // Of each share already given, what no longer counts by itself. `cuts`: explained by its own seller's items that came back
  // or were canceled since. `caps`: more than their part is worth by now. The rest stands whatever else happens on the
  // order. The newest first, so nothing explains two of them.
  const given = (options.placed ?? []).map((x) => ({ ...x, placed: x.placed ?? x.amount, dropped: x.dropped ?? 0, key: x.seller_id ?? STORE }));
  const drop = (n: number, i: number) => { given[i]!.amount -= n; given[i]!.dropped += n; };
  const countsNot = () => {
    const none = given.map(() => 0);
    if (canceled) return { cuts: given.map((x) => x.amount), caps: none };
    const used = new Map<string, number>();
    const cuts = [...given].reverse().map((x) => {
      const lowered = Math.max(0, x.placed - x.dropped - x.amount);
      const cut = Math.min(x.amount, Math.max(0, (gone.get(x.key) ?? 0) - (x.gone ?? 0) - (used.get(x.key) ?? 0) - lowered));
      used.set(x.key, (used.get(x.key) ?? 0) + lowered + cut);
      return cut;
    }).reverse();
    const over = new Map(parties.map((p, i) => [p, sum(given.map((x, j) => (x.key === p ? x.amount - cuts[j]! : 0)), (v) => v) - customer[i]!]));
    const caps = given.map((x, i) => {
      if (x.key === STORE) return 0; // it can take on any part
      const cap = Math.min(Math.max(0, over.get(x.key) ?? Infinity), x.amount - cuts[i]!);
      if (over.has(x.key)) over.set(x.key, over.get(x.key)! - cap);
      return cap;
    });
    return { cuts, caps };
  };

  // What was refunded beyond the items that came back: the shares given stand first, and the rest is new. What refunds
  // don't account for is what the shopper hasn't paid.
  const weigh = () => {
    const { cuts, caps } = countsNot();
    const counts = given.map((x, i) => x.amount - cuts[i]! - caps[i]!);
    const standing = sum(counts, (v) => v);
    const stand = Math.min(standing, refunded);
    const shortfall = short - stand > tolerance ? short - stand : 0;
    const more = Math.min(shortfall, Math.max(0, refunded - stand - explained));
    const extra = Math.min(stand + more, value);
    // shipping nobody earned goes back first
    return { cuts, caps, counts, standing, stand, unpaid: shortfall - more > tolerance ? shortfall - more : 0, extra, shared: Math.max(Math.min(stand, value), extra - idle) };
  };
  let now = weigh();
  // more than one share nobody was asked about: that was everything there was, so nobody said who gives back a part of it
  const unasked = given.map((x) => !x.of && x.placed > 0);
  const wasAll = unasked.filter(Boolean).length > 1;
  // a refund that failed, and wasn't made again, takes along what was answered for it
  for (const [answer, amount] of options.voided ?? []) {
    const own = given.map((x) => (x.of ?? '') === answer);
    const counts = now.counts.map((v, i) => (own[i] ? v : 0));
    const over = Math.min(now.standing - Math.max(0, short - idle), sum(counts, (v) => v), sum(given.filter((_, i) => own[i]), (x) => x.amount - Math.max(0, x.placed)) + amount);
    if (over <= 0) continue;
    if (!answer && wasAll) counts.forEach(drop);
    else allocate(over, counts).forEach(drop);
    now = weigh();
  }
  if (wasAll && !canceled && now.standing > refunded + tolerance) {
    now.counts.map((v, i) => (unasked[i] ? v : 0)).forEach(drop);
    now = weigh();
  }
  now.caps.forEach(drop);
  const total = () => sum(given, (x) => x.amount);
  if (total() > now.shared) {
    // then the seller whose items came back gives less, and only then everyone
    allocate(Math.min(total() - now.shared, sum(now.cuts, (v) => v)), now.cuts).forEach((n, i) => { given[i]!.amount -= n; });
    if (total() > now.shared) allocate(now.shared, given.map((x) => x.amount)).forEach((n, i) => { given[i]!.amount = n; });
  }
  const { shared, extra, stand, unpaid } = now;

  // Who gives it back
  const givenBy = (p: string) => sum(given.filter((x) => x.key === p), (x) => x.amount);
  const all = shared > 0 && shared >= parts - tolerance;
  let back = parties.map(() => 0);
  let toPlace = 0;
  if (all) {
    back = [...customer];
    // everyone gives back their own part then, so the store no longer takes on a part of theirs
    let over = givenBy(STORE) - (customer[parties.indexOf(STORE)] ?? 0) - idle;
    for (let i = given.length - 1; i >= 0 && over > 0; i--) if (given[i]!.key === STORE) { const n = Math.min(over, given[i]!.amount); drop(n, i); over -= n; }
  }
  else if (parties.length === 1) back = [Math.min(shared, customer[0]!)];
  else if (shared > 0) {
    back = parties.map((p, i) => Math.min(customer[i]!, givenBy(p)));
    // the store can take on more than its own part, a seller can't
    const open = shared - givenBy(STORE) - sum(parties, (p) => (p === STORE ? 0 : back[parties.indexOf(p)]!));
    toPlace = open > tolerance ? open : 0;
  }
  // Without a question to ask, the shares are written down all the same: the next change on the order has to know them
  const auto = shared > 0 && (all || parties.length === 1);
  const placed: Placed[] = [
    ...given.filter((x) => !auto || x.of).map(({ key: _, ...x }) => x),
    ...(auto ? parties.map((p, i) => {
      const amount = Math.max(0, back[i]! - sum(given.filter((x) => x.of && x.key === p), (x) => x.amount));
      return { seller_id: p === STORE ? null : p, amount, placed: amount, dropped: 0, gone: gone.get(p) ?? 0 };
    }) : []),
  ];

  const sellers: SellerPart[] = parties.flatMap((p, i) => {
    if (p === STORE) return [];
    const own = of(p);
    const items = sum(own, (l) => l.items);
    const discounts = rules.discounts_by === 'seller' ? sum(own, (l) => l.discount) : 0;
    const tax = sum(own, (l) => l.tax);
    const base = (l: Line) => {
      const kept = l.items - (rules.discounts_by === 'seller' ? l.discount : 0) - (taxIn ? l.tax : 0);
      if (rules.commission_refunded) return kept;
      return kept + l.returned_items - (rules.discounts_by === 'seller' ? l.returned_discount : 0) - (taxIn ? l.returned_tax : 0);
    };
    const commission = sum(own, (l) => percentOf(Math.max(0, base(l)), l.rate));
    // not on what was never sold: a box of a subscription paid ahead has a price of 0
    const fee = own.some((l) => l.price > 0 && (rules.commission_refunded ? l.kept : l.ordered) > 0) ? m(rules.fixed_fee) : 0;
    const sellerShips = rules.shipping_to === 'seller';
    const shippingIn = sellerShips ? shipShare.of[i]! : 0;
    // prices with tax inside already hold it: it's taken out when the store remits it
    const taxIncome = rules.tax_to === 'seller' ? (taxIn ? 0 : tax) + (sellerShips ? shipTaxShare.of[i]! : 0) : (taxIn ? -tax : 0) - (sellerShips ? shipTaxInside.of[i]! : 0);
    const income = items - discounts + shippingIn + taxIncome;
    const before = income - commission - fee;
    const giveable = rules.commission_refunded ? before : income;
    const everything = all || (customer[i]! > 0 && back[i]! >= customer[i]!);
    const refunds = everything ? giveable : portion(giveable, back[i]!, customer[i]!);
    const cut = rules.commission_refunded ? commission + fee : 0;
    const commissionBack = everything ? cut : portion(cut, back[i]!, customer[i]!);
    // refunded in full: whatever hasn't gone out isn't to be sent any more
    const off = everything && own.some((l) => l.ships && l.ordered > 0);
    return [{
      seller_id: p,
      item_ids: own.map((l) => l.id),
      amounts: {
        items, discounts, shipping: shippingIn, tax: taxIncome, commission, fee, refunds, commission_back: commissionBack, net: before - refunds, customer_total: customer[i]!,
      },
      ship: off ? (own.some((l) => l.delivered > 0) ? 'shipped' : 'canceled') : shipStateOf(own),
      ships: own.some((l) => l.ships && l.ordered > 0),
    }];
  });

  // What's left to give back for canceled and returned items, on top of what was given for something else. What a return
  // added is in the shares once it's refunded.
  const toRefund = Math.max(stand, credit) - short - (storeCarries ? lost : 0);

  return {
    currency,
    sellers,
    store_total: (customer[parties.indexOf(STORE)] ?? 0) + idle,
    extra_refund: extra,
    to_place: toPlace,
    unpaid,
    to_refund: toRefund > tolerance ? toRefund : 0,
    placed,
    gone: new Map([...gone].map(([k, v]) => [k === STORE ? null : k, v])),
    paid_for: unpaid === 0 ? paidForNow(lines, paidFor) : paidFor,
  };
}

// The commission rate for a product: the seller's own, else the closest department's with one, else the default
export function rateFor(seller: Obj | null, departments: readonly Obj[], fallback: number): number {
  const valid = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
  if (seller && valid(seller.commission_rate)) return seller.commission_rate;
  for (const d of departments) if (valid(d.commission_rate)) return d.commission_rate;
  return valid(fallback) ? fallback : 0;
}
