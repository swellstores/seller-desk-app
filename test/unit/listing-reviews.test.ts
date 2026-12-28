import { afterEach, describe, expect, it, vi } from 'vitest';
import { decideListing, reviewDetail } from '../../functions/lib/admin';
import type { Fake } from '../helpers/fake-swell';
import { A, bodyFrom, DEPT, DEPT2, LAMP, NOW, PAGE, setup } from '../helpers/listing-setup';

afterEach(() => vi.restoreAllMocks());
// Swell refuses a product whose primary category is gone
const likeSwell = (fake: () => Fake) => (method: string, url: string, data?: any) => (
  (method === 'PUT' || method === 'POST') && /^\/products(\/|$)/.test(url) && data?.category_id && !fake().find('categories', data.category_id)
    ? Object.assign(new Error(`Primary category '${data.category_id}' does not exist`), { status: 400, body: { category_id: { code: 'INVALID' } } }) : null);

describe('sellers', () => {
  it('a change can be approved after the store deleted the department it moves to', async () => {
    let fake: Fake;
    const t = setup({ listing_review: 'all' }, {}, { fail: (...a) => likeSwell(() => fake)(...a) });
    fake = t.fake;
    const { id: pid } = await t.save(null, { ...LAMP, submit: true }) as { id: string };
    await t.review(pid, 'approve');
    await t.save(pid, bodyFrom(await t.detail(pid), { department_id: DEPT2 }));
    t.fake.db.categories = t.fake.db.categories!.filter((c) => c.id !== DEPT2);
    const shown = await reviewDetail(t.swell, pid, null);
    await expect(decideListing(t.swell, pid, { decision: 'approve', stamp: shown!.stamp }, null, NOW)).resolves.toBeTruthy();
  });
  it('more than a thousand categories: every department can still be chosen', async () => {
    const pages = Array.from({ length: 1000 }, (_, i) => ({ id: String(i).padStart(24, 'f'), name: `Shop ${i}`, active: true, sort: i, $app: { seller_desk: { seller_id: String(i).padStart(24, 'a') } } }));
    const t = setup({ listing_review: 'none' }, {}, { db: { categories: [...pages, { id: DEPT, name: 'Lighting', active: true, sort: 5000 }, { id: PAGE, name: 'North Pier', active: true, sort: 5001, $app: { seller_desk: { seller_id: A } } }] } });
    expect((await t.save(null, { ...LAMP, submit: true })).errors).toBeUndefined();
  });
});

describe('taken down, then put back', () => {
  it('a listing that was still in review isn’t on sale without an approval', async () => {
    const t = setup({ listing_review: 'all' });
    const { id: pid } = await t.save(null, { ...LAMP, submit: true }) as { id: string };
    await decideListing(t.swell, pid, { decision: 'changes', note: 'More photos, please.' }, null, NOW);
    await t.save(pid, { name: 'Lamp', price: '' }); // the seller starts over: no price yet
    await decideListing(t.swell, pid, { decision: 'hide' }, null, NOW);
    await decideListing(t.swell, pid, { decision: 'show' }, null, NOW);
    const p = t.product(pid);
    expect({ on_sale: p.active, price: p.price }).toEqual({ on_sale: false, price: 0 });
  });
  it('a listing its seller had taken off sale stays off', async () => {
    const t = setup({ listing_review: 'none' });
    const { id: pid } = await t.save(null, { ...LAMP, submit: true }) as { id: string };
    await t.act(pid, 'hide');
    await decideListing(t.swell, pid, { decision: 'hide' }, null, NOW);
    await decideListing(t.swell, pid, { decision: 'show' }, null, NOW);
    expect(t.product(pid).active).toBe(false);
  });
});
