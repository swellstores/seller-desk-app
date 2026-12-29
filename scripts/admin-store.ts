// A marketplace in memory for scripts/admin-shots.mjs: the pages are answered by the app's real server code
// (frontend/lib/admin.ts) reading and writing this, so a screenshot shows what the store would, and a click does what it
// would. No network. Everyone here is made up.
import { workFor } from '../frontend/lib/admin';
import { functionsApi } from '../functions/lib/write';
import { fakeSwell } from '../test/helpers/fake-swell';

type Obj = Record<string, any>;
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString();
const hex = (kind: number, n: number) => `${kind.toString(16)}`.padStart(4, '0') + n.toString(16).padStart(20, '0');
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = <T,>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)]!;
const cents = (n: number) => Math.round(n * 100) / 100;
const photo = (what: string, n = 0) => `https://photos.test/${what}-${n}.svg`;
export const USER = hex(15, 1);

const ready = (n: number) => ({ account_id: `acct_1Standin${n}`, ready: true, details_submitted: true, payouts_enabled: true, due: [], disabled_reason: null, date_ready: day(-90), date_checked: day(-0.4) });
const PEOPLE = ['Ines Okafor', 'Tom Albrecht', 'Priya Shah', 'Marta Lind', 'Jon Reyes', 'Sam Whitlock', 'Aiko Mori', 'Dele Adeyemi', 'Ruth Castellanos', 'Noor Haddad', 'Pim de Vries', 'Clara Jensen'];
const SHOPS: [string, string, Obj][] = [
  ['North Pier Lighting', 'active', { logo: { id: 'l1', url: photo('logo', 1) }, about: 'We restore ship’s lamps and lanterns in a boathouse in Rockland, Maine. Everything is rewired, polished by hand and tested for a week before it leaves.', shipping_policy: 'Orders leave within two working days, packed in wood wool.', returns_policy: 'Send it back within 30 days, unused. We pay the postage if we got something wrong.', ships_from: 'Rockland, Maine', handling_days: 2 }],
  ['Bosun & Daughter', 'active', { logo: { id: 'l2', url: photo('logo', 2) }, commission_rate: 8 }], ['Kelp Row', 'active', {}], ['Third Shelf Ceramics', 'active', { logo: { id: 'l3', url: photo('logo', 3) } }], ['Alder & Rye', 'active', {}],
  ['The Very Long Name Chandlery and Marine Supply Company of Port Townsend', 'active', {}], ['Halyard Goods', 'away', { away_until: day(9), away_message: 'We’re at the boat show in Annapolis.' }], ['Copper Finch', 'active', {}], ['Saltbox Textiles', 'active', { stripe: { ...ready(9), ready: false, due: ['external_account', 'individual.verification.document'], disabled_reason: 'requirements.past_due' } }],
  ['Rook & Pawn', 'setup', { stripe: null }], ['Minnow Paper', 'setup', { stripe: { account_id: 'acct_1Standin11', ready: false, details_submitted: true, due: [], date_checked: day(-0.1) } }], ['Quick Deals 4U', 'suspended', { suspend_reason: 'Three orders in a row were never sent.' }],
];
const sellers = SHOPS.map(([name, status, more], i) => ({
  id: hex(1, i + 1), name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), sku_prefix: name.toUpperCase().replace(/[^A-Z0-9]+/g, '-').slice(0, 12), status, email: `hello@${name.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 14)}.example`, contact_name: PEOPLE[i], phone: '+1 555 0142', country: 'US', account_id: hex(9, i + 1),
  category_id: hex(5, 100 + i), stripe: ready(i + 1), date_active: status === 'setup' ? null : day(-200 + i * 14), date_created: day(-210 + i * 14), terms_accepted: day(-210 + i * 14), listing_review: 'default', commission_rate: null, hold_days: null, application_id: hex(2, 100 + i), internal_notes: i === 0 ? 'Met at the Portland fair. Wants to add furniture in the spring.' : null, ...more,
}));

const applications = [
  { shop_name: 'Pine & Rye Bakery Boxes', contact_name: 'Maya Lindqvist', email: 'maya@pineandrye.example', phone: '+1 503 555 0142', website: 'pineandrye.example', country: 'US', ships_from: 'Portland, Oregon', sells: 'Letterpress bakery boxes and paper bags, made to order in runs of 50. We’ve sold at markets for six years and have around 40 designs ready to list.\n\nMost things ship in two days; custom runs take two weeks.', date_created: day(-4) },
  { shop_name: 'North Pier Lighting', contact_name: 'Walt Greaves', email: 'walt@greaves.example', phone: '', website: '', country: 'CA', sells: 'Lamps', date_created: day(-3) },
  { shop_name: 'Tidewater Knits', contact_name: 'Ola Brennan', email: 'ola@tidewaterknits.example', phone: '+353 1 555 0199', website: 'https://www.tidewaterknits.example/shop/all', country: 'IE', ships_from: 'Galway', sells: 'Hand-knitted sweaters, hats and blankets in undyed Irish wool.', date_created: day(-1.2) },
  { shop_name: 'Mesa Leather', contact_name: 'Gil Ortega', email: 'gil@mesaleather.example', website: 'mesaleather.example', country: 'US', ships_from: 'Santa Fe, New Mexico', sells: 'Belts, bags and dog collars.', date_created: day(-0.2) },
  { shop_name: 'Discount Phone Cases', contact_name: 'R. Vance', email: 'rvance@example.com', country: 'US', sells: 'Phone cases', date_created: day(-30), status: 'declined', decline_reason: 'We only list handmade and restored goods.', date_reviewed: day(-29) },
].map((a: Obj, i) => ({ id: hex(2, i + 1), status: 'new', account_id: hex(9, 50 + (i === 3 ? 4 : i)), terms_accepted: i === 1 ? null : a.date_created, ...a }));
const approved = sellers.map((s, i) => ({ id: hex(2, 100 + i), shop_name: s.name, contact_name: s.contact_name, email: s.email, country: 'US', sells: 'Handmade goods.', status: 'approved', account_id: s.account_id, seller_id: s.id, date_created: day(-212 + i * 14), date_reviewed: day(-210 + i * 14), reviewed_by: `user:${USER}`, terms_accepted: day(-212 + i * 14) }));

const DEPARTMENTS = ['Lighting', 'Kitchen', 'Textiles', 'Desk and paper', 'Rope and hardware'].map((name, i) => ({ id: hex(5, i + 1), name, active: true, $app: { seller_desk: i === 1 ? { commission_rate: 12 } : {} } }));
const pages = sellers.map((s) => ({ id: s.category_id, name: s.name, slug: s.slug, active: s.status !== 'setup', $app: { seller_desk: { seller_id: s.id } } }));
const files: Obj[] = [];
const image = (what: string, n: number, caption = '') => {
  const f = { id: hex(6, files.length + 1), url: photo(what, n), width: 1200, height: 1200 };
  files.push(f);
  return { file: f, caption };
};
const html = (t: string) => t.split('\n\n').map((p) => (p.startsWith('- ') ? `<ul>${p.split('\n').map((l) => `<li>${l.slice(2)}</li>`).join('')}</ul>` : `<p>${p}</p>`)).join('');
let made = 0;
// options: { Size: ['Small', 'Large'] }; prices by version
function product(name: string, seller: number, price: number, what: string, more: { description?: string; department?: number; options?: Record<string, string[]>; prices?: number[]; stock?: number; images?: number; app?: Obj; active?: boolean } = {}): Obj {
  const n = ++made;
  const s = sellers[seller]!;
  const options = Object.entries(more.options ?? {}).map(([o, values], i) => ({ id: hex(7, n * 100 + i), name: o, variant: true, active: true, values: values.map((v, j) => ({ id: hex(7, n * 100 + i * 10 + j + 10), name: v })) }));
  const combos = options.reduce<Obj[][]>((all, o) => all.flatMap((c) => o.values.map((v) => [...c, v])), [[]]).filter((c) => c.length);
  return {
    id: hex(3, n), name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), price: more.prices ? Math.min(...more.prices) : price, currency: 'USD', sku: `${s.sku_prefix}-${100 + n}`, stock_tracking: true, stock_level: more.stock ?? 12, active: more.active ?? false, category_id: hex(5, (more.department ?? 0) + 1), attributes: { sold_by: s.name }, shipment_weight: 2,
    description: html(more.description ?? `${name}, made by hand in small runs. Each one is a little different.`), images: Array.from({ length: more.images ?? 3 }, (_, i) => image(what, i, i === 0 ? 'Front' : '')), options, date_created: day(-20), date_updated: day(-n / 10),
    variants: { results: combos.map((c, i) => ({ id: hex(8, n * 100 + i), name: c.map((v) => v.name).join(', '), option_value_ids: c.map((v) => v.id), price: more.prices?.[i] ?? null, sku: `${s.sku_prefix}-${100 + n}-${i + 1}`, stock_level: 4 + i * 3, active: i !== 3 })) },
    $app: { seller_desk: { seller_id: s.id, listing_status: 'in_review', date_submitted: day(-n * 0.7), ...more.app } },
  };
}
const LANTERN = 'A solid brass cargo lantern from a 1960s Danish freighter, stripped, polished by hand and rewired for the home.\n\nThe glass is the original ribbed globe. The patina under the handle is left as it was found.\n\n- Takes an E26 bulb up to 60 W\n- 6 ft cloth cord with an inline switch\n- Dry indoor places only';
const products = [
  product('Brass cargo lantern', 0, 185, 'lamp', { description: LANTERN, images: 4, active: true, options: { Finish: ['Polished', 'Aged'] }, prices: [185, 195] }),
  product('Manila dock line, 25 ft', 1, 42, 'rope', { department: 4, options: { Width: ['1/2 in', '5/8 in', '3/4 in'], Color: ['Natural', 'Black'] }, prices: [42, 44, 48, 52, 58, 61], description: 'Three-strand manila with a spliced eye at one end. Coiled and tied by hand.' }),
  product('Stoneware mug', 3, 34, 'mug', { department: 1, images: 5 }), product('Linen tea towels, set of three', 8, 28, 'cloth', { department: 2, images: 2 }),
  product('A small enamel pitcher with a hand-painted blue rim and a very long name that goes on', 2, 56, 'mug', { department: 1, images: 1 }), product('Bulkhead light', 0, 140, 'lamp', { app: { listing_status: 'live' }, active: true }), product('Oil lamp', 0, 88, 'lamp', { app: { listing_status: 'live' }, active: true }),
  ...([['Seaweed print, framed', 2, 62, 'cloth'], ['Stoneware bowl', 3, 38, 'mug'], ['Rye proofing basket', 4, 31, 'cloth'], ['Compass box', 5, 95, 'lamp'], ['Copper kettle', 7, 210, 'mug'], ['Wool throw', 8, 118, 'cloth']] as const).map(([name, s, price, what]) => product(name, s, price, what, { app: { listing_status: 'live' }, active: true })),
  product('Mooring cleat', 1, 24, 'rope', { department: 4, app: { listing_status: 'live' }, active: true }), product('Ink pad', 10, 9, 'cloth', { department: 3, images: 0, app: { listing_status: 'changes_requested', review_note: 'Please add photos.', date_reviewed: day(-2) } }), product('Miracle phone charger', 11, 5, 'mug', { app: { listing_status: 'hidden', hidden_by: 'store', review_note: 'We only list handmade and restored goods.', date_reviewed: day(-6) } }),
];
const lantern = products[0]!;
Object.assign(lantern.$app.seller_desk, {
  listing_status: 'live', changes_status: 'in_review', date_submitted: day(-5), pending_changes: {
    name: 'Polished brass cargo lantern', department_id: hex(5, 5), weight: 2.4, stock: null, lowest: 185,
    description: LANTERN.replace('a 1960s Danish freighter', 'a 1950s Danish freighter').replace('6 ft cloth cord', '8 ft cloth cord').replace('- Dry indoor places only', '- Dry indoor places only\n- Ships with a spare globe'),
    images: [image('lamp', 7, 'Lit, at dusk').file.id, lantern.images[0].file.id, lantern.images[2].file.id, lantern.images[3].file.id].map((id: string, i: number) => ({ id, caption: ['Lit, at dusk', 'Front view', '', ''][i] })),
    options: [{ name: 'Finish', values: ['Polished', 'Aged', 'Blackened'] }], versions: [{ key: 'blackened', price: 205, sku: 'BLK', stock: 3, active: true }],
  },
});
const reviews = [
  { product_id: lantern.id, decision: 'changes', note: 'Lovely piece. The second photo is out of focus, could you take it again?', user_id: hex(15, 2), date_created: day(-60) }, { product_id: lantern.id, decision: 'approve', user_id: USER, date_created: day(-58) },
  { product_id: products.at(-1)!.id, decision: 'hide', note: 'We only list handmade and restored goods.', user_id: USER, date_created: day(-6) },
].map((r, i) => ({ id: hex(10, i + 1), ...r }));

const BUYERS = ['Ada Park', 'Theo Marsh', 'Lucía Romero', 'Ben Osei', 'Hana Sato', 'Wren Calloway', 'Omar Farouk', 'Greta Holm'];
const GOODS: [string, number, string, number][] = [['Bulkhead light', 140, 'lamp', 0], ['Oil lamp', 88, 'lamp', 0], ['Mooring cleat', 24, 'rope', 1], ['Manila dock line, 25 ft', 48, 'rope', 1], ['Seaweed print, framed', 62, 'cloth', 2], ['Stoneware bowl', 38, 'mug', 3], ['Rye proofing basket', 31, 'cloth', 4], ['Copper kettle', 210, 'mug', 7], ['Wool throw', 118, 'cloth', 8]];
const orders: Obj[] = [];
const parts: Obj[] = [];
const transfers: Obj[] = [];
const refunds: Obj[] = [];
const shipments: Obj[] = [];
function order(ago: number, sells: { good: number; quantity?: number; part?: Obj }[], more: Obj = {}, app: Obj = {}): Obj {
  const n = orders.length + 1;
  const id = hex(11, n);
  const number = String(100600 + n);
  const lines = sells.map(({ good, quantity = 1, part }, i) => {
    const [name, price, what, s] = GOODS[good]!;
    const seller = sellers[s]!;
    const items = price * quantity;
    const shipping = part?.status === 'canceled' ? 0 : 8;
    const commission = cents(items * (seller.commission_rate ?? 10) / 100);
    const refund = part?.refund ?? 0;
    const net = part?.status === 'canceled' ? 0 : cents(items + shipping - commission - refund);
    const pid = hex(12, parts.length + 1);
    const item = `i${n}${i}`;
    const p = {
      id: pid, order_id: id, order_number: number, number: sells.length > 1 ? `${number}-${i + 1}` : number, seller_id: seller.id, seller_name: seller.name, currency: 'USD', status: 'to_ship', pay_status: 'waiting', transferred: 0, owed: 0, date_ordered: day(-ago), ship_by: day(-ago + 3), buyer: { name: BUYERS[n % BUYERS.length] },
      lines: [{ item_id: item, name, variant: good === 3 ? '5/8 in / Natural' : null, sku: `S-${good}${i}`, image: photo(what, good), price, quantity, canceled: part?.status === 'canceled' ? quantity : 0, returned: 0, shipped: part?.status === 'shipped' ? quantity : 0, ships: true, total: part?.status === 'canceled' ? 0 : items }],
      amounts: { items: part?.status === 'canceled' ? 0 : items, discounts: 0, shipping, tax: 0, commission: part?.status === 'canceled' ? 0 : commission, fee: 0, refunds: refund, net, customer_total: items + shipping }, ...part,
    };
    if (p.status === 'shipped') shipments.push({ id: hex(13, shipments.length + 1), order_id: id, date_created: p.date_shipped ?? day(-ago + 1), carrier: 'ups', carrier_name: 'UPS', tracking_code: `1Z999AA1${10000000 + parts.length}`, tracking_url: 'https://www.ups.com/track', items: [{ order_item_id: item, quantity }] });
    if (p.pay_status === 'paid' || p.owed) {
      p.transferred = p.owed ? cents(p.owed + net) : net;
      transfers.push({ id: hex(14, transfers.length + 1), kind: 'transfer', status: 'done', seller_id: seller.id, seller_order_id: pid, order_id: id, order_number: number, amount: p.transferred, currency: 'USD', stripe_id: `tr_${n}${i}`, date_created: p.date_paid ?? day(-ago + 8), date_done: p.date_paid ?? day(-ago + 8) });
    }
    parts.push(p);
    return { id: item, product_name: name, quantity, price, price_total: items };
  });
  const total = lines.reduce((x, l) => x + l.price_total, 0) + 8 * sells.length;
  const o = { id, number, currency: 'USD', grand_total: total, payment_total: total, refund_total: 0, date_created: day(-ago), date_updated: day(-ago), paid: true, items: lines, ...more, $app: { seller_desk: { rules: { commission_refunded: true }, to_refund: 0, store_items: [], ...app } } };
  if (o.refund_total) refunds.push({ id: hex(16, refunds.length + 1), order_id: id, amount: o.refund_total, currency: 'USD', reason: o.refund_reason, date_created: day(-1), success: true });
  orders.push(o);
  return o;
}
const shipped = (ago: number, paid = true) => ({ status: 'shipped', date_shipped: day(-ago + 1), on_time: rnd() > 0.06, ...(paid ? { pay_status: 'paid', date_paid: day(-ago + 8) } : { payable_at: day(-ago + 8) }) });
for (let ago = 58; ago >= 1; ago -= 1) {
  for (let i = 0, many = Math.floor(rnd() * (ago < 30 ? 4 : 3)); i < many; i++) {
    const first = Math.floor(rnd() * GOODS.length);
    order(ago - rnd() * 0.5, [{ good: first, quantity: pick([1, 1, 1, 2, 3]), part: ago > 2 ? shipped(ago, ago > 8) : {} }]);
  }
}
const divided = order(9, [{ good: 1, part: { ...shipped(9, false), order_hold: 'refund_to_place' } }, { good: 3, quantity: 2, part: { ...shipped(9, false), order_hold: 'refund_to_place' } }, { good: 5, part: { ...shipped(9, false), order_hold: 'refund_to_place' } }], { refund_total: 45, refund_reason: 'Arrived a week late, sorry gesture' });
const small = order(6, [{ good: 2, part: { ...shipped(6, false), order_hold: 'refund_to_place' } }, { good: 7, part: { ...shipped(6, false), order_hold: 'refund_to_place' } }], { refund_total: 180 });
order(5, [{ good: 3, quantity: 2, part: { status: 'canceled', pay_status: 'none', canceled_by: 'seller' } }, { good: 0, part: { ship_by: day(-2) } }], {}, { to_refund: 104, cancel_note: 'Bosun & Daughter: 2 × Manila dock line, 25 ft. The spool was water damaged.' });
// part paid by card, then marked paid by hand
const unpaid = order(5, [{ good: 4, part: { ...shipped(5, false), order_hold: 'order_unpaid' } }]);
const disputed = order(16, [{ good: 7, part: { ...shipped(16, false), order_hold: 'dispute' } }, { good: 4, part: { ...shipped(16, false), order_hold: 'dispute' } }], { items: undefined });
disputed.items = [...(disputed.items ?? []), { id: 'own', product_name: 'Gift wrapping', quantity: 1, price_total: 6 }];
disputed.$app.seller_desk.store_items = ['own'];
order(12, [{ good: 7, quantity: 3, part: { ...shipped(12, false), pay_status: 'held', hold_reason: 'balance_low', retries: 4, retry_at: day(0.4), attention: true, settle_error: 'You have insufficient available funds in your Stripe account.' } }]);
order(11, [{ good: 6, quantity: 2, part: { ...shipped(11, false), pay_status: 'held', hold_reason: 'stripe_error', retries: 1, retry_at: day(0.1), settle_error: 'This account can’t receive transfers in this currency.' } }]);
order(10, [{ good: 8, part: { ...shipped(10, false), pay_status: 'held', hold_reason: 'seller_not_ready' } }]);
order(20, [{ good: 5, part: { ...shipped(20, false), pay_status: 'owes', owed: 12.5, refund: 38 } }]);
transfers.push({ id: hex(14, 900), kind: 'reversal', status: 'done', seller_id: sellers[3]!.id, seller_order_id: parts.at(-1)!.id, order_id: orders.at(-1)!.id, order_number: orders.at(-1)!.number, amount: -25.5, currency: 'USD', date_created: day(-2), date_done: day(-2) });
order(3, [{ good: 1, part: { currency: 'EUR' } }], { currency: 'EUR' });

const decisions = [
  { order_id: divided.id, order_number: divided.number, status: 'open', amount: 45, date_created: day(-1) }, { order_id: small.id, order_number: small.number, status: 'open', amount: 180, date_created: day(-0.3) },
  { order_id: orders[4]!.id, order_number: orders[4]!.number, status: 'placed', amount: 20, date_created: day(-12), date_placed: day(-11), shares: [{ seller_id: sellers[0]!.id, amount: 12 }, { seller_id: null, amount: 8 }] },
].map((d, i) => ({ id: hex(17, i + 1), currency: 'USD', ...d }));
const disputes = [
  { order_id: disputed.id, order_number: disputed.number, status: 'open', amount: disputed.grand_total, reason: 'product_not_received', date_evidence_due: day(2.2), date_created: day(-5) }, { order_id: orders[9]!.id, order_number: orders[9]!.number, status: 'open', amount: orders[9]!.grand_total, reason: 'fraudulent', date_evidence_due: day(11), date_created: day(-3) },
  { order_id: orders[2]!.id, order_number: orders[2]!.number, status: 'won', amount: 96, reason: 'duplicate', date_created: day(-50), date_closed: day(-20) }, { order_id: orders[1]!.id, order_number: orders[1]!.number, status: 'lost', amount: 32, reason: 'fraudulent', date_created: day(-52), date_closed: day(-24) },
].map((d, i) => ({ id: hex(18, i + 1), stripe_id: `du_standin${i}`, currency: 'USD', ...d }));

const A = (name: string) => `apps/seller_desk/${name}`;
// the customer who ran Copper Finch was deleted, and signed up again
const accounts = [...sellers.filter((_, i) => i !== 7).map((s, i) => ({ id: s.account_id, name: s.contact_name, email: s.email, order_count: i, order_value: i * 40, currency: 'USD', date_created: day(-300) })), { id: hex(9, 90), name: 'Dele Adeyemi', email: 'dele.adeyemi@example.com', order_count: 2, order_value: 64, currency: 'USD', date_created: day(-1) }, ...applications.map((a, i) => ({ id: a.account_id, name: a.contact_name, email: a.email, order_count: [3, 0, 12, 0, 0][i], order_value: [214.5, 0, 1380, 0, 0][i], currency: 'USD', date_created: day(-400 + i * 90) }))];
const FULL: Record<string, Obj[]> = {
  [A('sellers')]: sellers, [A('applications')]: [...applications, ...approved], [A('seller-orders')]: parts, [A('transfers')]: transfers, [A('refund-decisions')]: decisions, [A('disputes')]: disputes, [A('listing-reviews')]: reviews,
  products, categories: [...DEPARTMENTS, ...pages], ':files': files, orders, 'payments:refunds': refunds, shipments, accounts,
};
const KEY = `rk_test_${'x'.repeat(40)}`;
const many = (n: number) => ({ ...FULL, [A('applications')]: Array.from({ length: n }, (_, i) => ({ ...applications[i % 4]!, id: hex(2, 1000 + i), shop_name: `${pick(['Harbor', 'Juniper', 'Copper', 'Saltmarsh', 'Lantern', 'Wren'])} ${pick(['Goods', 'Studio', 'Supply', 'Pottery', 'Works'])} ${i + 1}`, date_created: day(-i / 6) })) });
const STORES: Record<string, () => { db: Record<string, Obj[]>; settings: Obj }> = {
  full: () => ({ db: FULL, settings: { id: hex(19, 1), stripe: { stripe_key: KEY } } }),
  nokey: () => ({ db: FULL, settings: { id: hex(19, 1), stripe: {} } }),
  many: () => ({ db: many(312), settings: { id: hex(19, 1), stripe: { stripe_key: KEY } } }),
  // the first day: nothing yet
  new: () => ({ db: {}, settings: { id: hex(19, 1), stripe: {} } }),
  // set up, one seller, no sales
  quiet: () => ({ db: { [A('sellers')]: [sellers[2]!], products: [], categories: [...DEPARTMENTS] }, settings: { id: hex(19, 1), stripe: { stripe_key: KEY } } }),
};

export function store(name = 'full') {
  const { db, settings } = STORES[name]!();
  const fake = fakeSwell({ db, settings });
  const swell = functionsApi(fake.swell);
  return async (method: 'GET' | 'POST', url: URL, body: Obj = {}): Promise<{ status: number; body: unknown }> => {
    const found = workFor(method, url.pathname.replace('/app-api/admin/', '').split('/'));
    if (!found) return { status: 404, body: { error: 'Not found' } };
    const context = { adminUrl: 'https://demo.swell.store', environmentId: 'test', storeId: 'demo', appId: 'seller_desk' };
    const result = await found.work({ swell, context: context as never, user: { userId: USER, storeId: 'demo' } as never, query: url.searchParams, body, now: Date.now() }, found.id);
    return result === null ? { status: 404, body: { error: 'This no longer exists.' } } : { status: 200, body: result };
  };
}

export const IDS = { seller: sellers[0]!.id, blocked: sellers[8]!.id, suspended: sellers[11]!.id, fresh: sellers[9]!.id, orphan: sellers[7]!.id, unpaid: unpaid.id, order: divided.id, disputed: disputed.id, canceled: orders.find((o) => o.$app.seller_desk.to_refund)!.id, lantern: lantern.id, rope: products[1]!.id, down: products.find((p) => p.$app.seller_desk.hidden_by === 'store')!.id };

// Simple drawings to stand in for sellers' photos
const TONES = [['#e9dfd0', '#b98b4a'], ['#dfe7e6', '#3f6f72'], ['#efe3df', '#a65a44'], ['#e6e6ee', '#53567d'], ['#e8ecdc', '#6f7f3b'], ['#f0ead9', '#8a7440'], ['#dde6ee', '#3d6488'], ['#2b2a33', '#f2b75c']];
export function drawing(name: string): string {
  const [what, n] = name.split('-') as [string, string];
  const [back, ink] = TONES[(Number(n) + what.length) % TONES.length] as [string, string];
  const shapes: Record<string, string> = {
    lamp: `<path d="M200 70v40M150 150q50-70 100 0v120q-50 40-100 0z" fill="${ink}" fill-opacity=".35" stroke="${ink}" stroke-width="10"/><path d="M140 285h120M160 310h80" stroke="${ink}" stroke-width="14" stroke-linecap="round"/><circle cx="200" cy="205" r="26" fill="${ink}"/>`,
    rope: [150, 118, 86, 54].map((r) => `<ellipse cx="200" cy="205" rx="${r}" ry="${r * 0.72}" fill="none" stroke="${ink}" stroke-width="20" stroke-opacity="${0.4 + r / 300}"/>`).join(''),
    mug: `<path d="M110 130h150v130q0 40-40 40h-70q-40 0-40-40z" fill="${ink}"/><path d="M262 160q60 0 60 45t-60 45" fill="none" stroke="${ink}" stroke-width="18"/>`,
    cloth: `<path d="M95 100h210v200H95z" fill="${ink}" fill-opacity=".8"/>${[125, 160, 250, 275].map((x) => `<path d="M${x} 100v200" stroke="${back}" stroke-width="8"/>`).join('')}`,
    logo: `<text x="200" y="262" font-family="Georgia, serif" font-size="180" text-anchor="middle" fill="${ink}">${['', 'N', 'B', '3'][Number(n)] ?? 'S'}</text>`,
  };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="800" height="800"><rect width="400" height="400" fill="${back}"/>${shapes[what] ?? ''}</svg>`;
}
