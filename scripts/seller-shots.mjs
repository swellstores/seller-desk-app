// Screenshots of the seller area from the local server (scripts/seller-dev.mjs).
//   node scripts/seller-shots.mjs <out folder> [wide|phone|mid] [look] [names…]
import { chromium } from 'playwright-core';
const [out, size = 'wide', look = 'boardwalk', ...only] = process.argv.slice(2);
const BASE = process.env.BASE ?? 'http://localhost:4177';
const SIZES = { wide: { width: 1360, height: 900 }, mid: { width: 900, height: 1000 }, phone: { width: 390, height: 844 } };
const open = (sel) => async (p) => { await p.locator(sel).first().click(); await p.waitForTimeout(350); };
export const SHOTS = {
  guest: ['guest', ''], apply: ['new', ''], review: ['review', ''], declined: ['declined', ''],
  setup: ['setup', ''], home: ['maker', ''], orders: ['maker', '#/orders'], order: ['maker', '#/orders', open('.orders .cover >> nth=0')], order_part: ['maker', '#/orders', open('.orders .cover:has-text("1079")')], order_done: ['maker', '#/orders?tab=shipped', open('.orders .cover >> nth=6')],
  cancel: ['maker', '#/orders', async (p) => { await open('.orders .cover >> nth=0')(p); await open('text=Can’t send something?')(p); }],
  listings: ['maker', '#/listings'], menu: ['maker', '#/listings', open('.listings li >> nth=1 >> button[aria-haspopup]')], editor: ['maker', '#/listings', open('.listings .cover:has-text("anchor lamp")')], versions: ['maker', '#/listings', open('.listings .cover:has-text("sweater")')], back: ['maker', '#/listings?tab=attention', open('.listings .cover')], new: ['maker', '#/listings/new'],
  import: ['maker', '#/listings/import'], payments: ['maker', '#/payments'], paid: ['maker', '#/payments?tab=paid'], refunded: ['maker', '#/payments?tab=paid', open('.cover >> nth=0')], download: ['maker', '#/payments', open('text=Download')], connect: ['setup', '#/payments'], checking: ['checking', '#/payments'], held: ['held', '#/payments'], stuck: ['stuck', ''], shop: ['maker', '#/shop'], goaway: ['maker', '#/shop', open('text=Go away')], away: ['away', ''], suspended: ['suspended', ''], none: ['maker', '#/orders?q=zzz'],
};
const browser = await chromium.launch({ channel: 'chrome' });
const errors = [];
await Promise.all(Object.entries(SHOTS).filter(([n]) => !only.length || only.includes(n)).map(async ([name, [as, hash, act]], i) => {
  await new Promise((ok) => setTimeout(ok, i * 60));
  const ctx = await browser.newContext({ viewport: SIZES[size], deviceScaleFactor: size === 'phone' ? 2 : 1, hasTouch: size === 'phone', isMobile: size === 'phone' });
  const p = await ctx.newPage();
  p.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${name}: ${m.text()}`); });
  try {
    await p.goto(`${BASE}/seller?as=${as}&look=${look}${hash}`);
    await p.waitForLoadState('networkidle');
    await p.waitForTimeout(250);
    if (act) { await act(p); await p.waitForLoadState('networkidle'); await p.waitForTimeout(250); }
    const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (wide > 0) errors.push(`${name}: ${wide}px wider than the screen`);
    await p.screenshot({ path: `${out}/${name}.png`, fullPage: !['cancel', 'menu', 'download', 'goaway'].includes(name) });
  } catch (e) { errors.push(`${name}: ${e.message.split('\n')[0]}`); }
  await ctx.close();
}));
await browser.close();
console.log(errors.length ? errors.join('\n') : 'No errors');
