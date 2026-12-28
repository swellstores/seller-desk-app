// Screenshots of the order sidebar's Sellers card (components/OrderSellers.tsx), for looking at it without a store.
//
//   node scripts/component-shots.mjs [--out folder]
//
// Bundles the card with Swell UI and Preact, mounts it in a box as wide as the sidebar and answers its call from the
// stand-ins below. Light and dark, every state. Exits 1 when it throws or is wider than its box.
import { existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'x.js'));
const at = process.argv.indexOf('--out');
const OUT = resolve(at > 0 ? process.argv[at + 1] : join(ROOT, 'frontend/.shots'));
const { chromium } = require('playwright-core');
const { build } = require('esbuild');

const js = (await build({
  stdin: { resolveDir: ROOT, loader: 'tsx', contents: `
import { configure } from '@swell/swell-ui';
import { h, render } from 'preact';
import Card from './components/OrderSellers.tsx';
window.mount = (answer, theme) => {
  configure({ theme });
  document.documentElement.dataset.theme = theme;
  const fetch = async () => (answer === 'never' ? new Promise(() => {}) : new Response(JSON.stringify(answer ?? { error: 'No' }), { status: answer ? 200 : 500 }));
  render(h(Card, { context: { record: { id: 'o1' } }, fetch }), document.getElementById('root'));
};` },
  bundle: true, write: false, format: 'esm', jsx: 'automatic', jsxImportSource: 'preact', logLevel: 'error',
})).outputFiles[0].text;

const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
const money = (state, more = {}) => ({ state, reason: null, due: 87.2, sent: 0, owed: 0, date: null, ...more });
const part = (n, name, more = {}) => ({ id: `p${n}`, seller: { id: `s${n}`, name }, status: 'to_ship', late: false, ship_by: day(2), date_shipped: null, money: money('after_shipping'), attention: false, items: 1, total: 88, ...more });
const card = (parts, more = {}) => ({ marketplace: true, currency: 'USD', to_refund: 0, cancel_note: null, store_items: 0, disputed: false, to_divide: 0, page: 'https://demo.swell.store/admin/test/app/seller_desk/orders/o1', parts, ...more });
const sent = { status: 'shipped', date_shipped: day(-3) };
const SHOTS = [
  ['to-ship', card([part(1, 'North Pier Lighting'), part(2, 'Bosun & Daughter', { items: 3, total: 144, late: true, ship_by: day(-2) })], { store_items: 1 })],
  ['paid', card([part(1, 'North Pier Lighting', { ...sent, money: money('paid', { sent: 87.2, date: day(-1) }) }), part(2, 'The Very Long Name Chandlery and Marine Supply Company', { ...sent, items: 2, total: 1210.5, money: money('scheduled', { due: 1100, date: day(4) }) })])],
  ['waits', card([part(1, 'Copper Finch', { ...sent, attention: true, money: money('held', { reason: 'balance_low' }) }), part(2, 'Third Shelf Ceramics', { ...sent, money: money('owes', { owed: 12.5 }) }), part(3, 'Kelp Row', { status: 'canceled', money: money('none') })], { to_refund: 104, cancel_note: 'Kelp Row: 2 × Seaweed print, framed. The glass was cracked.' })],
  ['divide', card([part(1, 'North Pier Lighting', { ...sent, money: money('held', { reason: 'refund_to_place' }) }), part(2, 'Bosun & Daughter', { ...sent, money: money('held', { reason: 'refund_to_place' }) })], { to_divide: 45, disputed: true })],
  ['unpaid', card([part(1, 'North Pier Lighting', { ...sent, money: money('held', { reason: 'order_unpaid' }) }), part(2, 'Bosun & Daughter', { money: money('held', { reason: 'order_unpaid' }) })])],
  ['none', card([], { marketplace: false })],
  ['loading', 'never'],
  ['failed', null],
];

mkdirSync(OUT, { recursive: true });
const exe = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(existsSync);
const browser = await chromium.launch({ headless: true, executablePath: exe });
let failed = false;
try {
  for (const [name, answer] of SHOTS) {
    for (const scheme of ['light', 'dark']) {
      const page = await browser.newPage({ viewport: { width: 368, height: 200 }, colorScheme: scheme, deviceScaleFactor: 2, locale: 'en-US' });
      const problems = [];
      page.on('pageerror', (e) => problems.push(String(e).split('\n')[0]));
      await page.route('http://components.test/**', (route) =>
        route.request().url().endsWith('/bundle.js')
          ? route.fulfill({ contentType: 'text/javascript', body: js })
          : route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:24px;background:var(--swell-color-background,#fff)}#root{width:320px}</style><div id="root"></div><script type="module" src="/bundle.js"></script>' }));
      await page.goto('http://components.test/', { waitUntil: 'load' });
      await page.evaluate(([a, t]) => window.mount(a, t), [answer, scheme]);
      await page.waitForTimeout(500);
      const size = await page.evaluate(() => { const r = document.getElementById('root'); return { over: r.scrollWidth - r.clientWidth, tall: r.clientHeight }; });
      if (size.over > 1) problems.push(`${size.over}px wider than its box`);
      if ((name === 'none') !== (size.tall === 0)) problems.push(name === 'none' ? 'takes up room on an order without sellers' : 'shows nothing');
      await page.screenshot({ path: join(OUT, `card-${name}-${scheme}.png`), fullPage: true });
      if (problems.length) {
        failed = true;
        console.error(`${name} ${scheme}: ${problems.join('; ')}`);
      }
      await page.close();
    }
  }
  console.log(`screenshots in ${OUT}`);
} finally {
  await browser.close();
}
process.exit(failed ? 1 : 0);
