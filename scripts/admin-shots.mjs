// Screenshots of the store's pages, for looking at the UI without a store.
//
//   node scripts/admin-shots.mjs [--out folder] [--only overview,listings-edit] [--widths 1280,390] [--schemes light,dark]
//
// Starts the frontend's dev server, opens each page in headless Chrome and answers its calls with the app's own server
// code over a store in memory (scripts/admin-store.ts). The dashboard's look is the one Swell serves. Exits 1 when a page
// throws, scrolls sideways or doesn't do what the click should.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(ROOT, 'x.js'));
const arg = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : dflt;
};
const OUT = resolve(arg('out', join(ROOT, 'frontend/.shots')));
const only = arg('only', '').split(',').filter(Boolean);
const widths = arg('widths', '1280,390').split(',').map(Number);
const schemes = arg('schemes', 'light,dark').split(',');
const PORT = Number(arg('port', 4319));
const LOOK = 'https://swell-apps.swell.store/.swell/ui/v1/dashboard';
mkdirSync(OUT, { recursive: true });

// the stand-in store, with the test helpers' vitest pieces stubbed out
const { chromium } = require('playwright-core');
const { build } = require('esbuild');
const work = mkdtempSync(join(OUT, '.store-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));
await build({
  entryPoints: [join(ROOT, 'scripts/admin-store.ts')], outfile: join(work, 'store.mjs'), bundle: true, format: 'esm', platform: 'node', logLevel: 'error',
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /^(vitest|cloudflare:test)$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const env = {}; export const vi = { fn: () => () => {}, spyOn: (o, k) => ({ mockImplementation: (f) => { o[k] = f; } }) };' }));
  } }],
});
const look = Object.fromEntries(await Promise.all(['css', 'js'].map(async (x) => [x, await (await fetch(`${LOOK}.${x}`)).text()])));
const realFetch = globalThis.fetch;
const { store, IDS, drawing } = await import(pathToFileURL(join(work, 'store.mjs')).href);

const button = (page, name) => page.locator('swell-button', { hasText: name }).first();
const see = (page, text) => page.getByText(text).first().waitFor({ timeout: 5000 });
const PAGES = [
  { name: 'overview', path: '/' },
  { name: 'overview-chart', path: '/', act: async (p) => { const c = p.locator('.chart-columns > div').nth(24); await c.hover(); } },
  { name: 'overview-setup', path: '/', store: 'new' },
  { name: 'overview-setup-one', path: '/', store: 'new', act: async (p) => { await button(p, 'Looks good').click(); await see(p, '1 of 4 done'); } },
  { name: 'overview-nokey', path: '/', store: 'nokey' },
  { name: 'overview-quiet', path: '/', store: 'quiet' },
  { name: 'overview-slow', path: '/', slow: true },
  { name: 'overview-failed', path: '/', fail: true },
  { name: 'signed-out', path: '/', out: true },
  { name: 'applications', path: '/applications', act: async (p, w) => { if (w < 900) await p.locator('.queue-row').first().click(); } },
  { name: 'applications-list', path: '/applications?tab=all' },
  { name: 'applications-decline', path: '/applications', act: async (p, w) => { if (w < 900) await p.locator('.queue-row').first().click(); await button(p, 'Decline').click(); } },
  { name: 'applications-same', path: `/applications?id=000200000000000000000002` },
  { name: 'applications-approve', path: '/applications', act: async (p, w) => { if (w < 900) await p.locator('.queue-row').first().click(); await see(p, 'As a customer'); await p.keyboard.press('a'); await see(p, 'is approved'); await see(p, 'You already have a seller called'); } },
  // the second click of a double-click lands on the next one's button, which isn't a decision on it
  { name: 'applications-double', path: '/applications', act: async (p, w) => { if (w < 900) return; const n = await p.locator('.queue-row').count(); await button(p, 'Approve').dblclick(); await p.waitForTimeout(700); const left = await p.locator('.queue-row').count(); if (left !== n - 1) throw new Error(`a double-click decided ${n - left} applications`); } },
  // two decisions in a row, with the store's answers slower than the clicks: what's decided never comes back
  { name: 'applications-quick', path: '/applications', lag: true, act: async (p, w) => {
    if (w < 900) return;
    const names = () => p.locator('.queue-row strong').allTextContents();
    const before = await names();
    for (let i = 0; i < 2; i++) { await button(p, 'Approve').click(); if (!i) await p.waitForTimeout(1100); }
    for (let i = 0; i < 25; i++) {
      const back = (await names()).filter((x) => before.slice(0, 2).includes(x));
      if (back.length) throw new Error(`${back.join()} came back after it was approved`);
      await p.waitForTimeout(150);
    }
  } },
  { name: 'applications-many', path: '/applications?page=3', store: 'many' },
  { name: 'applications-empty', path: '/applications', store: 'new' },
  { name: 'listings', path: '/listings' },
  { name: 'listings-edit', path: `/listings?id=${IDS.lantern}` },
  { name: 'listings-new', path: `/listings?id=${IDS.rope}` },
  { name: 'listings-back', path: `/listings?id=${IDS.rope}`, act: async (p) => { await p.locator('.decide swell-button').first().waitFor(); await p.waitForTimeout(200); await p.keyboard.press('s'); await p.locator('.starters button').first().click(); } },
  // another tab shows its own first listing, not the one that was open
  { name: 'listings-tabs', path: `/listings?id=${IDS.rope}`, act: async (p, w) => { if (w < 900) return; await p.locator('.queue-open h2').waitFor(); await p.getByText('Live', { exact: true }).first().click(); await p.waitForTimeout(900); const [row, open] = [await p.locator('.queue-row strong').first().textContent(), await p.locator('.queue-open h2').textContent()]; if (row !== open) throw new Error(`the tab starts with ${row}, and ${open} is open`); } },
  { name: 'listings-photo', path: `/listings?id=${IDS.rope}`, act: async (p) => { await p.locator('.photos button').first().click(); } },
  { name: 'listings-down', path: `/listings?tab=taken_down&id=${IDS.down}` },
  { name: 'listings-approve', path: '/listings', act: async (p, w) => { if (w < 900) await p.locator('.queue-row').first().click(); await p.locator('.decide swell-button').first().waitFor(); await p.waitForTimeout(200); await p.keyboard.press('a'); await p.locator('.toast').waitFor(); await p.waitForTimeout(500); } },
  { name: 'listings-search', path: '/listings?search=nothing+like+this' },
  { name: 'listings-search-tab', path: '/listings?tab=review&search=mug+rack' },
  { name: 'sellers-search', path: '/sellers?search=saltbox' },
  { name: 'sellers', path: '/sellers?tab=all' },
  { name: 'sellers-empty', path: '/sellers', store: 'new' },
  { name: 'seller', path: `/sellers/${IDS.seller}` },
  { name: 'seller-save', path: `/sellers/${IDS.seller}`, act: async (p) => { await p.locator('swell-input[label="Commission"] input').fill('120'); await p.waitForTimeout(150); await button(p, 'Save').click(); await see(p, 'Enter a percentage'); } },
  { name: 'seller-email', path: `/sellers/${IDS.seller}`, act: async (p) => { await p.locator('swell-input[label="Email for orders and payments"] input').fill('orders@northpier.example'); await see(p, 'gets an email about the change'); await p.getByText('gets an email about the change').scrollIntoViewIfNeeded(); } },
  { name: 'seller-suspend', path: `/sellers/${IDS.seller}`, act: async (p) => { await button(p, 'Suspend').click(); } },
  { name: 'seller-blocked', path: `/sellers/${IDS.blocked}` },
  { name: 'seller-suspended', path: `/sellers/${IDS.suspended}` },
  { name: 'seller-setup', path: `/sellers/${IDS.fresh}` },
  { name: 'seller-setup-closed', path: `/sellers/${IDS.fresh}`, act: async (p) => { await see(p, 'set up payments yet'); await button(p, 'Close').click(); await button(p, 'Close the shop').click(); await see(p, 'Their listings are off sale'); await p.waitForTimeout(400); if (await p.getByText('set up payments yet').count()) throw new Error('a closed shop is still asked to set up payments'); } },
  { name: 'seller-orphan', path: `/sellers/${IDS.orphan}` },
  { name: 'seller-account', path: `/sellers/${IDS.orphan}`, act: async (p) => { await button(p, 'Choose a customer').click(); await p.locator('dialog input, [role=dialog] input').first().fill('Dele.Adeyemi@example.com'); await see(p, '2 orders'); } },
  { name: 'seller-account-taken', path: `/sellers/${IDS.orphan}`, act: async (p) => { await button(p, 'Choose a customer').click(); await p.locator('dialog input, [role=dialog] input').first().fill('hello@kelprow.example'); await see(p, 'Runs Kelp Row'); } },
  { name: 'seller-account-save', path: `/sellers/${IDS.orphan}`, act: async (p) => { await button(p, 'Choose a customer').click(); await p.locator('dialog input, [role=dialog] input').first().fill('dele.adeyemi@example.com'); await see(p, '2 orders'); await button(p, 'Use this account').click(); await see(p, 'now runs Copper Finch'); await see(p, 'Signs in as'); } },
  { name: 'seller-gone', path: '/sellers/ffffffffffffffffffffffff' },
  { name: 'orders', path: '/orders' },
  { name: 'orders-all', path: '/orders?tab=all' },
  { name: 'orders-seller', path: `/orders?seller=${IDS.seller}` },
  { name: 'order', path: `/orders/${IDS.order}` },
  { name: 'order-disputed', path: `/orders/${IDS.disputed}` },
  { name: 'order-canceled', path: `/orders/${IDS.canceled}` },
  { name: 'order-unpaid', path: `/orders/${IDS.unpaid}` },
  { name: 'payments', path: '/payments' },
  { name: 'payments-unshipped', path: '/payments?tab=unshipped' },
  { name: 'payments-attention', path: '/payments?tab=attention' },
  { name: 'payments-held', path: '/payments?tab=held' },
  { name: 'payments-owed', path: '/payments?tab=owed' },
  { name: 'payments-sent', path: '/payments?tab=sent' },
  { name: 'payments-nokey', path: '/payments', store: 'nokey' },
  { name: 'refunds', path: '/refunds' },
  { name: 'refunds-over', path: '/refunds', act: async (p) => { const f = p.locator('.share input').first(); await f.fill('500'); } },
  { name: 'refunds-done', path: '/refunds?tab=done' },
  { name: 'refunds-place', path: '/refunds', act: async (p) => { await p.getByText('Your store pays').first().click(); await button(p, 'Divide the refund').click(); await see(p, 'is divided'); } },
  { name: 'refunds-back', path: '/refunds?tab=back' },
  { name: 'disputes', path: '/disputes' },
  { name: 'disputes-closed', path: '/disputes?tab=closed' },
  { name: 'back-button', path: '/', act: async (p) => { await p.locator('.nav a', { hasText: 'Sellers' }).click(); await p.locator('.table .cover').first().click(); await see(p, 'Your notes'); await p.goBack(); await p.locator('.table').waitFor(); await p.goBack(); await see(p, 'Needs you'); } },
].filter((p) => !only.length || only.includes(p.name) || only.includes(p.name.split('-')[0]));

const server = spawn('npx', ['vite', 'dev', '--port', String(PORT), '--strictPort'], { cwd: join(ROOT, 'frontend'), stdio: 'ignore', detached: true });
const stop = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch {} };
process.on('exit', stop);
const base = `http://localhost:${PORT}`;
for (let i = 0; i < 120; i++) {
  try { if ((await realFetch(base)).ok) break; } catch {}
  await new Promise((r) => setTimeout(r, 500));
}
const exe = process.env.CHROME_PATH || ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'].find(existsSync);
const browser = await chromium.launch({ headless: true, executablePath: exe });
let failed = false;

async function shoot(shot, width, scheme) {
  const wide = width > 600;
  const context = await browser.newContext({ viewport: { width, height: wide ? 900 : 844 }, colorScheme: scheme, deviceScaleFactor: wide ? 1 : 2, locale: 'en-US', extraHTTPHeaders: { 'Swell-Dashboard-Scheme': scheme } });
  const ask = store(shot.store);
  await context.route('**/.swell/ui/v1/dashboard.*', (route) => {
    const js = route.request().url().includes('.js');
    return route.fulfill({ status: 200, contentType: js ? 'text/javascript' : 'text/css', body: js ? look.js : look.css });
  });
  await context.route('https://photos.test/**', (route) => route.fulfill({ status: 200, contentType: 'image/svg+xml', body: drawing(new URL(route.request().url()).pathname.slice(1).replace('.svg', '')) }));
  await context.route('**/app-api/admin/**', async (route) => {
    if (shot.slow) return; // never answered: the page stays as it is while loading
    const answer = shot.out ? { status: 401, body: { error: 'Sign in' } } : shot.fail && !route.request().url().includes('/session') ? { status: 500, body: { error: 'Something went wrong. Please try again.' } }
      : await ask(route.request().method(), new URL(route.request().url()), route.request().postDataJSON() ?? {}).catch((e) => ({ status: 500, body: { error: String(e?.stack ?? e) } }));
    if (shot.lag) await new Promise((r) => setTimeout(r, route.request().method() === 'GET' ? 700 : 900));
    if (answer.status === 500 && !shot.fail) problems.push(String(answer.body.error).split('\n').slice(0, 2).join(' '));
    return route.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) });
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(String(e).split('\n')[0]));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && problems.push(m.text().slice(0, 300)));
  try {
    await page.goto(`${base}${shot.path}`, { waitUntil: shot.slow ? 'load' : 'networkidle', timeout: 60_000 });
    await page.waitForSelector(shot.slow ? '.ghost, .bones' : '.panel:not(.ghost), .queue, .empty', { timeout: 30_000 });
    await page.waitForTimeout(250);
    if (shot.act) {
      await shot.act(page, width);
      await page.waitForTimeout(350);
    }
  } catch (e) {
    problems.push(String(e).split('\n').slice(0, 3).join(' '));
  }
  // a page wider than its window scrolls sideways: a layout bug on a phone
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth).catch(() => 0);
  if (over > 1) problems.push(`the page is ${over}px wider than the window`);
  await page.screenshot({ path: join(OUT, `${shot.name}-${width}-${scheme}.png`), fullPage: !shot.act });
  if (problems.length) {
    failed = true;
    console.error(`${shot.name} ${width} ${scheme}: ${[...new Set(problems)].join('; ')}`);
  }
  await context.close();
}

try {
  const jobs = PAGES.flatMap((shot) => widths.flatMap((width) => schemes.map((scheme) => () => shoot(shot, width, scheme))));
  // the first one alone: the dev server is still putting the code together
  await jobs.shift()?.();
  await Promise.all(Array.from({ length: 4 }, async () => { for (let job; (job = jobs.shift());) await job(); }));
  writeFileSync(join(OUT, 'done.txt'), new Date().toISOString());
  console.log(`screenshots in ${OUT}`);
} finally {
  await browser.close();
  stop();
}
process.exit(failed ? 1 : 0);
