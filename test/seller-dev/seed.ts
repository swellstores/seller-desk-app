// Sample shops for the local seller area, each a store of its own: dates are set from today, so late orders stay late.
import { fakeStripe } from '../helpers/fake-stripe';
import { fakeSwell } from '../helpers/fake-swell';

type Obj = Record<string, any>;
const DAY = 86_400_000;
const NOW = Date.now();
const at = (days: number, h = 15) => { const d = new Date(NOW + days * DAY); d.setUTCHours(h, (h * 7) % 60, 0, 0); return d.toISOString(); };
let n = 0x10;
const oid = () => (n++).toString(16).padStart(24, '6a5d4c3b2a19080706050400');
const pic = (name: string, w = 1200, h = 1200) => ({ id: oid(), url: `/img/${name}.svg`, width: w, height: h });
const APP = 'apps/seller_desk/';

const ITEMS: [string, string, number, number | null, string, number][] = [
  // name, picture, price, stock, department, weight
  ['Cast bronze cleat, 8 inch', 'cleat', 48, 34, 'deck', 1.9], ['Brass anchor lamp', 'lamp', 185, 6, 'lighting', 4.2], ['Three-strand mooring line', 'rope', 62, 0, 'deck', 3.1], ['Teak bosun’s chair', 'chair', 240, 3, 'rigging', 5.5],
  ['Snatch block, wide sheave', 'block', 134.5, 18, 'rigging', 1.2], ['Waxed canvas ditty bag', 'bag', 58, 21, 'below', 0.6], ['Bulkhead clock, eight-day', 'clock', 395, 2, 'below', 3.8], ['Copper boat nails, 1 lb', 'nails', 22, 140, 'deck', 1],
  ['Ship’s bell with lanyard', 'bell', 165, 9, 'below', 4.9], ['Marlinspike and sheath', 'knife', 74, null, 'rigging', 0.4], ['Fisherman’s sweater', 'sweater', 148, 12, 'clothing', 1.6], ['Oilskin smock', 'smock', 210, 7, 'clothing', 2.2],
];
const PEOPLE = [['Ana Ruiz', '418 Harbor St', 'Portland', 'ME', '04101', 'US'], ['Tom Whitfield', '9 Quay Cottages', 'Falmouth', 'Cornwall', 'TR11 3XP', 'GB'], ['Ingrid Solheim', 'Strandgaten 40', 'Bergen', '', '5004', 'NO'], ['Marcus Bell', '77 Rowes Wharf, Unit 12', 'Boston', 'MA', '02110', 'US'], ['Priya Nair', '2210 Fairview Ave E', 'Seattle', 'WA', '98102', 'US'], ['Joel Tremblay', '15 rue du Quai', 'Lunenburg', 'NS', 'B0J 2C0', 'CA'], ['Constance Featherstonehaugh-Montgomery', '1 The Esplanade', 'Oban', 'Argyll', 'PA34 5PW', 'GB']];

function departments(): Obj[] {
  const root = { id: oid(), name: 'All departments', slug: 'departments', active: true, $app: { seller_desk: { department: true, commission_rate: null } } };
  const make = (name: string, parent: Obj | null, more: Obj = {}) => ({ id: oid(), name, slug: name.toLowerCase().replace(/\W+/g, '-'), active: true, parent_id: parent?.id ?? null, ...more });
  const boat = make('Boat', null); const home = make('Home', null); const wear = make('Clothing', null);
  void root;
  return [boat, make('Deck hardware', boat), make('Rigging and rope', boat), make('Lighting', boat), make('Electronics', boat), home, make('Below deck', home), make('Kitchen and galley', home), make('Prints and charts', home), wear, make('Knitwear', wear), make('Foul weather gear', wear)];
}

function shop(kind: string): { account: string; backend: any } {
  const account = oid();
  const cats = departments();
  const dept = (k: string) => cats.find((c) => c.name === { deck: 'Deck hardware', lighting: 'Lighting', rigging: 'Rigging and rope', below: 'Below deck', clothing: 'Knitwear' }[k])!.id;
  const page: Obj = { id: oid(), name: 'North Pier Chandlery', slug: 'north-pier-chandlery' };
  const has = !['new', 'review', 'declined'].includes(kind);
  const ready = ['maker', 'away', 'suspended', 'eur', 'held'].includes(kind); // held: Stripe takes the store's money but doesn't pay their bank yet
  const seller: Obj = {
    id: oid(), account_id: account, name: 'North Pier Chandlery', slug: page.slug, category_id: page.id, status: kind === 'away' ? 'away' : kind === 'suspended' ? 'suspended' : ready ? 'active' : 'setup', email: 'orders@northpier.example', contact_name: 'Dana Whitlock', phone: '+1 207 555 0142', country: 'US', sku_prefix: 'NPC',
    ships_from: 'Rockland, Maine', about: ready ? 'We’ve cast bronze on the Rockland waterfront since 1978. Every cleat, chock and block is poured, filed and tested here, by five people and one very old furnace.' : '', shipping_policy: ready ? 'Orders leave the shop within two working days, tracked. Heavy items go by freight.' : '', returns_policy: ready ? 'Thirty days, unused. We pay the return if we sent the wrong thing.' : '', handling_days: ready ? 2 : null,
    logo: ready ? pic('logo', 400, 400) : null, banner: ready ? pic('banner', 1600, 400) : null, commission_rate: null, hold_days: null, listing_review: 'default', away_until: kind === 'away' ? at(6, 0) : null, away_message: kind === 'away' ? 'At the Annapolis boat show.' : null, suspend_reason: kind === 'suspended' ? 'Three orders were never sent. Please get in touch so we can sort it out.' : null,
    date_created: at(-240), date_active: ready ? at(-200) : null,
    stripe: ready ? { account_id: 'acct_1', ready: true, details_submitted: true, payouts_enabled: kind !== 'held', due: kind === 'held' ? ['individual.id_number'] : [], country: 'US', currency: 'usd' } : kind === 'checking' ? { account_id: 'acct_1', ready: false, details_submitted: true, payouts_enabled: false, due: [] } : kind === 'stuck' ? { account_id: 'acct_1', ready: false, details_submitted: true, payouts_enabled: false, due: ['individual.verification.document'] } : {},
  };
  const products: Obj[] = [];
  const variants: Obj[] = [];
  const add = (i: number, listing_status: string, more: Obj = {}, app: Obj = {}) => {
    const [name, img, price, stock, d, weight] = ITEMS[i]!;
    const p: Obj = {
      id: oid(), name, slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), type: 'standard', delivery: 'shipment', active: listing_status === 'live' && ['maker', 'eur'].includes(kind), currency: 'USD', price, sale: false, sale_price: null, sku: `NPC-${img.toUpperCase()}`, shipment_weight: weight, stock_tracking: stock !== null, stock_level: stock ?? 0,
      description: `<p>${name}, made in our shop in Rockland. Solid through and through, with nothing plated that shouldn’t be.</p><ul><li>Poured in small batches</li><li>Finished by hand</li><li>Mounting hardware included</li></ul>`,
      images: [img, `${img}-side`, `${img}-detail`].map((x, k) => ({ id: oid(), caption: k ? '' : name, file: pic(x) })), category_id: dept(d), options: [], variants: { results: [] }, date_created: at(-120 + i * 6), date_updated: at(-i), $app: { seller_desk: { seller_id: seller.id, listing_status, sku: img.toUpperCase(), ...app } }, ...more,
    };
    products.push(p);
    return p;
  };
  const vary = (p: Obj, options: [string, string[]][], rows: (names: string[], k: number) => Obj) => {
    p.options = options.map(([name, values]) => ({ id: oid(), name, variant: true, active: true, values: values.map((v) => ({ id: oid(), name: v })) }));
    const combos = p.options.reduce((all: Obj[][], o: Obj) => all.flatMap((c) => o.values.map((v: Obj) => [...c, v])), [[]]);
    p.variants = { results: combos.map((c: Obj[], k: number) => ({ id: oid(), parent_id: p.id, name: c.map((x) => x.name).join(', '), option_value_ids: c.map((x) => x.id), active: true, stock_tracking: true, ...rows(c.map((x) => x.name), k) })) };
    p.stock_level = p.variants.results.reduce((s: number, v: Obj) => s + v.stock_level, 0);
    variants.push(...p.variants.results);
  };
  if (ready) {
    ITEMS.forEach((_, i) => { if (![6, 8, 10, 11].includes(i)) add(i, 'live'); });
    vary(add(10, 'live'), [['Size', ['Small', 'Medium', 'Large', 'X-Large']], ['Color', ['Navy', 'Natural']]], ([s], k) => ({ price: s === 'X-Large' ? 158 : 148, sku: `NPC-SW-${k + 1}`, stock_level: [4, 0, 6, 2, 9, 1, 0, 3][k] }));
    add(6, 'in_review', {}, { date_submitted: at(-1) });
    add(8, 'changes_requested', {}, { review_note: 'The second photo has another shop’s name on it. Please swap it, and say what the bell is made of.' });
    add(11, 'draft', { images: [], description: '' });
    add(3, 'hidden', { name: 'Teak boarding ladder', active: false });
    products[1]!.sale = true; products[1]!.sale_price = 159;
    products[4]!.$app.seller_desk.pending_changes = { name: 'Snatch block, wide sheave, 3 inch', description: products[4]!.description, images: products[4]!.images, category_id: products[4]!.category_id, options: [], weight: 1.2 };
    products[4]!.$app.seller_desk.changes_status = 'in_review';
  } else if (kind === 'checking') { add(1, 'draft'); add(4, 'draft'); }

  const orders: Obj[] = []; const parts: Obj[] = []; const shipments: Obj[] = []; const transfers: Obj[] = [];
  let num = 1042;
  const order = (days: number, who: number, items: [number, number, Obj?][], status: string, more: Obj = {}, note?: string) => {
    const [name, address1, city, state, zip, country] = PEOPLE[who]!;
    const lines = items.map(([i, quantity, l = {}]) => { const p = products.find((x) => x.name === ITEMS[i]![0])!; const price = p.sale_price ?? p.price; return { item_id: oid(), product_id: p.id, name: p.name, variant: null, options: null, sku: p.sku, image: p.images[0]?.file.url ?? null, price, rate: 10, ships: true, quantity, canceled: 0, returned: 0, shipped: status === 'shipped' ? quantity : 0, total: price * quantity, ...l }; });
    const o: Obj = { id: oid(), number: String(num++), items: lines.map((l) => ({ id: l.item_id, product_id: l.product_id, product_name: l.name, quantity: l.quantity, quantity_canceled: l.canceled, quantity_delivered: l.shipped, delivery: 'shipment', price: l.price })) };
    const total = lines.reduce((s, l) => s + l.price * (l.quantity - l.canceled), 0);
    const shipping = total > 200 ? 0 : 12.5;
    const commission = Math.round(total * 10) / 100;
    const net = total + shipping - commission - (more.refunds ?? 0);
    const { refunds = 0, ...rest } = more;
    const so: Obj = { id: oid(), key: `${o.id}:${seller.id}`, number: `${o.number}-1`, order_number: o.number, order_id: o.id, seller_id: seller.id, seller_name: seller.name, buyer: { name, address1, city, state, zip, country, phone: who % 2 ? '+44 20 7946 0958' : '', note: note ?? null }, lines, currency: 'USD', amounts: { items: total, discounts: 0, shipping, tax: 0, commission, fee: 0, refunds, net, customer_total: total + shipping }, status, ship_by: at(days + 2, 23), date_ordered: at(days, 9 + (num % 10)), pay_status: 'waiting', transferred: 0, owed: 0, ...rest };
    if (so.pay_status === 'paid') { so.transferred = net; so.date_paid = at(days + 9); transfers.push({ id: oid(), kind: 'transfer', seller_id: seller.id, seller_order_id: so.id, order_id: o.id, order_number: o.number, amount: net, currency: 'USD', status: 'done', date_done: so.date_paid, date_created: so.date_paid }); }
    if (lines.some((l) => l.shipped)) { so.date_shipped = status === 'shipped' ? at(days + 1) : null; shipments.push({ id: oid(), order_id: o.id, date_created: at(days + 1), carrier: 'ups', carrier_name: 'UPS', tracking_code: '1Z999AA10123456784', tracking_url: 'https://www.ups.com/track?tracknum=1Z999AA10123456784', items: lines.filter((l) => l.shipped).map((l) => ({ order_item_id: l.item_id, quantity: l.shipped })) }); }
    if (status === 'shipped' && so.pay_status === 'waiting') so.payable_at = so.payable_at ?? at(days + 8, 0);
    orders.push(o); parts.push(so);
    return so;
  };
  if (ready) {
    // the past two months, paid, then this week
    for (let d = -58; d < -9; d += 1 + ((d * d) % 3)) order(d, Math.abs(d) % 7, [[Math.abs(d * 3) % 8 === 6 ? 7 : Math.abs(d * 3) % 6, 1 + (Math.abs(d) % 3 === 0 ? 1 : 0)], ...(d % 4 === 0 ? [[7, 4] as [number, number]] : [])], 'shipped', { pay_status: 'paid' });
    order(-8, 2, [[1, 1]], 'shipped', { order_hold: 'dispute' });
    order(-7, 4, [[0, 4]], 'shipped');
    order(-6, 3, [[9, 1], [5, 2]], 'shipped');
    order(-5, 5, [[4, 2]], 'canceled', { canceled_by: 'seller' });
    order(-4, 1, [[1, 2]], 'to_ship');
    order(-1, 6, [[0, 6], [7, 2, { shipped: 2 }], [2, 1]], 'part_shipped');
    order(-1, 0, [[0, 2], [4, 1]], 'to_ship', {}, 'Could you leave the price off the slip? It’s a gift for my father.');
    order(0, 4, [[5, 1]], 'to_ship');
    order(0, 2, [[3, 1], [9, 2], [7, 10]], 'to_ship');
    parts.at(-6)!.status = 'canceled'; parts.at(-6)!.lines.forEach((l: Obj) => { l.canceled = l.quantity; }); parts.at(-6)!.amounts = { items: 0, discounts: 0, shipping: 0, tax: 0, commission: 0, fee: 0, refunds: 0, net: 0, customer_total: 0 }; parts.at(-6)!.pay_status = 'none';
    // paid, then part of it taken back for a refund
    const back = parts.findLast((p) => p.pay_status === 'paid')!; back.amounts = { ...back.amounts, refunds: 18, net: back.amounts.net - 18 }; back.transferred = back.amounts.net;
    transfers.push({ ...transfers.findLast((t) => t.seller_order_id === back.id)!, id: oid(), kind: 'reversal', amount: -18, date_done: at(-1), date_created: at(-1) });
    const owes = parts[4]!; owes.pay_status = 'owes'; owes.owed = 41.4; owes.amounts = { ...owes.amounts, refunds: 41.4, net: owes.amounts.net - 41.4 };
  }
  const stripe = fakeStripe({ balance: 1e7, accounts: { acct_1: { id: 'acct_1', country: 'US', details_submitted: true, payouts_enabled: ready && kind !== 'held', capabilities: { transfers: ready ? 'active' : 'pending' }, requirements: { currently_due: seller.stripe.due ?? [] } } } });
  const applied = { id: oid(), account_id: account, shop_name: 'North Pier Chandlery', email: 'hello@northpierchandlery.example', status: kind === 'declined' ? 'declined' : 'new', date_created: at(-2), decline_reason: kind === 'declined' ? 'We only take makers who produce their own work, and most of what you list is resold.' : null };
  const fake = fakeSwell({
    store: { name: 'Boardwalk', currency: 'USD', locale: 'en-US', weight_unit: 'lb' },
    settings: { stripe: { stripe_key: kind === 'nokey' ? '' : 'rk_test_localonly123', hold_days: 7, pay_when: 'shipped', require_ready: true }, commission: { default_rate: 10 }, sellers: { applications: true, listing_review: 'all', handling_days: 3, terms_url: '/pages/seller-terms' } },
    stripe: stripe.handle as any,
    db: {
      accounts: [{ id: account, name: 'Dana Whitlock', first_name: 'Dana', email: 'dana@northpier.example', phone: '+1 207 555 0142' }], categories: [...cats, page], products, 'products:variants': variants, orders, shipments,
      [`${APP}sellers`]: has ? [seller] : [], [`${APP}applications`]: kind === 'new' ? [] : [applied], [`${APP}seller-orders`]: parts, [`${APP}transfers`]: transfers,
    },
  });
  // Swell counts a shipment on the order itself
  const post = fake.swell.post.bind(fake.swell) as any;
  const sw = fake.swell as any;
  sw.post = async (url: string, data: Obj) => { const made = await post(url, data); if (url === '/:files') { uploads.set(made.id, Buffer.from(data.data.$base64, 'base64')); return Object.assign(fake.find(':files', made.id)!, { url: `/up/${made.id}` }); } if (url === '/shipments') for (const i of data.items) { const x = orders.length && fake.find('orders', data.order_id)?.items.find((l: Obj) => l.id === i.order_item_id); if (x) x.quantity_delivered += i.quantity; } return made; };
  const mine = globalThis.fetch;
  return { account, backend: new Proxy(sw, { get: (o, k) => { globalThis.fetch = mine; return o[k]; } }) };
}
export const uploads = new Map<string, Buffer>();
const shops = new Map<string, ReturnType<typeof shop>>();
// `maker.2` is a second maker, for checks that run side by side
export function shopFor(as: string) { let s = shops.get(as); if (!s) shops.set(as, (s = shop(as.split('.')[0]!))); return s; }
export const reset = () => shops.clear();
