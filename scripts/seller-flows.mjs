// Uses the seller area as a seller would, against the local server (scripts/seller-dev.mjs). Each check has a shop of its own.
//   node scripts/seller-flows.mjs [wide|phone] [names…]
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const [size = 'wide', ...only] = process.argv.slice(2);
const BASE = process.env.BASE ?? 'http://localhost:4177';
const run = Math.random().toString(36).slice(2, 7);
const VIEW = { wide: { width: 1280, height: 860 }, phone: { width: 390, height: 844 } }[size];
const has = (p, text) => p.getByText(text).first().waitFor({ timeout: 4000 });
const gone = (p, text) => p.getByText(text).first().waitFor({ state: 'detached', timeout: 4000 });
const button = (p, name) => p.getByRole('button', { name, exact: typeof name === 'string' });
const api = (p, path, body) => p.evaluate(async ([path, body]) => (await fetch(`/.swell/apps/seller_desk/seller/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})).json(), [path, body]);
// a real photo's bytes, drawn in the page
const jpeg = async (p, w = 2400, h = 1800, hue = 30) => Buffer.from(await p.evaluate(async ([w, h, hue]) => { const c = Object.assign(document.createElement('canvas'), { width: w, height: h }); const x = c.getContext('2d'); for (let i = 0; i < 400; i++) { x.fillStyle = `hsl(${hue + i / 8} 50% ${30 + (i % 50)}%)`; x.fillRect((i * 97) % w, (i * 61) % h, w / 6, h / 6); } return c.toDataURL('image/jpeg', 0.95).split(',')[1]; }, [w, h, hue]), 'base64');

const FLOWS = {
  apply: ['new', '', async (p) => {
    await button(p, 'Send application').click();
    await has(p, /thing(s)? needs? another look/);
    assert.equal(await p.evaluate(() => document.querySelector('#block').shadowRoot.activeElement?.tagName), 'INPUT', 'the first field with a problem has focus');
    await p.getByLabel('Shop name').fill('Søren’s Nets & Lines');
    await p.getByLabel('What do you sell?').fill('Handmade nets.');
    await p.getByText('I agree to the').click({ position: { x: 5, y: 5 } });
    await button(p, 'Send application').click();
    await has(p, /We’re reading your application/);
    await has(p, 'Søren’s Nets & Lines');
  }],
  ship: ['maker', '#/orders', async (p) => {
    await p.getByRole('link', { name: '1080-1' }).click();
    await has(p, 'Note from the shopper');
    await p.getByLabel('Tracking number').fill('1Z999AA10123456784');
    assert.equal(await p.getByLabel('Carrier', { exact: false }).inputValue(), 'ups', 'the carrier is known from the number');
    await button(p, 'Mark as shipped').click();
    await has(p, /Order 1080-1 is marked as shipped/);
    await has(p, 'Shipments');
    await p.getByRole('button', { name: 'Next order' }).click();
    await has(p, /Order 1078-1/);
    const o = await api(p, 'orders?tab=shipped&search=1080');
    assert.equal(o.results[0].status, 'shipped');
    assert.equal(o.results[0].money.state === 'scheduled' || o.results[0].money.state === 'after_shipping', true);
  }],
  part: ['maker', '#/orders', async (p) => {
    await p.getByRole('link', { name: '1082-1' }).click();
    const row = p.locator('.ship li', { hasText: 'Copper boat nails' });
    await row.getByRole('button', { name: 'One less' }).click({ clickCount: 3 });
    await p.locator('.ship li', { hasText: 'Marlinspike' }).getByRole('button', { name: 'One less' }).click({ clickCount: 2 });
    await button(p, 'Mark 8 items as shipped').click();
    await has(p, '8 items marked as shipped');
    await has(p, 'Ship the rest');
    await button(p, 'Mark as shipped').click();
    await has(p, /is marked as shipped/);
    await gone(p, 'Ship the rest');
  }],
  cancel: ['maker', '#/orders', async (p) => {
    await p.getByRole('link', { name: '1081-1' }).click();
    await button(p, 'Can’t send something?').click();
    await button(p, 'Cancel 1 item').click();
    await has(p, 'Say why');
    await p.getByLabel('Why?').fill('Broke on the bench');
    await button(p, 'Cancel 1 item').click();
    await has(p, /1 item canceled/);
    await has(p, 'Canceled');
    await p.locator('dialog').waitFor({ state: 'detached' });
  }],
  quick: ['maker', '#/listings', async (p) => {
    const row = p.locator('.listings li', { hasText: 'Cast bronze cleat' });
    await row.getByRole('button', { name: /^Price of/ }).click();
    await p.keyboard.type('52.5', { delay: 0 });
    await p.keyboard.press('Enter');
    await row.getByText('$52.50').waitFor();
    await row.getByRole('button', { name: /^Stock of/ }).click();
    await p.keyboard.type('abc');
    await p.keyboard.press('Enter');
    await has(p, 'Enter a whole number');
    await p.keyboard.press('Escape');
    await row.getByText('34').waitFor();
    await row.getByRole('button', { name: /^Stock of/ }).click();
    await p.keyboard.type('0');
    await p.locator('.listings li', { hasText: 'ditty bag' }).getByRole('button', { name: /^Price of/ }).click();
    await row.getByText('Sold out').waitFor();
    await p.waitForTimeout(400);
    const l = (await api(p, 'listings?search=cleat')).results[0];
    assert.deepEqual([l.price, l.stock], [52.5, 0]);
  }],
  create: ['maker', '#/listings/new', async (p) => {
    await button(p, 'Send for review').click();
    await has(p, /things need another look/);
    await p.setInputFiles('input[type=file]', [{ name: 'a.jpg', mimeType: 'image/jpeg', buffer: await jpeg(p) }, { name: 'b.jpg', mimeType: 'image/jpeg', buffer: await jpeg(p, 1600, 2000, 200) }]);
    await p.waitForFunction(() => document.querySelectorAll('#block').length && document.querySelector('#block').shadowRoot.querySelectorAll('.photos li.ready').length === 2, null, { timeout: 9000 });
    await p.getByLabel('Name').fill('Turned oak belaying pin');
    await p.getByLabel('Description').fill('Turned from **white oak**.\n\n- 10 inches\n- Oiled');
    await p.getByRole('combobox', { name: 'Department' }).click();
    await p.keyboard.type('rigg');
    await p.keyboard.press('Enter');
    await p.getByLabel('Price', { exact: true }).fill('24');
    await has(p, /You get \$21\.60/);
    await button(p, 'Size').click();
    await p.keyboard.type('Small, Large');
    await p.keyboard.press('Enter');
    await button(p, 'Add another option').click();
    await p.locator('.option').nth(1).getByLabel('Option', { exact: true }).fill('Wood');
    await p.locator('.option').nth(1).getByLabel('Choices').fill('Oak;');
    await p.locator('.option').nth(1).getByLabel('Choices').fill('Ash;');
    await has(p, '4 versions');
    await p.getByLabel('Stock of every version').fill('5');
    await p.getByLabel('Price of Large, Ash').fill('29');
    await button(p, 'Save draft').click();
    await has(p, 'Saved.');
    await p.waitForFunction(() => /listings\/[0-9a-f]{24}/.test(location.hash));
    await button(p, 'Send for review').click();
    await has(p, /Sent to Boardwalk/);
    const [row] = (await api(p, 'listings?search=belaying')).results;
    const l = await api(p, `listings/${row.id}`);
    assert.equal(l.status, 'in_review');
    assert.deepEqual(l.variant_rows.map((v) => [v.key, v.price, v.stock]), [['small / oak', null, 5], ['small / ash', null, 5], ['large / oak', null, 5], ['large / ash', 29, 5]]);
    assert.equal(l.images.length, 2);
    assert.match(l.description, /\*\*white oak\*\*/);
  }],
  edit_live: ['maker', '#/listings', async (p) => {
    await p.getByRole('link', { name: 'Waxed canvas ditty bag' }).click();
    await p.getByLabel('Price', { exact: true }).fill('61');
    await button(p, 'Save').waitFor();
    await p.getByLabel('Name').fill('Waxed canvas ditty bag, large');
    await has(p, /The rest waits for the store/);
    await button(p, 'Send changes for review').click();
    await has(p, /Price and stock are updated/);
    await has(p, 'Your changes are being looked at');
    await button(p, 'See what’s live').click();
    await p.locator('dialog h3', { hasText: /^Waxed canvas ditty bag$/ }).waitFor();
    await button(p, 'Done').click();
    await button(p, 'More for this listing').click();
    await p.getByRole('menuitem', { name: 'Discard waiting changes' }).click();
    await button(p, 'Discard changes').click();
    await has(p, 'Changes discarded');
    assert.equal(await p.getByLabel('Name').inputValue(), 'Waxed canvas ditty bag');
    assert.equal(await p.getByLabel('Price', { exact: true }).inputValue(), '61');
  }],
  guard: ['maker', '#/listings', async (p) => {
    await p.getByRole('link', { name: 'Copper boat nails, 1 lb' }).click();
    await p.getByLabel('Name').fill('Copper nails');
    await p.getByRole('link', { name: 'Payments' }).click();
    await has(p, 'Leave without saving?');
    await button(p, 'Keep editing').click();
    assert.equal(await p.getByLabel('Name').inputValue(), 'Copper nails');
    await p.goBack();
    await has(p, 'Leave without saving?');
    await button(p, 'Keep editing').click();
    await p.goBack();
    await has(p, 'Leave without saving?');
    await button(p, 'Leave').click();
    await p.locator('.listings li').first().waitFor();
    await p.goForward();
    await p.waitForFunction(() => /listings\/[0-9a-f]{24}/.test(location.hash));
    assert.equal(await p.getByLabel('Name').inputValue(), 'Copper boat nails, 1 lb');
    assert.equal((await api(p, 'listings?search=nails')).results[0].name, 'Copper boat nails, 1 lb');
  }],
  photos: ['maker', '#/listings', async (p) => {
    await p.getByRole('link', { name: 'Cast bronze cleat, 8 inch' }).click();
    const srcs = () => p.evaluate(() => [...document.querySelector('#block').shadowRoot.querySelectorAll('.photos li:not(.add) img')].map((i) => i.getAttribute('src').match(/(\w+)\.svg/)?.[1]));
    await p.locator('.photos li.ready').nth(2).waitFor();
    assert.deepEqual(await srcs(), ['cleat', 'side', 'detail']);
    await p.locator('.photos li.ready button').nth(2).focus();
    await p.keyboard.press('Shift+ArrowLeft');
    await p.waitForTimeout(60);
    assert.deepEqual(await srcs(), ['cleat', 'detail', 'side']);
    if (size === 'wide') {
      const at = async (n) => { const b = await p.locator('.photos li.ready').nth(n).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
      const [a, b] = [await at(1), await at(0)];
      await p.mouse.move(...a); await p.mouse.down(); await p.mouse.move(a[0] - 30, a[1], { steps: 4 }); await p.mouse.move(...b, { steps: 8 }); await p.mouse.up();
      assert.deepEqual(await srcs(), ['detail', 'cleat', 'side']);
    }
    await p.locator('.photos li.ready button').first().click();
    await p.getByLabel('Describe the photo').fill('The base, close up');
    await button(p, 'Done').click();
    await button(p, 'Send changes for review').click();
    await has(p, 'Your changes are being looked at');
  }],
  import: ['maker', '#/listings/import', async (p) => {
    const csv = 'Title,SKU,Price,Qty,Category\r\n"Oak cleat, 6 inch",OAK-6,18,40,Deck hardware\r\nPine block,PINE,not a price,3,\r\nAsh oar,ASH-OAR,"1,120.00",2,Nowhere\r\n';
    await p.setInputFiles('input[type=file]', { name: 'my things.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await has(p, 'Match the columns');
    await button(p, 'Import 3 rows').click();
    await has(p, /2 added, 1 not added/);
    await has(p, 'Pine block');
    const rows = (await api(p, 'listings?tab=draft')).results.map((l) => [l.name, l.price]);
    assert.ok(rows.some(([n, v]) => n === 'Oak cleat, 6 inch' && v === 18) && rows.some(([n, v]) => n === 'Ash oar' && v === 1120), JSON.stringify(rows));
  }],
  stripe: ['setup', '#/payments', async (p) => {
    await p.route('https://connect.stripe.com/**', (r) => r.fulfill({ contentType: 'text/html', body: 'Stripe' }));
    await button(p, 'Change').click();
    await p.getByLabel('Country you’re paid in').selectOption('CA');
    await button(p, 'Set up with Stripe').click();
    await p.waitForURL(/connect\.stripe\.com/);
    await p.goBack();
    await has(p, /Finish setting up payments/);
    await p.goto(`${BASE}/seller?stripe=done#/payments`);
    await p.waitForFunction(() => !location.search.includes('stripe'));
    assert.equal((await api(p, 'me')).seller.country, 'CA');
  }],
  shop: ['maker', '#/shop', async (p) => {
    await p.getByLabel('Shop name').fill('');
    await button(p, 'Save').click();
    await p.locator('.field.bad').first().waitFor();
    await p.getByLabel('Shop name').fill('North Pier & Sons');
    await p.setInputFiles('.one:not(.wide) input[type=file]', { name: 'logo.jpg', mimeType: 'image/jpeg', buffer: await jpeg(p, 800, 800) });
    await p.waitForFunction(() => document.querySelector('#block').shadowRoot.querySelector('.one:not(.wide) img')?.src.includes('/up/'));
    await button(p, 'Save').click();
    await has(p, 'Your shop page is updated');
    await p.locator('.who strong', { hasText: 'North Pier & Sons' }).waitFor();
    await button(p, 'Go away').click();
    await button(p, 'Take my listings off sale').click();
    await has(p, /You’re away until/);
    assert.equal((await api(p, 'me')).seller.status, 'away');
    await button(p, /back/i).first().click();
    await p.waitForTimeout(500);
    assert.equal((await api(p, 'me')).seller.status, 'active');
  }],
  trouble: ['maker', '#/orders', async (p) => {
    await p.locator('.orders li').first().waitFor();
    await p.route('**/seller/payments*', (r) => r.abort());
    await p.getByRole('link', { name: 'Payments' }).first().click();
    await has(p, /offline|connection/i);
    await p.unroute('**/seller/payments*');
    await button(p, /Try again/).click();
    await has(p, 'On the way');
    await p.getByRole('link', { name: 'Orders' }).first().click();
    await p.getByRole('link', { name: '1081-1' }).click();
    await p.locator('.ship').waitFor();
    await p.route('**/ship', (r) => r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Something went wrong. Please try again."}' }));
    await button(p, 'Mark as shipped').click();
    await has(p, /Something went wrong/);
    await p.unroute('**/ship');
    await button(p, 'Mark as shipped').click();
    await has(p, /is marked as shipped/);
  }],
  signed_out: ['maker', '#/orders', async (p, ctx) => {
    await p.locator('.orders li').first().waitFor();
    await ctx.addCookies([{ name: 'as', value: 'guest', url: BASE }]);
    await p.getByRole('link', { name: 'Listings' }).first().click();
    await has(p, /signed out/i);
  }],
  slips: ['maker', '#/orders', async (p) => {
    await p.evaluate(() => { const make = document.createElement.bind(document); document.createElement = (t, o) => { const e = make(t, o); if (t === 'iframe') setTimeout(() => { e.contentWindow.print = () => { window.__slips = e.contentDocument.body.innerText; }; }); return e; }; });
    if (size === 'phone') { await p.getByRole('link', { name: '1080-1' }).click(); await button(p, 'Packing slip').click(); }
    else { await p.getByLabel('Select order 1080-1').check({ force: true }); await p.getByLabel('Select order 1081-1').check({ force: true }); await button(p, /packing slips/i).click(); }
    await p.waitForFunction(() => window.__slips);
    const t = await p.evaluate(() => window.__slips);
    assert.match(t, /Ana Ruiz/); assert.match(t, /Sold (at|on) Boardwalk/); assert.doesNotMatch(t, /\$/);
  }],
  keyboard: ['maker', '#/listings', async (p) => {
    await p.locator('.listings li').nth(1).getByRole('button', { name: /^More for/ }).focus();
    await p.keyboard.press('Enter');
    await p.getByRole('menuitem', { name: 'Edit' }).waitFor();
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('ArrowDown');
    await p.keyboard.press('Enter');
    await has(p, /is off sale/);
    await button(p, 'Undo').click();
    await has(p, /is back on sale/);
    const more = p.locator('.listings li').nth(3).getByRole('button', { name: /^More for/ });
    for (const shown of [true, false, true, false]) { await more.click(); await p.waitForTimeout(80); assert.equal(await p.getByRole('menuitem', { name: 'Edit' }).count() > 0, shown, 'pressing the button again closes the menu'); }
    // on a scrolled page it still opens next to its button
    await p.locator('.listings li').last().getByRole('button', { name: /^More for/ }).click();
    await p.waitForFunction(() => document.querySelector('#block').shadowRoot.querySelector('[aria-haspopup=menu][aria-expanded=true]'), null, { timeout: 4000 });
    const [from, menu] = await p.evaluate(() => { const r = document.querySelector('#block').shadowRoot; return [r.querySelector('[aria-haspopup=menu][aria-expanded=true]'), r.querySelector('.menu:popover-open')].map((e) => e.getBoundingClientRect().toJSON()); });
    assert.ok(Math.abs(menu.top - from.bottom) < 6 || Math.abs(from.top - menu.bottom) < 6, `the menu is at its button: ${menu.top} for ${from.top}`);
    await p.keyboard.press('Escape');
    await p.locator('.search input').fill('sweater');
    await p.waitForFunction(() => document.querySelector('#block').shadowRoot.querySelectorAll('.listings li').length === 1);
    assert.match(p.url(), /q=sweater/);
    await p.reload();
    await p.waitForFunction(() => document.querySelector('#block')?.shadowRoot?.querySelectorAll('.listings li').length === 1);
  }],
};
const browser = await chromium.launch({ channel: 'chrome' });
const picked = Object.entries(FLOWS).filter(([n]) => !only.length || only.includes(n));
let bad = 0;
const queue = [...picked];
await Promise.all(Array.from({ length: 5 }, async () => {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const [name, [as, hash, act]] = next;
    const ctx = await browser.newContext({ viewport: VIEW, hasTouch: size === 'phone', isMobile: size === 'phone' });
    const p = await ctx.newPage();
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on('pageerror', (e) => errors.push(e.message));
    try {
      await p.goto(`${BASE}/seller?as=${as}.${name}${size}${run}&look=boardwalk${hash}`);
      await act(p, ctx);
      if (errors.length) throw new Error(`page errors: ${errors.join('; ')}`);
      console.log(`ok    ${name}`);
    } catch (e) {
      bad++;
      console.log(`FAIL  ${name}: ${e.message.split('\n').slice(0, 60).map((l) => l.trim()).join(' ').slice(0, 900)}`);
      await p.screenshot({ path: `${process.env.OUT ?? '.'}/fail-${size}-${name}.png` }).catch(() => {});
    }
    await ctx.close();
  }
}));
await browser.close();
console.log(`${picked.length - bad} of ${picked.length} passed (${size})`);
process.exit(bad ? 1 : 0);
