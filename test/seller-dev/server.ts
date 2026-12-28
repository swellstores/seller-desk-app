// A stand-in storefront for the seller area: Wave's page rules, block registry and theme colors around the real block and
// the app's real server code, on made-up shops. Run by scripts/seller-dev.mjs. ?as=<shop> ?look=<theme>
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { sellerRoute } from '../../frontend/lib/seller-area';
import { picture } from './pictures';
import { reset, uploads } from './seed';

const LOOKS: Record<string, Record<string, string>> = {
  boardwalk: { 'color-text': '#0c1b33', 'color-muted': '#44526a', 'color-background': '#ffffff', 'color-surface': '#eff3f7', 'color-accent': '#cc1f2b', 'color-on-accent': '#ffffff', 'color-border': '#d5dce5', 'font-body': '"Sofia Sans","Avenir Next",Arial,sans-serif', 'font-heading': '"Sofia Sans Condensed","Avenir Next Condensed","Arial Narrow",sans-serif', radius: '0px', space: '16px' },
  soft: { 'color-text': '#2b2a27', 'color-muted': '#6d675d', 'color-background': '#fbf8f2', 'color-surface': '#f1ebe0', 'color-accent': '#2f5d50', 'color-on-accent': '#ffffff', 'color-border': '#e2d9c9', 'font-body': 'Georgia,serif', 'font-heading': '"Iowan Old Style",Georgia,serif', radius: '16px', space: '16px' },
  dark: { 'color-text': '#eef0f4', 'color-muted': '#a2a9b6', 'color-background': '#0f1217', 'color-surface': '#1a1f27', 'color-accent': '#f2c14e', 'color-on-accent': '#14120a', 'color-border': '#2b323d', 'font-body': 'Inter,"Helvetica Neue",Arial,sans-serif', 'font-heading': 'Inter,"Helvetica Neue",Arial,sans-serif', radius: '8px', space: '16px' },
};
const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src https://cdn.swell.store data: 'self'; font-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'";
const page = (look: string, as: string) => {
  const t = LOOKS[look] ?? LOOKS.boardwalk!;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Sell on Boardwalk</title><style>:root{${Object.entries(t).map(([k, v]) => `--swell-${k}:${v}`).join(';')}}body{margin:0;background:var(--swell-color-background);color:var(--swell-color-text);font:16px/1.5 var(--swell-font-body)}header,footer{padding:16px 24px;border-bottom:1px solid var(--swell-color-border);display:flex;gap:24px;align-items:center}header b{font:800 24px/1 var(--swell-font-heading)}header span{margin-left:auto}footer{border:0;border-top:1px solid var(--swell-color-border);padding:40px 24px}</style></head><body><header><b>Boardwalk</b><span>Cart</span></header><main><div id="block" data-app="seller_desk"></div></main><footer>Help &nbsp; Shipping &nbsp; Returns</footer>
<script>(()=>{const el=document.getElementById('block'),ctx={props:{},app:'seller_desk',block:'seller_area',storefront:{storeId:'boardwalk',storefrontId:'sf1',locale:'${/* en by default */ 'en-US'}',currency:'USD',mode:'live'},page:{type:'app',body:true,app:'seller_desk',page:'seller',params:{}},proxy:'/.swell/apps/seller_desk',href:p=>{if(!p.startsWith('/'))throw new Error('href takes a path from the root');return p},formToken:async()=>'t',onPageChange(){}};const run=r=>{const b=r.blocks.seller_area;window.__clean=b.mount(el,ctx)};const q=window.SwellAppBlocks||[];window.SwellAppBlocks={push:run};q.forEach(run)})()</script><script async src="/embed.js"></script></body></html>`;
};
let slow = 120;
createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://localhost');
  const p = url.pathname;
  const say = (status: number, type: string, body: string | Buffer, more: Record<string, string> = {}) => { res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...more }); res.end(body); };
  try {
    if (p === '/embed.js') return say(200, 'text/javascript', readFileSync('frontend/public/embed.js'));
    if (p.startsWith('/img/')) return say(200, 'image/svg+xml', picture(p.slice(5, -4)), { 'Cache-Control': 'max-age=999' });
    if (p.startsWith('/up/')) return say(200, 'image/jpeg', uploads.get(p.slice(4)) ?? Buffer.alloc(0));
    if (p === '/__reset') { reset(); slow = Number(url.searchParams.get('slow') ?? 120); return say(200, 'text/plain', 'ok'); }
    if (p.startsWith('/.swell/apps/seller_desk/seller/')) {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      await new Promise((ok) => setTimeout(ok, slow));
      const made = await sellerRoute(new Request(`http://localhost${req.url!.replace('/.swell/apps/seller_desk', '/app-api/storefront')}`, { method: req.method, headers: Object.entries(req.headers).filter(([, v]) => typeof v === 'string') as [string, string][], ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) }));
      res.writeHead(made.status, Object.fromEntries(made.headers));
      return res.end(Buffer.from(await made.arrayBuffer()));
    }
    if (p === '/seller') {
      const as = url.searchParams.get('as');
      return say(200, 'text/html; charset=utf-8', page(url.searchParams.get('look') ?? 'boardwalk', as ?? 'maker'), { 'Content-Security-Policy': CSP, ...(as ? { 'Set-Cookie': `as=${as}; Path=/` } : {}) });
    }
    return say(p === '/favicon.ico' ? 204 : 404, 'text/plain', `Another page of the store: ${p}`);
  } catch (error) { console.error(error); say(500, 'text/plain', String(error)); }
}).listen(Number(process.env.PORT ?? 4177), () => console.log(`Seller area: http://localhost:${process.env.PORT ?? 4177}/seller?as=maker`));
