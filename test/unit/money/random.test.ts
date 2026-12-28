// Random order histories, judged by an account of their own (test/helpers/history.ts), and the defects they led to, each as the shortest
// history that shows it. A failing test here is a defect of the app; the amounts are worked out by hand beside it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { A, B, PA, PB, PS, RD, TR, world, type World } from '../../helpers/world';
import { batch, check, exactTotals, generate, kindOf, report, shrink, type Mix } from '../../helpers/history';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
const TEN = { settings: { commission: { default_rate: 10 } } }; // a tenth to the store
const net = (w: World, s: string) => w.part(s).amounts.net;
const toRefund = (w: World, oid: string) => w.order(oid).$app.seller_desk.to_refund;
const line = (product: string, price: number, more = {}) => ({ product, price, ...more });

describe('money sent twice', () => {
  for (const [status, message] of [[401, 'Expired API Key provided'], [403, 'The provided key does not have the required permissions for this endpoint']] as const) {
    it(`a transfer whose answer was lost, then a ${status} on the retry (the key was changed), isn’t made again`, async () => {
      const w = world(TEN);
      const oid = w.place([line(PA, 100)]);
      await w.settle();
      w.ship(oid, 0);
      await w.days(6.9);
      w.stripe.next.push('lost', { status, code: '', message }); // made, but the answer never came; the retry is turned away at the door
      await w.days(5);
      expect([w.got('acct_1'), w.db[TR]!.filter((t) => t.status === 'done').length]).toEqual([9000, 1]);
    });
  }
  it('a reversal whose answer was lost, then a 403 on the retry, isn’t taken twice', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 100)]);
    await w.settle();
    w.ship(oid, 0);
    await w.days(8);
    w.stripe.next.push('lost', { status: 403, code: '', message: 'The provided key does not have the required permissions for this endpoint' });
    w.refund(oid, 50);
    await w.days(5);
    expect(w.got('acct_1')).toBe(4500);
  });
});

describe('a lost dispute', () => {
  it('about an item that came back is that item’s refund, not one more', async () => {
    const w = world({ settings: { ...TEN.settings, stripe: { disputes_by: 'seller' } } });
    const oid = w.place([line(PA, 60), line(PA, 40)]);
    await w.settle();
    w.ship(oid, 0); w.ship(oid, 1);
    await w.settle();
    w.giveBack(oid, 0); // sent back, the store is slow to refund, the shopper goes to their bank: “credit not processed”
    await w.settle();
    w.dispute(oid, 'open', 60);
    await w.days(2);
    w.dispute(oid, 'lost');
    await w.days(40);
    // the shopper kept the 40 and paid for it: 40 less a tenth. Nothing is left to give back
    expect([net(w, A), w.got('acct_1'), toRefund(w, oid)]).toEqual([36, 3600, 0]);
  });
  it('the store carries itself leaves nothing to refund either', async () => {
    const w = world({ settings: { ...TEN.settings, stripe: { disputes_by: 'store' } } });
    const oid = w.place([line(PA, 60), line(PA, 40)]);
    await w.settle();
    w.cancel(oid, 0);
    await w.settle();
    w.dispute(oid, 'lost', 60);
    await w.settle();
    expect([net(w, A), toRefund(w, oid)]).toEqual([36, 0]);
  });
});

describe('Swell rounds the order’s total, not its lines', () => {
  it('a refund the store placed doesn’t leave the order “unpaid” by a cent for good', async () => {
    const w = world(TEN);
    // a coupon of 10 over three items of 100: Swell keeps 3.3333 on each, and a total of 290.00
    const oid = w.place([1, 2, 3].map((n) => line(n < 3 ? PA : PB, 100, { discount: 10 / 3 })), {}, false);
    exactTotals(w.order(oid), 2);
    w.pay(oid, 290);
    await w.settle();
    expect(w.order(oid).grand_total).toBe(290);
    w.refund(oid, 30);
    await w.settle();
    w.placed(oid, [{ seller_id: A, amount: 30 }]);
    for (const n of [0, 1, 2]) w.ship(oid, n);
    await w.days(40);
    expect([w.part(A).order_hold ?? null, w.part(B).order_hold ?? null, w.part(B).pay_status]).toEqual([null, null, 'paid']);
  });
});

describe('a refund the store placed', () => {
  it('a return explains the share of the seller whose item came back, not some of everyone’s', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 60), line(PB, 40)]);
    await w.settle();
    w.ship(oid, 0); w.ship(oid, 1);
    w.refund(oid, 10);
    await w.settle();
    w.placed(oid, [{ seller_id: B, amount: 10 }]); // B’s lamp had a scratch
    await w.settle();
    w.refund(oid, 60);
    await w.settle();
    w.placed(oid, [{ seller_id: A, amount: 60 }]); // A’s item is on its way back
    await w.settle();
    w.giveBack(oid, 0);
    await w.days(40);
    // B sold 40 and gave 10 back: 30 less a tenth. A sold nothing
    expect([net(w, A), net(w, B), w.got('acct_2')]).toEqual([0, 27, 2700]);
  });
  it('that failed takes its own shares along, not some of another refund’s', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 60), line(PB, 40)]);
    await w.settle();
    w.refund(oid, 10);
    await w.settle();
    w.placed(oid, [{ seller_id: A, amount: 10 }]);
    await w.settle();
    const second = w.refund(oid, 15);
    await w.settle();
    w.placed(oid, [{ seller_id: B, amount: 15 }]);
    await w.settle();
    w.voidRefund(second);
    await w.settle();
    expect([net(w, A), net(w, B)]).toEqual([45, 36]); // A: 50 less a tenth. B: all of its 40
  });
  it('is asked about again when its seller can no longer give all of it', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 30, { quantity: 2 }), line(PB, 40)]);
    await w.settle();
    w.refund(oid, 40);
    await w.settle();
    w.placed(oid, [{ seller_id: A, amount: 40 }]);
    await w.settle();
    w.cancel(oid, 0, 1); // the store cancels one of A’s two, and refunds that too
    w.refund(oid, 30);
    await w.settle();
    // The shopper paid 100, got 70 back and keeps goods of 70: 40 of goodwill, and A has 30 left to give. The other 10 need an answer
    const open = w.db[RD]!.find((d) => d.status === 'open');
    expect([net(w, A), open?.amount ?? 0]).toEqual([0, 10]);
  });
});

describe('marked as paid by hand', () => {
  const mark = (w: World, oid: string) => { w.order(oid).payment_marked = true; w.cancel(oid, 0, 0); }; // the dashboard's “Mark as paid”
  it('a canceled item has to be given back', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 60), line(PA, 40)], {}, false);
    await w.settle();
    mark(w, oid);
    await w.settle();
    w.cancel(oid, 0);
    await w.settle();
    expect(toRefund(w, oid)).toBe(60);
  });
  it('half by card, half by hand: the refund of a canceled item is only that', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 60), line(PA, 40)], {}, false);
    w.pay(oid, 50);
    await w.settle();
    mark(w, oid);
    await w.settle();
    w.cancel(oid, 0);
    await w.settle();
    w.refund(oid, 50);
    w.ship(oid, 1);
    await w.days(40);
    expect(net(w, A)).toBe(36); // the shopper keeps the 40 and has paid 50 net of it
  });
});

describe('a restocking fee', () => {
  it('stays the store’s when more is refunded', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 60), line(PA, 40)]);
    await w.settle();
    w.ship(oid, 0); w.ship(oid, 1);
    await w.settle();
    w.refund(oid, 10); // goodwill, on the 60
    await w.settle();
    w.giveBack(oid, 1, 1, -5); // the 40 come back; 5 are kept for restocking
    w.refund(oid, 35);
    await w.days(40);
    // The shopper paid 100, got 45 back, keeps 60 of goods, and 5 are the fee: 10 of goodwill, 50 less a tenth
    expect(net(w, A)).toBe(45);
  });
});

describe('an item added after an item was canceled and refunded', () => {
  it('is unpaid, not a refund to divide', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 60), line(PB, 40)]);
    await w.settle();
    w.cancel(oid, 1);
    w.refund(oid, 40);
    await w.settle();
    w.add(oid, line(PB, 25));
    await w.settle();
    expect([w.part(A).order_hold, w.db[RD]!.filter((d) => d.status === 'open').length]).toEqual(['order_unpaid', 0]);
  });
});

describe('a card payment before the first run that works', () => {
  it('isn’t money marked by hand when an item is added', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 100)]);
    w.failOnce(() => true); // the first run fails, and is tried again after a minute
    await w.settle();
    w.add(oid, line(PA, 50));
    await w.days(1);
    expect([w.order(oid).$app.seller_desk.marked_paid, w.part(A).order_hold]).toEqual([0, 'order_unpaid']);
  });
  it('nor when it is voided', async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 100)]);
    w.failOnce(() => true);
    await w.settle();
    w.void(oid);
    w.ship(oid, 0);
    await w.days(40);
    expect(w.got('acct_1')).toBe(0);
  });
});

describe('a transfer reversed by hand in Stripe', () => {
  const paidOut = async () => {
    const w = world(TEN);
    const oid = w.place([line(PA, 100)]);
    await w.settle();
    w.ship(oid, 0);
    await w.days(8);
    expect(w.got('acct_1')).toBe(9000);
    return { w, oid, byHand: (amount: number) => { w.stripe.reversals.push({ id: 'trr_hand', transfer: w.stripe.transfers[0]!.id, amount }); w.stripe.accounts.acct_1! -= amount; } };
  };
  it('in part, for the refund that follows, counts for it', async () => {
    const { w, oid, byHand } = await paidOut();
    byHand(4500);
    w.refund(oid, 50);
    await w.days(3);
    expect(w.got('acct_1')).toBe(4500); // half of what they were due
  });
  it('and too much of it: the seller gets the rest, or is shown as owed', async () => {
    const { w, oid, byHand } = await paidOut();
    byHand(9000);
    w.refund(oid, 10);
    await w.days(40);
    expect([w.got('acct_1'), w.part(A).pay_status]).toEqual([8100, 'paid']);
  });
});

describe('an order of the store’s own items', () => {
  it('a seller’s item added and paid is divided, also when the run stops after writing the part', async () => {
    const w = world(TEN);
    const oid = w.place([line(PS, 100)]);
    await w.settle();
    w.add(oid, line(PB, 50)); w.order(oid).items.at(-1).delivery = null; // a download
    w.failOnce((m, url, data) => m === 'PUT' && url.includes('/orders/') && data?.$app?.seller_desk?.split === true);
    await w.settle();
    expect(w.part(B).order_hold).toBe('order_unpaid');
    w.pay(oid, 50); // paid within the minute, before the run is tried again
    await w.days(40);
    expect([w.part(B).order_hold ?? null, w.got('acct_2') > 0]).toEqual([null, true]);
  });
});

// A few seconds' worth. For a longer search raise COUNT and move FROM: a failure prints every kind with its seeds, and the
// shortest history of the first three. Two in ten thousand fail for a refund made in the middle of a run, where who pays is
// open to discussion.
describe('random histories end as worked out', () => {
  const [FROM, COUNT] = [6_000_000, 150];
  const MIXES: [string, Mix][] = [['every kind of step', {}], ['without trouble', { trouble: false }], ['runs killed, answers lost, Stripe empty', { storm: true }], ['without trouble or disputes', { trouble: false, disputes: false }]];
  it.each(MIXES.map(([name, mix], n) => [name, mix, FROM + n * 100_000] as const))('%s', async (_, mix, from) => {
    const text = await batch(from, COUNT, mix, { calm: true });
    if (/, 0 fail/.test(text)) return;
    const shortest: string[] = [];
    for (const [, seed] of [...text.matchAll(/^\d+ × .*?: (\d+)/gm)].slice(0, 3)) { const h = { ...generate(Number(seed), mix), calm: true }; shortest.push(await report(await shrink(h, kindOf(await check(h))))); }
    throw new Error([text, ...shortest].join('\n\n'));
  }, 58_000);
});
