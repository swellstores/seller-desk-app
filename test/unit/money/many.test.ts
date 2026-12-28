// Sellers and stores with more than a thousand of something
import { afterEach, describe, expect, it, vi } from 'vitest';
import { homeView, paymentsCsv, totalsOf } from '../../../functions/lib/area';
import { readSettings } from '../../../functions/lib/settings';
import { functionsApi } from '../../../functions/lib/write';
import { DAY_MS, type Obj } from '../../../functions/lib/util';
import { fakeSwell } from '../../helpers/fake-swell';

const A = 'a'.repeat(24);
const NOW = Date.parse('2027-01-06T12:00:00Z');

afterEach(() => vi.restoreAllMocks());
const SO = 'apps/seller_desk/seller-orders';
const part = (i: number, more: Obj = {}) => ({ id: String(i).padStart(24, '0'), number: `${i}-1`, seller_id: A, status: 'shipped', pay_status: 'waiting', currency: 'USD', date_ordered: new Date(NOW - (i % 9) * DAY_MS).toISOString(), payable_at: new Date(NOW + DAY_MS).toISOString(), transferred: 0, owed: 0, amounts: { items: 1, net: 1, customer_total: 1 }, lines: [], ...more });

describe('a seller with 1200 orders in ten days', () => {
  const fake = () => fakeSwell({ db: { [SO]: Array.from({ length: 1200 }, (_, i) => part(i)) } });
  it('home counts them all in the last 30 days', async () => {
    const home = await homeView(functionsApi(fake().swell), readSettings({}), { id: A }, NOW);
    expect(home.sales).toMatchObject({ orders: 1200, total: 1200 });
  });
  it('the amount on its way counts them all', async () => {
    expect((await totalsOf(functionsApi(fake().swell), A))[0]!.upcoming).toBe(1200);
  });
});
it('a statement has every order, or isn’t made at all', async () => {
  const fake = fakeSwell({ db: { [SO]: Array.from({ length: 10_001 }, (_, i) => part(i, { date_ordered: new Date(NOW - (i % 300) * DAY_MS).toISOString() })) } });
  const text = (from: number) => paymentsCsv(functionsApi(fake.swell), { id: A }, from, NOW + DAY_MS);
  expect(await text(NOW - 365 * DAY_MS)).toBeNull();
  const some = (await text(NOW - 200 * DAY_MS))!.trim().split('\r\n').slice(1);
  expect(new Set(some).size).toBe(fake.db[SO]!.filter((o) => Date.parse(o.date_ordered) >= NOW - 200 * DAY_MS).length);
});
