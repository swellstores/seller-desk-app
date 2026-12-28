// Packing slips: one page an order, printed from a frame of their own so nothing of the storefront is on the paper.
// They go in the box, so they carry no prices and nothing a gift shouldn't show.
import type { Me, OrderDetail } from '../types';
import { load, peek } from './api';
import { addressLines } from './address';
import { day } from './format';

const CSS = `@page{margin:16mm}*{box-sizing:border-box;margin:0}body{font:11pt/1.45 -apple-system,"Segoe UI",Helvetica,Arial,sans-serif;color:#000}
section{break-after:page}section:last-child{break-after:auto}header{display:flex;justify-content:space-between;gap:24px;padding-bottom:12px;border-bottom:1.5px solid #000}
h1{font-size:18pt;line-height:1.15}h2{font-size:9pt;font-weight:600;margin:20px 0 4px;color:#444}header p{text-align:right}
table{width:100%;border-collapse:collapse;margin-top:20px}th{font-size:9pt;text-align:left;color:#444;border-bottom:1px solid #000;padding:0 0 6px}td{padding:9px 0;border-bottom:1px solid #ccc;vertical-align:top}
th:last-child,td:last-child{text-align:right;width:60px}td small{display:block;color:#444;font-size:9pt}.box{width:26px}.box i{display:inline-block;width:13px;height:13px;border:1.2px solid #000}
.note{margin-top:20px;padding:10px 12px;border:1px solid #999;white-space:pre-wrap}footer{margin-top:24px;font-size:9pt;color:#444;white-space:pre-wrap}`;

export async function printSlips(ids: string[], me: Me): Promise<void> {
  const orders: OrderDetail[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    const part = ids.slice(i, i + 5);
    await Promise.all(part.map((id) => (peek(`orders/${id}`) ? null : load(`orders/${id}`))));
    for (const id of part) { const o = peek<OrderDetail>(`orders/${id}`); if (!o) throw new Error('Some orders didn’t load. Try again.'); orders.push(o); }
  }
  const frame = document.createElement('iframe');
  Object.assign(frame.style, { position: 'fixed', width: '0', height: '0', border: '0', insetInlineEnd: '0', bottom: '0' });
  frame.setAttribute('aria-hidden', 'true');
  document.body.append(frame);
  const d = frame.contentDocument!;
  const el = (tag: string, cls = '', ...kids: (Node | string | null | false | undefined)[]) => { const e = d.createElement(tag); if (cls) e.className = cls; e.append(...kids.filter((k): k is Node | string => Boolean(k))); return e; };
  d.title = orders.length === 1 ? `Packing slip ${orders[0]!.number}` : 'Packing slips';
  d.head.append(el('style', '', CSS));
  const seller = me.seller!;
  for (const o of orders) {
    const rows = o.lines.filter((l) => l.ships && l.quantity - l.canceled > 0);
    d.body.append(el('section', '',
      el('header', '', el('div', '', el('h1', '', seller.name), el('div', '', me.store.name ? `Sold at ${me.store.name}` : '')), el('p', '', el('strong', '', `Order ${o.number}`), d.createElement('br'), day(o.date, { long: true }))),
      el('h2', '', 'Ship to'), ...addressLines(o.buyer).map((l) => el('div', '', l)),
      el('table', '', el('thead', '', el('tr', '', el('th', 'box'), el('th', '', 'Item'), el('th', '', 'Quantity'))),
        el('tbody', '', ...rows.map((l) => el('tr', '', el('td', 'box', el('i')), el('td', '', l.name, (l.options ?? l.variant) && el('small', '', l.options ?? l.variant), l.sku && el('small', '', `SKU ${l.sku.startsWith(`${seller.sku_prefix}-`) ? l.sku.slice(seller.sku_prefix.length + 1) : l.sku}`)), el('td', '', String(l.quantity - l.canceled)))))),
      o.buyer.note && el('div', 'note', o.buyer.note),
      seller.returns_policy && el('footer', '', el('strong', '', 'Returns'), d.createElement('br'), seller.returns_policy)));
  }
  await new Promise((r) => setTimeout(r, 60));
  const w = frame.contentWindow!;
  w.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 500));
  setTimeout(() => frame.remove(), 300_000);
  w.focus();
  w.print();
}
