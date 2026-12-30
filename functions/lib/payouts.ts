// Moves the money: works through one seller's orders and makes what they were sent match what they are due
// (docs/design.md, "Moving the money"). Runs for one seller at a time (functions/seller-settle.ts), so nothing here
// races another run for the same seller.
//
// Every movement is a `transfers` record before Stripe is called; its key is Stripe's idempotency key. A record left
// `pending` by a crash is finished before anything else.
import { fromMinor, toMinor } from './money';
import type { AppSettings } from './settings';
import type { StoreApi } from './store-api';
import { chargesOf, settledAmount, StripeError, stripeWhole, type Charge, type Stripe } from './stripe';
import { DAY_MS, errorText, HOUR_MS, isDuplicate, isObj, MINUTE_MS, num, resultsOf, SELLER_ORDERS, TRANSFERS, type Obj } from './util';

// Stripe's own words, which sellers' payments show as they are; anything else keeps its status, for whoever looks into it
const said = (error: unknown): string => (error instanceof StripeError ? error.message.slice(0, 300) : errorText(error));

export type HoldReason = 'order_unpaid' | 'refund_to_place' | 'dispute' | 'seller_not_ready' | 'seller_suspended' | 'balance_low' | 'stripe_error';

export interface SettleDeps {
  swell: StoreApi;
  stripe: Stripe | null; // null: no key yet
  settings: AppSettings;
  now: number;
  timeLeft: () => number; // ms
}

export const RETRY_DELAYS = [HOUR_MS, 6 * HOUR_MS, 24 * HOUR_MS];
const BATCH = 10;
const NEEDED_MS = 2500; // time an order needs at most: don't start one with less

// ---- pure: what has been sent, and what to do about it ----

export interface Movement { id: string; kind: 'transfer' | 'reversal' | 'offset'; seller_order_id: string; offset_order_id: string | null; of_transfer_id: string | null; amount: number; status: 'pending' | 'done' | 'failed'; stripe_id: string | null; stripe_amount: number; stripe_currency: string | null; charge_id: string | null; destination: string | null; key: string; currency: string; made: number }

export const movementOf = (r: Obj): Movement => ({
  id: String(r.id), kind: r.kind, seller_order_id: String(r.seller_order_id), offset_order_id: r.offset_order_id ? String(r.offset_order_id) : null,
  of_transfer_id: r.of_transfer_id ? String(r.of_transfer_id) : null, amount: toMinor(r.amount, r.currency), status: r.status, stripe_id: r.stripe_id ?? null,
  stripe_amount: num(r.stripe_amount), stripe_currency: r.stripe_currency ?? null, charge_id: r.charge_id ?? null, destination: r.destination ?? null, key: String(r.key), currency: String(r.currency), made: Date.parse(String(r.date_created)),
});

// What an order's seller holds for it. A pending movement counts: it may have happened.
export function heldFor(orderId: string, moves: readonly Movement[]): number {
  return moves.filter((m) => m.status !== 'failed').reduce((n, m) => {
    if (m.seller_order_id === orderId) n += m.amount;
    if (m.kind === 'offset' && m.offset_order_id === orderId) n -= m.amount;
    return n;
  }, 0);
}

export interface TakeBack { transfer: Movement; amount: number; stripe_amount: number }

// Which transfers to reverse, newest first, for an amount the seller holds too much of
export function planReversals(orderId: string, moves: readonly Movement[], amount: number): { back: TakeBack[]; rest: number } {
  const back: TakeBack[] = [];
  let rest = amount;
  const sent = moves.filter((m) => m.kind === 'transfer' && m.status === 'done' && m.seller_order_id === orderId && m.stripe_id).reverse();
  for (const t of sent) {
    if (rest <= 0) break;
    const reversed = moves.filter((m) => m.kind === 'reversal' && m.status !== 'failed' && m.of_transfer_id === t.id);
    const left = t.amount + reversed.reduce((n, m) => n + m.amount, 0);
    const stripeLeft = t.stripe_amount - reversed.reduce((n, m) => n + m.stripe_amount, 0);
    const take = Math.min(left, rest);
    if (take <= 0 || stripeLeft <= 0) continue;
    // all that's left goes back whole, so a converted amount leaves no odd cent behind
    const stripeTake = take === left ? stripeLeft : Math.min(stripeLeft, stripeWhole(Math.round((t.stripe_amount * take) / t.amount), String(t.stripe_currency)));
    if (stripeTake <= 0) continue;
    back.push({ transfer: t, amount: take, stripe_amount: stripeTake });
    rest -= take;
  }
  return { back, rest };
}

export interface Send { charge: Charge | null; amount: number }

// Which charges an amount comes from: each up to what other transfers left of it, the rest from the store's balance
export function planSends(amount: number, currency: string, charges: readonly Charge[], used: ReadonlyMap<string, number>): Send[] {
  const sends: Send[] = [];
  let rest = amount;
  for (const c of charges) {
    if (rest <= 0) break;
    if (c.currency !== currency) continue;
    const take = Math.min(rest, c.amount - (used.get(c.id) ?? 0));
    if (take <= 0) continue;
    sends.push({ charge: c, amount: take });
    rest -= take;
  }
  if (rest > 0) sends.push({ charge: null, amount: rest });
  return sends;
}

// ---- running it ----

export interface Settled { done: number; again: number | null } // when to run again for what's still due now

const iso = (ms: number) => new Date(ms).toISOString();
const isLow = (e: unknown) => e instanceof StripeError && (e.code === 'balance_insufficient' || e.code === 'insufficient_funds' || /insufficient (available )?funds|insufficient balance/i.test(e.message));

async function movementsOf(swell: StoreApi, orderIds: readonly string[]): Promise<Movement[]> {
  if (!orderIds.length) return [];
  const rows = resultsOf(await swell.get(TRANSFERS, {
    where: { $or: [{ seller_order_id: { $in: orderIds } }, { offset_order_id: { $in: orderIds } }] }, sort: 'date_created asc', limit: 1000,
  }));
  return rows.map(movementOf);
}

// Records a movement, then makes it. A key someone else already has means this one was made: read it instead.
async function record(swell: StoreApi, data: Obj): Promise<Movement | null> {
  try {
    return movementOf(await swell.post(TRANSFERS, data));
  } catch (err) {
    if (isDuplicate(err, 'key')) return null;
    throw err;
  }
}

// Sends one recorded movement to Stripe. The record says all that's needed, so a crashed one can be sent again.
async function send(deps: SettleDeps, m: Movement, seller: Obj, of: Movement | null, again = false): Promise<{ ok: true } | { ok: false; error: unknown }> {
  const { swell, stripe } = deps;
  if (!stripe) return { ok: false, error: new Error('No Stripe key') };
  const metadata = { swell_key: m.key, swell_seller_order_id: m.seller_order_id };
  try {
    const answer = m.kind === 'reversal'
      ? await stripe.post(`/transfers/${of!.stripe_id}/reversals`, { amount: m.stripe_amount, metadata }, { key: `seller-desk:${m.key}` })
      : await stripe.post('/transfers', {
          amount: m.stripe_amount, currency: String(m.stripe_currency).toLowerCase(), destination: m.destination ?? seller.stripe?.account_id,
          ...(m.charge_id ? { source_transaction: m.charge_id } : {}), metadata,
        }, { key: `seller-desk:${m.key}` });
    await swell.put(`${TRANSFERS}/${m.id}`, { status: 'done', stripe_id: answer.id, date_done: iso(deps.now), error: null });
    m.status = 'done';
    m.stripe_id = String(answer.id);
    return { ok: true };
  } catch (error) {
    // No clear answer: it stays pending, and is sent again with the same key. Then a key that isn't accepted any more, or not
    // for this, says nothing about the first time.
    if (error instanceof StripeError && error.refused && !(again && (error.status === 401 || error.status === 403))) {
      try {
        if (again && (await lookUp(deps, m, seller, of))) return { ok: true };
      } catch (unanswered) {
        return { ok: false, error: unanswered };
      }
      await swell.put(`${TRANSFERS}/${m.id}`, { status: 'failed', error: said(error) });
      m.status = 'failed';
    }
    return { ok: false, error };
  }
}

// Whether a movement whose answer was lost was made after all
async function lookUp(deps: SettleDeps, m: Movement, seller: Obj, of: Movement | null): Promise<boolean> {
  const list = m.kind === 'reversal'
    ? await deps.stripe!.get(`/transfers/${of!.stripe_id}/reversals`, { limit: 100 })
    : await deps.stripe!.get('/transfers', { destination: m.destination ?? seller.stripe?.account_id, limit: 100, created: { gte: Math.floor(m.made / 1000) - 60 } });
  const found = (Array.isArray(list.data) ? list.data : []).find((x: Obj) => isObj(x.metadata) && x.metadata.swell_key === m.key);
  if (!found) return false;
  await deps.swell.put(`${TRANSFERS}/${m.id}`, { status: 'done', stripe_id: found.id, date_done: iso(deps.now), error: null });
  m.status = 'done';
  m.stripe_id = String(found.id);
  return true;
}

// What was reversed of a transfer in Stripe's own dashboard, recorded so it isn't taken from the seller a second time
async function recordOutside(deps: SettleDeps, t: Movement, moves: Movement[], base: Obj): Promise<boolean> {
  const known = moves.filter((m) => m.kind === 'reversal' && m.status === 'done' && m.of_transfer_id === t.id);
  const total = num((await deps.stripe!.get(`/transfers/${t.stripe_id}`)).amount_reversed);
  const extra = total - known.reduce((n, m) => n + m.stripe_amount, 0);
  if (extra <= 0) return false;
  const left = t.amount + known.reduce((n, m) => n + m.amount, 0);
  const amount = total >= t.stripe_amount ? left : Math.min(left, Math.round((t.amount * extra) / t.stripe_amount));
  const m = await record(deps.swell, {
    ...base, key: `${t.key}:outside:${total}`, kind: 'reversal', amount: -fromMinor(amount, t.currency), stripe_amount: extra, stripe_currency: t.stripe_currency, of_transfer_id: t.id, charge_id: t.charge_id, status: 'done', date_done: iso(deps.now),
  });
  if (m) moves.push(m);
  return m !== null;
}

// Finishes movements a crash or a timeout left pending. Stripe forgets an idempotency key after a day, so an older one is
// looked up first; so is a payment that may not be made any more. False when nothing else will work now either.
export async function finishPending(deps: SettleDeps, seller: Obj): Promise<boolean> {
  const { swell, stripe, now } = deps;
  const rows = resultsOf(await swell.get(TRANSFERS, { where: { seller_id: seller.id, status: 'pending' }, sort: 'date_created asc', limit: 10 }));
  const orders = new Map<string, Obj>();
  for (const id of new Set(rows.filter((r) => r.kind === 'transfer').map((r) => String(r.seller_order_id)))) orders.set(id, (await swell.get(`${SELLER_ORDERS}/${id}`)) ?? {});
  for (const row of rows) {
    if (!stripe || deps.timeLeft() < NEEDED_MS) return false;
    const m = movementOf(row);
    if (m.kind === 'offset') {
      await swell.put(`${TRANSFERS}/${m.id}`, { status: 'done', date_done: iso(now) });
      continue;
    }
    const of = m.of_transfer_id ? movementOf(await swell.get(`${TRANSFERS}/${m.of_transfer_id}`)) : null;
    const so = orders.get(m.seller_order_id);
    const off = m.kind === 'transfer' && (seller.status === 'suspended' || Boolean(so?.order_hold));
    if (off || now - Date.parse(String(row.date_created)) > 20 * HOUR_MS) {
      if (await lookUp(deps, m, seller, of)) continue;
      if (off) {
        await swell.put(`${TRANSFERS}/${m.id}`, { status: 'failed', error: 'Not sent: the order or the seller is on hold.' });
        continue;
      }
    }
    const sent = await send(deps, m, seller, of, true);
    // Unreachable, or the key isn't accepted. Any other error Stripe can repeat for this one movement for a day: the
    // seller's other orders don't wait for it.
    if (!sent.ok && m.status === 'pending' && !(sent.error instanceof StripeError && sent.error.status > 0 && sent.error.status !== 401 && sent.error.status !== 403)) return false;
  }
  return true;
}

interface Outcome { pay_status: 'waiting' | 'held' | 'paid' | 'owes' | 'none'; hold_reason: HoldReason | null; error?: string; retry?: boolean; owed?: number }

async function settleOne(deps: SettleDeps, seller: Obj, orderId: string): Promise<void> {
  const { swell, stripe, now } = deps;
  const path = `${SELLER_ORDERS}/${orderId}`;
  // Claimed before it's read: a change that lands while this runs sets needs_settle again and gets its own turn
  await swell.put(path, { needs_settle: false, claimed_at: iso(now) });
  const so: Obj = await swell.get(path);
  if (!isObj(so) || !so.id) return;
  const currency = String(so.currency);
  const net = toMinor(so.amounts?.net, currency);
  const moves = await movementsOf(swell, [orderId]);
  const count = moves.filter((m) => m.seller_order_id === orderId).length;
  let n = count;
  const nextKey = () => `${orderId}:${++n}`;
  let held = heldFor(orderId, moves);
  const base = { seller_id: seller.id, seller_order_id: orderId, order_id: so.order_id, order_number: so.order_number, currency };

  const work = async (): Promise<Outcome> => {
    // Stripe hasn't said yet whether this one was made, so what else to do isn't known
    if (moves.some((m) => m.status === 'pending')) return { pay_status: held > net ? 'owes' : 'held', hold_reason: held > net ? null : 'stripe_error', owed: Math.max(0, held - net), retry: true, error: 'Stripe hasn’t confirmed an earlier payment yet.' };
    const difference = net - held;
    if (difference < 0) {
      if (!stripe) return { pay_status: 'owes', hold_reason: null, owed: -difference, retry: true, error: 'No Stripe key' };
      // first what the store took back in Stripe itself: that counts
      for (const t of moves.filter((m) => m.kind === 'transfer' && m.status === 'done' && m.stripe_id && m.seller_order_id === orderId)) await recordOutside(deps, t, moves, base);
      let plan = planReversals(orderId, moves, heldFor(orderId, moves) - net).back;
      while (plan.length) {
        const b = plan.shift()!;
        const m = await record(swell, { ...base, key: nextKey(), kind: 'reversal', amount: -fromMinor(b.amount, currency), stripe_amount: b.stripe_amount, stripe_currency: b.transfer.stripe_currency, of_transfer_id: b.transfer.id, charge_id: b.transfer.charge_id, status: 'pending' });
        if (!m) return { pay_status: 'owes', hold_reason: null, retry: true };
        moves.push(m);
        const sent = await send(deps, m, seller, b.transfer);
        if (!sent.ok) {
          // reversed in Stripe since: count that, then see what's left to take back
          if (sent.error instanceof StripeError && sent.error.refused && !isLow(sent.error) && (await recordOutside(deps, b.transfer, moves, base))) {
            plan = planReversals(orderId, moves, heldFor(orderId, moves) - net).back;
            continue;
          }
          held = heldFor(orderId, moves);
          // the seller has already been paid out: they owe it, and later orders cover it
          return { pay_status: 'owes', hold_reason: null, owed: held - net, retry: !isLow(sent.error), error: isLow(sent.error) ? undefined : said(sent.error) };
        }
      }
      held = heldFor(orderId, moves);
      if (held > net) return { pay_status: 'owes', hold_reason: null, owed: held - net };
      // more was taken back in Stripe than they owed: the rest is sent like any payment
      if (held < net) return { pay_status: 'waiting', hold_reason: null, retry: true };
      return { pay_status: net > 0 ? 'paid' : 'none', hold_reason: null };
    }
    if (difference === 0) return { pay_status: net > 0 ? 'paid' : 'none', hold_reason: null };

    if (so.order_hold) return { pay_status: 'held', hold_reason: so.order_hold };
    if (seller.status === 'suspended') return { pay_status: 'held', hold_reason: 'seller_suspended' };
    // Before its day, only what was taken from the seller beyond this order goes back
    const payable = Boolean(so.payable_at) && Date.parse(String(so.payable_at)) <= now;
    let rest = payable ? difference : Math.min(difference, Math.max(0, -held));
    if (rest === 0) return { pay_status: 'waiting', hold_reason: null };
    const all: Outcome = { pay_status: rest < difference ? 'waiting' : net > 0 ? 'paid' : 'none', hold_reason: null };

    // First, what they owe on other orders in this currency, oldest first. A debt is what its own records add up to: the
    // number on the order is behind when the last run was cut short.
    const debts = resultsOf(await swell.get(SELLER_ORDERS, { where: { seller_id: seller.id, currency, owed: { $gt: 0 }, id: { $ne: orderId } }, sort: 'date_created asc', limit: 25 }));
    const debtMoves = await movementsOf(swell, debts.map((d) => String(d.id)));
    for (const d of debts) {
      if (rest <= 0) break;
      const debtNet = toMinor(d.amounts?.net, currency);
      if (stripe) for (const t of debtMoves.filter((m) => m.kind === 'transfer' && m.status === 'done' && m.stripe_id && m.seller_order_id === String(d.id))) await recordOutside(deps, t, debtMoves, { ...base, seller_order_id: d.id, order_id: d.order_id, order_number: d.order_number });
      const debtHeld = heldFor(String(d.id), debtMoves);
      const take = Math.min(rest, Math.max(0, debtHeld - debtNet));
      if (take > 0) {
        // its own turn brings its numbers up to date, should this one stop right after
        await swell.put(`${SELLER_ORDERS}/${d.id}`, { needs_settle: true });
        const m = await record(swell, { ...base, key: nextKey(), kind: 'offset', amount: fromMinor(take, currency), offset_order_id: d.id, status: 'done', date_done: iso(now) });
        if (!m) return { pay_status: 'waiting', hold_reason: null, retry: true };
        moves.push(m);
      }
      const left = Math.max(0, debtHeld - take - debtNet);
      await swell.put(`${SELLER_ORDERS}/${d.id}`, { owed: fromMinor(left, currency), transferred: fromMinor(debtHeld - take, currency), ...(left === 0 ? { pay_status: debtHeld - take > 0 ? 'paid' : 'none' } : {}) });
      rest -= take;
    }
    held = heldFor(orderId, moves);
    if (rest === 0) return all;

    if (!seller.stripe?.account_id || seller.stripe?.ready !== true) return { pay_status: 'held', hold_reason: 'seller_not_ready' };
    if (!stripe) return { pay_status: 'held', hold_reason: 'stripe_error', error: 'Add your Stripe key in Seller Desk’s settings.', retry: true };

    const charges = await chargesOf(swell, stripe, String(so.order_id));
    const siblings = charges.length ? resultsOf(await swell.get(TRANSFERS, { where: { order_id: so.order_id, charge_id: { $in: charges.map((c) => c.id) }, status: { $ne: 'failed' } }, limit: 1000 })).map(movementOf) : [];
    const used = new Map<string, number>();
    for (const m of siblings) if (m.charge_id) used.set(m.charge_id, (used.get(m.charge_id) ?? 0) + m.amount);
    const queue = planSends(rest, currency, charges, used);
    while (queue.length) {
      const s = queue.shift()!;
      const settled = settledAmount(s.amount, currency, s.charge ?? charges[0] ?? null);
      if (settled.amount <= 0) continue;
      const m = await record(swell, { ...base, key: nextKey(), kind: 'transfer', amount: fromMinor(s.amount, currency), stripe_amount: settled.amount, stripe_currency: settled.currency, ...(s.charge ? { charge_id: s.charge.id } : {}), destination: seller.stripe.account_id, status: 'pending' });
      if (!m) return { pay_status: 'waiting', hold_reason: null, retry: true };
      moves.push(m);
      const sent = await send(deps, m, seller, null);
      if (sent.ok) continue;
      held = heldFor(orderId, moves);
      const error = sent.error;
      if (isLow(error)) return { pay_status: 'held', hold_reason: 'balance_low', error: said(error), retry: true };
      // Stripe won't tie it to the charge (another seller's transfer took the last of it): send it from the balance
      if (s.charge && error instanceof StripeError && error.refused && /source_transaction|source charge|exceed/i.test(`${error.code} ${error.message}`)) {
        queue.unshift({ charge: null, amount: s.amount });
        continue;
      }
      return { pay_status: 'held', hold_reason: 'stripe_error', error: said(error), retry: true };
    }
    held = heldFor(orderId, moves);
    return all;
  };

  let outcome: Outcome;
  try {
    outcome = await work();
  } catch (error) {
    held = heldFor(orderId, moves);
    outcome = { pay_status: net < held ? 'owes' : 'held', hold_reason: net < held ? null : 'stripe_error', error: said(error), retry: true, ...(net < held ? { owed: held - net } : {}) };
  }
  const retries = outcome.retry ? num(so.retries) + 1 : 0;
  const retryAt = outcome.retry ? now + (RETRY_DELAYS[Math.min(retries, RETRY_DELAYS.length) - 1] ?? DAY_MS) : null;
  await swell.put(path, {
    pay_status: outcome.pay_status,
    hold_reason: outcome.hold_reason,
    transferred: fromMinor(held, currency),
    owed: fromMinor(outcome.owed ?? 0, currency),
    settle_error: outcome.error ?? null,
    retries,
    retry_at: retryAt ? iso(retryAt) : null,
    ...(outcome.retry ? { needs_settle: true } : {}),
    claimed_at: null,
    attention: retries > RETRY_DELAYS.length,
    ...(outcome.pay_status === 'paid' && so.pay_status !== 'paid' ? { date_paid: iso(now) } : {}),
  });
}

// One seller's turn: whatever a crash left, then the orders that need it, as many as fit in the time
export async function settleSeller(deps: SettleDeps, seller: Obj): Promise<Settled> {
  const { swell, now } = deps;
  if (!(await finishPending(deps, seller))) return { done: 0, again: now + (deps.stripe ? 5 * MINUTE_MS : HOUR_MS) };
  const ready = seller.stripe?.ready === true;
  const orders = resultsOf(await swell.get(SELLER_ORDERS, {
    where: {
      seller_id: seller.id,
      $or: [
        { needs_settle: true },
        // One run at a time per seller, so a claim that's still there is one a failed run left behind
        { claimed_at: { $ne: null } },
        ...(ready ? [{ pay_status: 'held', hold_reason: 'seller_not_ready' }] : []),
        ...(seller.status !== 'suspended' ? [{ pay_status: 'held', hold_reason: 'seller_suspended' }] : []),
      ],
      $and: [{ $or: [{ retry_at: null }, { retry_at: { $lte: iso(now) } }] }],
    },
    sort: 'payable_at asc', limit: BATCH + 1, fields: 'id',
  }));
  let done = 0;
  for (const o of orders.slice(0, BATCH)) {
    if (deps.timeLeft() < NEEDED_MS) break;
    await settleOne(deps, seller, String(o.id));
    done += 1;
  }
  return { done, again: done < orders.length ? now + 2000 : null };
}
