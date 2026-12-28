// A function's client sends `null` in a filter as the four letters "null". A date filter reads that as a day in 1970 when
// the store hasn't chosen a time zone, so `retry_at: null` finds nothing. The fake is given the filter as it arrives there.
import { afterEach, describe, expect, it, vi } from 'vitest';
import dailyCheck from '../../../functions/daily-check';
import { settleSeller } from '../../../functions/lib/payouts';
import { readSettings } from '../../../functions/lib/settings';
import { stripeClient } from '../../../functions/lib/stripe';
import { functionsApi } from '../../../functions/lib/write';
import { HOUR_MS, type Obj } from '../../../functions/lib/util';
import { fakeStripe } from '../../helpers/fake-stripe';
import { fakeSwell, requestFor } from '../../helpers/fake-swell';

afterEach(() => vi.restoreAllMocks());

const SELLER = 'a'.repeat(24);
const SO = 'apps/seller_desk/seller-orders';
const at = (ms: number) => new Date(ms).toISOString();
const DATES = new Set(['retry_at', 'late_at', 'payable_at', 'ship_by']);

// what a filter sent by swell-function-wrapper.js is once a store without a time zone has read it
const arrived = (v: any, field = ''): any => {
  if (v === null) return DATES.has(field) ? at(0) : 'null';
  if (Array.isArray(v)) return v.map((x) => arrived(x, field));
  if (typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, arrived(x, k.startsWith('$') ? field : k)]));
  return v;
};
function store(db: Record<string, Obj[]>, stripe?: any) {
  const fake = fakeSwell({ db, stripe });
  const get = fake.swell.get.bind(fake.swell) as any;
  (fake.swell as any).get = (url: string, query?: Obj) => get(url, query ? arrived(query) : query);
  return fake;
}

describe('in a store without a time zone', () => {
  it('pays a seller what is due', async () => {
    const now = Date.now();
    const stripe = fakeStripe({ charges: { ch_1: { amount: 6000 } } });
    const fake = store({
      [SO]: [{ id: 'o1', seller_id: SELLER, order_id: 'order-1', order_number: '1001', currency: 'USD', amounts: { net: 54 }, status: 'shipped', pay_status: 'waiting', payable_at: at(now - HOUR_MS), needs_settle: true, transferred: 0, owed: 0, date_created: at(now - 48 * HOUR_MS) }],
      payments: [{ id: 'p1', order_id: 'order-1', transaction_id: 'ch_1', success: true, captured: true }],
      'apps/seller_desk/transfers': [],
      'apps/seller_desk/sellers': [{ id: SELLER, name: 'North Pier', status: 'active', stripe: { account_id: 'acct_1', ready: true } }],
    }, stripe.handle);
    await settleSeller({ swell: functionsApi(fake.swell), stripe: stripeClient('rk_test_x'), settings: readSettings({}), now, timeLeft: () => 60_000 }, fake.find('apps/seller_desk/sellers', SELLER)!);
    expect(stripe.state.transfers.map((t) => t.amount)).toEqual([5400]);
  });
  it('finds what was missed in the daily check', async () => {
    const now = Date.now();
    const fake = store({
      [SO]: [{ id: 'o1', seller_id: SELLER, status: 'to_ship', ship_by: at(now - 13 * HOUR_MS), pay_status: 'waiting', payable_at: null, needs_settle: true }],
      'apps/seller_desk/sellers': [{ id: SELLER, status: 'active' }],
      orders: [],
    });
    await dailyCheck(requestFor(fake, {}) as any);
    expect({ late: !!fake.find(SO, 'o1')!.late_at, settles: !!fake.find('apps/seller_desk/sellers', SELLER)!.settle_at }).toEqual({ late: true, settles: true });
  });
});
