import { afterEach, describe, expect, it, vi } from 'vitest';
import { sellerRoute } from '../../frontend/lib/seller-area';
import { functionsApi } from '../../functions/lib/write';
import type { Obj } from '../../functions/lib/util';
import { fakeStripe } from '../helpers/fake-stripe';
import { fakeSwell, newId } from '../helpers/fake-swell';
import sellersModel from '../../models/sellers.json';
import orderCanceled from '../../notifications/order-canceled.json';
import orderLate from '../../notifications/order-late.json';
import changed from '../../notifications/seller-email-changed.json';

// Who is asking comes from Swell's signed context, which these tests stand in for; the rest of ./swell is the real file
const who = vi.hoisted(() => ({ context: {} as any, backend: null as any }));
vi.mock('../../frontend/lib/swell', async (original) => ({ ...(await original<typeof import('../../frontend/lib/swell')>()), storefrontContext: async () => who.context, backendOf: () => who.backend }));

afterEach(() => vi.restoreAllMocks());
const id = (c: string) => c.repeat(24);
const [A, B, DEPT, PAGE, LAMP, ROPE, MINE, THEIRS, O, PIC, HERS] = [id('a'), id('b'), id('d'), id('e'), id('1'), id('2'), id('3'), id('4'), id('c'), id('5'), id('6')];
const SELLERS = 'apps/seller_desk/sellers';
const SO = 'apps/seller_desk/seller-orders';
const APPLICATIONS = 'apps/seller_desk/applications';
const JPEG = Uint8Array.from('\xff\xd8\xff\xe0 a photo', (c) => c.charCodeAt(0));
const LISTING = { name: 'Harbor lamp', description: 'Solid brass, made by hand.', department_id: DEPT, images: [{ id: PIC }], price: 50, sku: 'H1', stock: 5 };
const APPLY = { shop_name: 'Kelp & Co', contact_name: 'Kim Dale', email: 'kim@example.com', country: 'us', sells: 'Dried kelp from the bay.' };
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();

interface Options { context?: Obj; seller?: Obj | null; account?: string | null; settings?: Obj; db?: Obj; fail?: (method: string, url: string) => Error | null }
// a visitor of their own each time: the limits on requests are per person
function setup(options: Options = {}) {
  const account = options.account === undefined ? newId() : options.account;
  const bank = fakeStripe();
  const line = (item_id: string, name: string) => ({ item_id, product_id: LAMP, name, ships: true, quantity: 2, canceled: 0, returned: 0, shipped: 0 });
  const part = (sid: string, seller_id: string, number: string, lines: Obj[]) => ({ id: sid, seller_id, order_id: O, number, order_number: '1042', status: 'to_ship', pay_status: 'waiting', currency: 'USD', amounts: { items: 50, commission: 5, net: 45, customer_total: 55 }, transferred: 0, owed: 0, date_ordered: new Date().toISOString(), buyer: { name: 'Ana Ruiz' }, lines });
  const fake = fakeSwell({ settings: options.settings, stripe: bank.handle, fail: options.fail, store: { name: 'Boardwalk', currency: 'USD', locale: 'en-US' }, db: {
    accounts: account ? [{ id: account, name: 'Kim Dale', first_name: 'Kim', email: 'kim@example.com', password: 'hash' }] : [],
    [SELLERS]: [
      ...(options.seller === null ? [] : [{ id: A, account_id: account, name: 'North Pier', slug: 'north-pier', sku_prefix: 'NORTH-PIER', status: 'active', email: 'np@example.com', category_id: PAGE, listings_state: 'open:North Pier', stripe: { account_id: 'acct_secret', ready: true }, ...options.seller }]),
      { id: B, account_id: id('9'), name: 'Bosun', slug: 'bosun', sku_prefix: 'BOSUN', status: 'active', email: 'bosun@example.com' },
    ],
    [SO]: [part(MINE, A, '1042-1', [line('i1', 'Lamp')]), part(THEIRS, B, '1042-2', [line('i2', 'Rope')])],
    orders: [{ id: O, items: ['i1', 'i2'].map((i) => ({ id: i, product_id: LAMP, product_name: i, delivery: 'shipment', quantity: 2 })) }],
    products: [[LAMP, 'Lamp', A], [ROPE, 'Rope', B]].map(([pid, name, seller_id]) => ({ id: pid, name, slug: name!.toLowerCase(), price: 20, currency: 'USD', active: true, $app: { seller_desk: { seller_id, listing_status: 'live' } } })),
    categories: [{ id: DEPT, name: 'Lighting', active: true }, { id: PAGE, name: 'North Pier', slug: 'the-pier', active: true, $app: { seller_desk: { seller_id: A } } }],
    ':files': [{ id: PIC, url: 'https://cdn/1.jpg', seller_desk_seller_id: A }, { id: HERS, url: 'https://cdn/2.jpg', seller_desk_seller_id: B }], ...options.db,
  } });
  const context = { appId: 'seller_desk', environmentId: 'test', surface: 'storefront', accountId: account, clientIp: newId(), accessToken: 'app-access-token', storefrontHost: 'shop.example', mode: 'live', ...options.context };
  const ask = async (path: string, init: RequestInit = {}) => {
    Object.assign(who, { context, backend: functionsApi(fake.swell) });
    const response = await sellerRoute(new Request(`https://shop.example/.swell/apps/seller_desk/seller/${path}`, init));
    const text = await response.clone().text();
    return { status: response.status, headers: response.headers, text, body: (text.startsWith('{') ? JSON.parse(text) : null) as Obj };
  };
  return {
    fake, bank, account, me: () => fake.find(SELLERS, A)!, get: (path: string) => ask(path), ask,
    post: (path: string, body: unknown = {}, type = 'application/json') => ask(path, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) }),
    picture: (path = 'image', body: Uint8Array = JPEG, type = 'image/jpeg') => ask(path, { method: 'POST', headers: { 'content-type': type }, body: body as BodyInit }),
  };
}
const READS = ['home', 'orders', `orders/${MINE}`, 'listings', 'departments', `listings/${LAMP}`, 'payments', 'payments.csv'];
const WRITES = [`orders/${MINE}/ship`, `orders/${MINE}/cancel`, 'listings', `listings/${LAMP}`, `listings/${LAMP}/quick`, `listings/${LAMP}/action`, 'import', 'profile', 'away', 'stripe', 'stripe/dashboard', 'stripe/refresh'];
const SHIP = { key: 'abcdef12-3456', items: [{ item_id: 'i1', quantity: 2 }] };

describe('where a visitor stands', () => {
  const states = async (options: Options) => (await setup(options).get('me')).body;
  const applied = (more: Obj, account = newId()): Options => ({ seller: null, account, db: { [APPLICATIONS]: [{ id: 'x1', account_id: account, shop_name: 'Kelp & Co', date_created: '2027-01-02T00:00:00.000Z', ...more }] } });
  it('a guest learns what selling costs, and nothing about anyone', async () => {
    const t = setup({ account: null });
    const { status, body, headers } = await t.get('me');
    expect(status).toBe(200);
    expect(headers.get('cache-control')).toBe('private, no-store');
    expect(body).toMatchObject({ state: 'guest', store: { name: 'Boardwalk', currency: 'USD' }, sell: { open: true, commission: 10 }, account: null, application: null, seller: null, review: null });
    expect([...t.fake.reads('/accounts'), ...t.fake.reads(`/${APPLICATIONS}`), ...t.fake.reads(`/${SELLERS}`)]).toHaveLength(0);
  });
  it('a customer can apply, then waits, then hears', async () => {
    expect(await states({ seller: null })).toMatchObject({ state: 'apply', account: { first_name: 'Kim', email: 'kim@example.com' }, application: null, seller: null });
    expect(await states(applied({ status: 'new' }))).toMatchObject({ state: 'review', application: { shop_name: 'Kelp & Co', reason: null } });
    // approved this second: the shop is still being made
    expect(await states(applied({ status: 'approved' }))).toMatchObject({ state: 'review', seller: null });
    expect(await states(applied({ status: 'declined', decline_reason: 'Not a fit' }))).toMatchObject({ state: 'declined', application: { reason: 'Not a fit' } });
  });
  it('a seller gets their shop, without what’s only the store’s to know', async () => {
    const t = setup({ seller: { note: 'Watch this one', commission_rate: 5 }, settings: { stripe: { stripe_key: 'rk_test_verysecret' } } });
    const { body, text } = await t.get('me');
    expect(body).toMatchObject({ state: 'seller', seller: { id: A, name: 'North Pier', slug: 'the-pier', status: 'active', commission_rate: 5, stripe: { ready: true } } });
    for (const secret of ['acct_secret', 'verysecret', 'app-access-token', 'hash', 'Watch this one', 'Bosun']) expect(text).not.toContain(secret);
  });
  it('a suspended seller sees why, and a reopened one no longer does', async () => {
    expect(await states({ seller: { status: 'suspended', suspend_reason: 'Two late orders' } })).toMatchObject({ state: 'seller', seller: { status: 'suspended', suspend_reason: 'Two late orders' } });
    expect(await states({ seller: { status: 'active', suspend_reason: 'Two late orders' } })).toMatchObject({ seller: { suspend_reason: null } });
    expect(await states({ seller: { status: 'closed' } })).toMatchObject({ state: 'seller', seller: { status: 'closed' } });
  });
});

describe('someone without a shop', () => {
  const visitors: [string, () => Options, number, RegExp][] = [
    ['a guest', () => ({ account: null, seller: { account_id: null } }), 401, /Sign in/],
    ['a customer', () => ({ seller: { account_id: id('8') } }), 403, /don’t have a shop/],
    ['an applicant', () => { const account = newId(); return { account, seller: { account_id: id('8') }, db: { [APPLICATIONS]: [{ id: 'x1', account_id: account, status: 'new' }] } }; }, 403, /don’t have a shop/],
  ];
  it.each(visitors)('%s sees and changes nothing', async (_, options, status, why) => {
    const t = setup(options());
    for (const path of READS) expect(await t.get(path), path).toMatchObject({ status, body: { error: expect.stringMatching(why) } });
    for (const path of WRITES) expect(await t.post(path, { ...LISTING, ...SHIP, seller_id: A, account_id: id('8') }), path).toMatchObject({ status, body: { error: expect.stringMatching(why) } });
    expect((await t.picture()).status).toBe(status);
    expect(t.fake.writes()).toHaveLength(0);
  });
});

describe('applying', () => {
  it('needs a customer, and is theirs whatever the form says', async () => {
    const guest = setup({ account: null, seller: null });
    expect((await guest.post('apply', { ...APPLY, account_id: id('8') })).body.errors._form).toMatch(/Sign in/);
    expect(guest.fake.writes()).toHaveLength(0);
    const t = setup({ seller: null });
    expect((await t.post('apply', { ...APPLY, account_id: id('8'), status: 'approved', commission_rate: 0 })).body).toEqual({ status: 'new' });
    expect(t.fake.db[APPLICATIONS]).toMatchObject([{ account_id: t.account, status: 'new', shop_name: 'Kelp & Co', country: 'US' }]);
    expect(t.fake.db[APPLICATIONS]![0]).not.toHaveProperty('commission_rate');
    expect((await t.get('me')).body.state).toBe('review');
    await t.post('apply', APPLY);
    expect(t.fake.db[APPLICATIONS]).toHaveLength(1);
  });
  it('isn’t for someone who has a shop, open or not', async () => {
    for (const status of ['active', 'suspended', 'closed']) expect((await setup({ seller: { status } }).post('apply', APPLY)).body.errors._form).toMatch(/already have a shop/);
  });
  it('stops after a few tries in a minute', async () => {
    const t = setup({ seller: null });
    for (let i = 0; i < 5; i++) expect((await t.post('apply', {})).body.errors).toHaveProperty('shop_name');
    expect(await t.post('apply', APPLY)).toMatchObject({ status: 429, body: { error: expect.stringMatching(/Wait a minute/) } });
    expect((await setup({ seller: null }).post('apply', APPLY)).status).toBe(200);
  });
});

describe('a seller with an open shop', () => {
  it('can open every page', async () => {
    const t = setup();
    for (const path of READS) expect((await t.get(path)).status, path).toBe(200);
    expect((await t.get('orders')).body.results).toMatchObject([{ id: MINE, number: '1042-1' }]);
    expect((await t.get('listings')).body.results).toMatchObject([{ id: LAMP, name: 'Lamp' }]);
    expect((await t.get('departments')).body.results).toMatchObject([{ id: DEPT, name: 'Lighting' }]);
    expect((await t.get(`listings/${LAMP}`)).body).toMatchObject({ id: LAMP, name: 'Lamp' });
    for (const page of ['banana', '-1', '0', '1e999']) expect((await t.get(`listings?page=${page}`)).status, page).toBe(200);
  });
  it('can’t reach what’s another seller’s', async () => {
    const t = setup();
    for (const path of [`orders/${THEIRS}`, `listings/${ROPE}`, `orders/${id('0')}`]) expect(await t.get(path)).toMatchObject({ status: 404, body: { error: expect.stringMatching(/isn’t yours/) } });
    for (const [path, body] of [[`orders/${THEIRS}/ship`, { ...SHIP, items: [{ item_id: 'i2', quantity: 1 }] }], [`orders/${THEIRS}/cancel`, { reason: 'x', items: [{ item_id: 'i2', quantity: 1 }] }], [`listings/${ROPE}`, LISTING], [`listings/${ROPE}/quick`, { price: 1 }], [`listings/${ROPE}/action`, { action: 'delete' }], ['profile', { logo: { id: HERS } }]] as const) {
      expect((await t.post(path, body)).body, path).toHaveProperty('errors');
    }
    // an item of the same order that another seller sends
    expect((await t.post(`orders/${MINE}/ship`, { ...SHIP, items: [{ item_id: 'i2', quantity: 1 }] })).body.errors).toHaveProperty('items');
    expect([...t.fake.writes('/products'), ...t.fake.writes('/shipments'), ...t.fake.writes('/orders'), ...t.fake.writes(`/${SELLERS}`), ...t.fake.writes(`/${SO}/${THEIRS}`)]).toHaveLength(0);
  });
  it('gets a 404 for addresses and methods that aren’t there', async () => {
    const t = setup();
    for (const path of ['', 'nothing', 'orders/ship', `listings/${LAMP}/nothing`, 'image', 'apply', 'away']) expect((await t.get(path)).status, path).toBe(404);
    for (const path of ['', 'me', 'home', 'orders', 'payments.csv', `orders/${MINE}`]) expect((await t.post(path)).status, path).toBe(404);
    expect(t.fake.writes()).toHaveLength(0);
  });
  // `constructor` is JavaScript's own function on every object, which gives back the call it's handed
  it('never gets the store’s keys', async () => {
    const t = setup({ settings: { stripe: { stripe_key: 'rk_test_1234567890' } } });
    for (const { status, text } of [await t.get('constructor'), await t.post('constructor')]) {
      expect(text).not.toContain('rk_test_1234567890');
      expect(text).not.toContain('app-access-token');
      expect(status).toBe(404);
    }
  });
  it('sends a listing in, as their own and for review', async () => {
    const t = setup({ settings: { sellers: { listing_review: 'all' } } });
    const { body } = await t.post('listings', { ...LISTING, submit: true, seller_id: B, active: true, listing_status: 'live', $app: { seller_desk: { seller_id: B, listing_status: 'live' } } });
    expect(body).toMatchObject({ status: 'in_review' });
    expect(t.fake.find('products', body.id)).toMatchObject({ active: false, sku: 'NORTH-PIER-H1', currency: 'USD', $app: { seller_desk: { seller_id: A, listing_status: 'in_review' } } });
    expect((await t.post(`listings/${body.id}/action`, { action: 'withdraw' })).body).toEqual({ status: 'draft' });
    expect((await t.post(`listings/${LAMP}/quick`, { price: 24 })).body).toMatchObject({ row: { price: 24 } });
  });
  it('ships an order', async () => {
    const t = setup();
    expect((await t.post(`orders/${MINE}/ship`, SHIP)).body).toEqual({ ok: true });
    expect((await t.get(`orders/${MINE}`)).body).toMatchObject({ status: 'shipped' });
    expect(t.fake.db.shipments).toMatchObject([{ order_id: O, $app: { seller_desk: { seller_id: A } } }]);
  });
  it('changes the words of their shop, and nothing the store decides', async () => {
    const t = setup();
    const { body } = await t.post('profile', { about: 'Brass lamps.', logo: { id: PIC }, id: B, status: 'closed', commission_rate: 0, hold_days: 0, account_id: id('9'), sku_prefix: 'X', stripe: { ready: true, account_id: 'acct_mine' } });
    expect(body.seller).toMatchObject({ id: A, about: 'Brass lamps.', commission_rate: 10 });
    expect(t.me()).toMatchObject({ status: 'active', account_id: t.account, sku_prefix: 'NORTH-PIER', logo: { id: PIC }, stripe: { account_id: 'acct_secret' } });
    for (const field of ['commission_rate', 'hold_days']) expect(t.me()).not.toHaveProperty(field);
    expect((await t.post('profile', { name: '' })).body.errors).toHaveProperty('name');
  });
  it('can’t take another shop’s name', async () => {
    const t = setup();
    expect((await t.post('profile', { name: 'BOSUN', about: 'Brass lamps.' })).body.errors.name).toMatch(/Another shop here has this name/);
    expect(t.fake.writes()).toHaveLength(0);
    expect((await t.post('profile', { name: 'North-Pier' })).body.seller).toMatchObject({ name: 'North-Pier' });
    // two shops the store let have one name can still save their pages
    expect((await setup({ seller: { name: 'Bosun' } }).post('profile', { name: 'Bosun', about: 'Brass lamps.' })).body.seller).toMatchObject({ about: 'Brass lamps.' });
  });
  it('has the old address told when their email address changes', async () => {
    const t = setup();
    await t.post('profile', { email: 'NP@example.com', about: 'Brass lamps.' });
    expect(t.me()).not.toHaveProperty('previous_email');
    await t.post('profile', { email: 'orders@example.com', previous_email: 'someone@example.com' });
    // written plainly: Swell raises an app's events for nothing else
    expect(t.fake.writes(`/${SELLERS}`).at(-1)!.data).toEqual({ email: 'orders@example.com', previous_email: 'np@example.com' });
    // the event that sends the email, once for every change
    expect(sellersModel.events.types.find((e) => e.id === changed.event)!.conditions).toEqual({ $data: { previous_email: { $exists: true } } });
    expect(changed).toMatchObject({ collection: 'sellers', contact: 'previous_email', repeat: true });
    // an order placed before the change keeps the address of that day; what's sent about it later goes to the new one
    for (const email of [orderLate, orderCanceled]) expect(email.contact).toBe('seller.email');
  });
  it('goes away and comes back', async () => {
    const t = setup();
    expect((await t.post('away', { away: true, until: '2020-01-01' })).body.errors).toHaveProperty('until');
    expect((await t.post('away', { away: true, until: tomorrow(), message: 'Gone sailing' })).body.seller).toMatchObject({ status: 'away', away_message: 'Gone sailing' });
    expect((await t.post('away', { away: false })).body.seller).toMatchObject({ status: 'active', away_until: null, away_message: '' });
  });
  it('sets up payments, once the store has', async () => {
    const back = { return_to: 'https://shop.example/seller', country: 'US' };
    const early = setup({ seller: { stripe: null } });
    for (const path of ['stripe', 'stripe/dashboard', 'stripe/refresh']) expect((await early.post(path, back)).body.errors._form).toMatch(/hasn’t finished setting up payments/);
    const t = setup({ seller: { stripe: null }, settings: { stripe: { stripe_key: 'rk_test_1234567890' } } });
    expect((await t.post('stripe', back)).body.url).toMatch(/^https:\/\/connect\.stripe\.com\//);
    expect((await t.post('stripe/refresh')).body.seller.stripe).toMatchObject({ started: true, ready: false, due: 1 });
    expect((await t.post('stripe/dashboard')).body.url).toMatch(/^https:\/\/connect\.stripe\.com\//);
  });
  it('downloads their own payments', async () => {
    const { headers, text } = await setup().get('payments.csv');
    expect([headers.get('content-type'), headers.get('content-disposition'), headers.get('cache-control')]).toEqual(['text/csv; charset=utf-8', 'attachment; filename="payments.csv"', 'private, no-store']);
    expect(text).toContain('1042-1');
    expect(text).not.toContain('1042-2');
    expect((await setup().get('payments.csv?from=2020-01-01&to=2020-02-01')).text).not.toContain('1042-1');
  });
  it('downloads them also when a day in the address doesn’t exist', async () => {
    for (const asked of ['from=2027-13-45', 'to=2027-00-00', 'from=2027-13-45&to=yesterday']) expect(await setup().get(`payments.csv?${asked}`)).toMatchObject({ status: 200, text: expect.stringContaining('1042-1') });
  });
  it('imports a few rows at a time', async () => {
    const t = setup();
    const { body } = await t.post('import', { rows: Array.from({ length: 9 }, (_, i) => ({ name: `Row ${i}`, sku: `R${i}`, price: '12.50', department: 'lighting' })) });
    expect(body.results).toHaveLength(5);
    expect(body.results[0]).toMatchObject({ made: true, notes: [] });
    expect(t.fake.db.products!.filter((p) => p.name.startsWith('Row'))).toHaveLength(5);
    expect(t.fake.db.products!.filter((p) => p.name.startsWith('Row') && (p.active || p.$app.seller_desk.seller_id !== A))).toHaveLength(0);
    expect((await t.post('import', { rows: 'all' })).body).toEqual({ results: [] });
  });
  it('imports the other rows when one breaks, and none of them twice when they’re sent again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let broken = '/products';
    const t = setup({ fail: (method, url) => (method === 'POST' && url === broken && t.fake.db.products!.length === 3 ? new Error('ETIMEDOUT 10.0.0.7') : null) });
    // no SKU to find them by
    const rows = ['First', 'Second', 'Third'].map((name, i) => ({ name, price: '10', stock: '2', key: `0f8fad5b-d9cb-469f-a165-${i}` }));
    const { body, text } = await t.post('import', { rows });
    expect(body.results).toMatchObject([{ made: true }, { errors: { _form: expect.stringMatching(/Look for it in your listings/) } }, { errors: {} }]);
    expect(text).not.toContain('10.0.0.7');
    broken = '';
    expect((await t.post('import', { rows })).body.results).toMatchObject([{ made: true }, { made: true }, { made: true }]);
    expect(t.fake.db.products!.slice(2).map((p) => [p.name, p.stock_level])).toEqual([['First', 2], ['Second', 2], ['Third', 2]]);
  });
});

describe('a picture', () => {
  it('is stored as the seller’s, with its size', async () => {
    const t = setup();
    const { body } = await t.picture('image?w=800.7&h=600');
    expect(body.file).toEqual({ id: expect.any(String), url: expect.stringMatching(/photo\.jpg$/), width: 800, height: 600 });
    expect(t.fake.find(':files', body.file.id)).toMatchObject({ seller_desk_seller_id: A });
    expect((await t.post('profile', { banner: { id: body.file.id } })).body).toHaveProperty('seller');
  });
  it('is refused when it’s empty, too large or of another kind', async () => {
    const t = setup();
    for (const type of ['text/plain', 'image/svg+xml', 'application/json', 'multipart/form-data']) expect((await t.picture('image', JPEG, type)).status, type).toBe(415);
    expect((await t.picture('image', new Uint8Array(0))).status).toBe(413);
    expect((await t.picture('image', new Uint8Array(1_000_001))).status).toBe(413);
    expect(t.fake.writes()).toHaveLength(0);
  });
  it('says so when it isn’t really one', async () => {
    const t = setup();
    expect(await t.picture('image', Uint8Array.from('\x00\x00\x00\x18ftypheic', (c) => c.charCodeAt(0)))).toMatchObject({ status: 415, body: { error: 'This isn’t a picture we can use. Add a JPG, PNG or WebP.' } });
    expect(t.fake.writes()).toHaveLength(0);
  });
});

describe('a shop the store has closed', () => {
  const closed = [[`listings/${LAMP}`, LISTING], ['listings', LISTING], [`listings/${LAMP}/quick`, { price: 1 }], [`listings/${LAMP}/action`, { action: 'hide' }]] as const;
  it('can’t sell or go away, but reads everything', async () => {
    for (const status of ['suspended', 'closed']) {
      const t = setup({ seller: { status } });
      for (const path of READS) expect((await t.get(path)).status, `${status} ${path}`).toBe(200);
      for (const [path, body] of closed) expect((await t.post(path, body)).body.errors._form, `${status} ${path}`).toMatch(/shop is (closed|paused)/);
      const rows = await t.post('import', { rows: [{ name: 'Lamp', price: '5' }] });
      expect((rows.body.errors ?? rows.body.results[0].errors)._form).toMatch(/shop is (closed|paused)/);
      expect((await t.post('away', { away: false })).body.errors._form).toMatch(/isn’t open/);
      expect(t.fake.writes().filter((w) => !w.url.startsWith('/apps/seller_desk/locks'))).toHaveLength(0);
      expect(t.me().status).toBe(status);
    }
  });
  it('stays closed whatever the seller sends at the same moment', async () => {
    // a request that was begun while the shop was open, and is finished after
    for (const [path, sent, why] of [['away', '{"away":false}', /isn’t open/], [`listings/${LAMP}/quick`, '{"price":1}', /shop is closed/]] as const) {
      const t = setup({ seller: { status: 'away' } });
      let finish = () => {};
      const body = new ReadableStream({ start(c) { finish = () => { c.enqueue(new TextEncoder().encode(sent)); c.close(); }; } });
      const slow = t.ask(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body, duplex: 'half' } as RequestInit);
      await new Promise((r) => setTimeout(r, 20));
      t.me().status = 'suspended';
      finish();
      expect((await slow).body.errors._form, path).toMatch(why);
      expect(t.me().status).toBe('suspended');
    }
    // the store is suspending them right now, and holds the lock while it does
    const late = setup({ seller: { status: 'away' }, db: { 'apps/seller_desk/locks': [{ id: 'l1', key: `seller:${A}`, date_created: new Date().toISOString() }] } });
    const answer = late.post('away', { away: false });
    await new Promise((r) => setTimeout(r, 20));
    late.me().status = 'suspended';
    late.fake.db['apps/seller_desk/locks']!.length = 0;
    expect((await answer).body.errors._form).toMatch(/isn’t open/);
    expect(late.me().status).toBe('suspended');
  });
  it('still sends the orders it has', async () => {
    for (const status of ['suspended', 'closed']) {
      const t = setup({ seller: { status } });
      expect((await t.post(`orders/${MINE}/ship`, { ...SHIP, items: [{ item_id: 'i1', quantity: 1 }] })).body).toEqual({ ok: true });
      expect((await t.post(`orders/${MINE}/cancel`, { reason: 'Out of stock', items: [{ item_id: 'i1', quantity: 1 }] })).body).toEqual({ ok: true });
    }
  });
  it('can finish with Stripe once closed, to be paid what it’s owed', async () => {
    const t = setup({ seller: { status: 'closed', stripe: null }, settings: { stripe: { stripe_key: 'rk_test_1234567890' } } });
    expect((await t.post('stripe', { return_to: 'https://shop.example/seller', country: 'US' })).body.url).toMatch(/^https:\/\/connect\.stripe\.com\//);
  });
  it('adds no pictures and starts no payments while suspended', async () => {
    const t = setup({ seller: { status: 'suspended' }, settings: { stripe: { stripe_key: 'rk_test_1234567890' } } });
    expect((await t.picture()).body.errors._form).toMatch(/shop is closed/);
    expect((await t.post('stripe', { return_to: 'https://shop.example/seller' })).body.errors._form).toMatch(/shop is closed/);
    expect(t.fake.writes()).toHaveLength(0);
    expect(t.bank.state.calls).toHaveLength(0);
  });
});

describe('requests that don’t come from the seller area', () => {
  it('are refused unless they’re JSON, which another site can’t send', async () => {
    const t = setup();
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) expect((await t.post('profile', { about: 'Hacked' }, type)).status, type).toBe(415);
    for (const body of ['{', '[]', 'null', '"x"', '']) expect((await t.ask('profile', { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status, body).toBe(400);
    expect((await t.post('profile', { about: 'x'.repeat(200_001) })).status).toBe(413);
    expect(t.fake.writes()).toHaveLength(0);
  });
  it('stop after many in a minute, for that person only', async () => {
    const t = setup();
    for (let i = 0; i < 60; i++) await t.picture('image', JPEG, 'text/plain');
    expect((await t.picture()).status).toBe(429);
    // saving isn't held up by many pictures until twice as many
    expect((await t.post('profile', { about: 'Brass lamps.' })).status).toBe(200);
    expect((await setup().picture()).status).toBe(200);
  });
});

describe('when something breaks', () => {
  it('says so without showing what', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const t = setup({ fail: (_, url) => (url === '/products' ? new Error('mongo at 10.0.0.7 refused store:token') : null) });
    expect(await t.get('listings')).toMatchObject({ status: 500, body: { error: 'Something went wrong. Please try again.' } });
    expect(log).toHaveBeenCalled();
  });
});

describe('the storefront a seller’s emails link to', () => {
  it('is the one they applied on, not the store’s main one', async () => {
    const t = setup({ seller: null, context: { storefrontHost: 'boats--abc--preview.swell.store', mode: 'preview' } });
    expect((await t.post('apply', { ...APPLY, storefront_url: 'https://evil.example' })).status).toBe(200);
    expect(t.fake.db[APPLICATIONS]).toMatchObject([{ storefront_url: 'https://boats--abc--preview.swell.store' }]);
  });
  it('follows the seller to a new address, but not to a live store’s preview', async () => {
    const saved = async (storefront_url: string | null, context: Obj) => {
      const t = setup({ seller: { storefront_url }, context });
      await t.get('me');
      return t.me().storefront_url;
    };
    expect(await saved(null, {})).toBe('https://shop.example');
    expect(await saved('https://old.example', {})).toBe('https://shop.example');
    expect(await saved('https://old.example', { environmentId: undefined, mode: 'preview' })).toBe('https://old.example');
    expect(await saved(null, { environmentId: undefined, mode: 'preview' })).toBe('https://shop.example');
    expect(await saved('https://old.example', { storefrontHost: undefined })).toBe('https://old.example');
  });
  it('is in every email that sends a seller to their shop', () => {
    // @ts-expect-error Vite's own, which the tests run on
    const files: Record<string, string> = import.meta.glob('../../notifications/*.tpl', { query: '?raw', import: 'default', eager: true });
    const links = Object.values(files).flatMap((f) => f.match(/href="[^"]*\/seller[#"]/g) ?? []);
    expect(links).toHaveLength(6);
    for (const l of links) expect(l).toMatch(/storefront_url \| default: store\.url/);
  });
});
