import { useEffect, useRef, useState } from 'preact/hooks';
import { peek, put, readAhead, send, stale, useRead } from '../lib/api';
import { addressLines } from '../lib/address';
import { carrierOf } from '../lib/carriers';
import { count, day, money, percent, plural, shipBy } from '../lib/format';
import { heldWhy, moneyChip, moneyWhen } from '../lib/money-words';
import { printSlips } from '../lib/print';
import { go, to } from '../lib/router';
import type { Amounts, Errors, Line, OrderDetail, OrderRow, Page } from '../types';
import { Icon } from '../ui/icons';
import { Bones, Button, Chip, Copy, cx, Dialog, Field, FormError, Input, Notice, Select, showFirstError, Textarea, Thumb, Trouble, useSay } from '../ui/kit';
import { Title, useArea } from '../app';
import { ORDER_STATUS } from './orders';

const left = (l: Line) => (l.ships ? l.left : 0);
const cancelable = (l: Line) => Math.max(0, l.quantity - l.canceled - l.shipped);
const ownSku = (sku: string | null, prefix: string) => (sku && prefix && sku.startsWith(`${prefix}-`) ? sku.slice(prefix.length + 1) : sku);

// The order to send after this one: the next most urgent known
function nextToShip(id: string): string | null {
  const rows = [...(peek<Page<OrderRow>>('orders?tab=to_ship')?.results ?? []), ...(peek<{ orders: OrderRow[] }>('home')?.orders ?? [])];
  return rows.find((o) => o.id !== id && (o.status === 'to_ship' || o.status === 'part_shipped'))?.id ?? null;
}

export function OrderScreen({ id }: { id: string }) {
  const { me, seller } = useArea();
  const say = useSay();
  const { data: o, error, again } = useRead<OrderDetail>(`orders/${id}`);
  const [canceling, setCanceling] = useState(false);
  const back = { href: to('orders', { tab: o?.status === 'shipped' ? 'shipped' : o?.status === 'canceled' ? 'canceled' : '' }), label: 'Orders' };
  if (error) return <><Title back={{ href: to('orders'), label: 'Orders' }}>Order</Title><Trouble error={error} again={again} /></>;
  if (!o) return <><Title back={{ href: to('orders'), label: 'Orders' }}>Order</Title><Bones rows={5} tall /></>;
  const open = o.status === 'to_ship' || o.status === 'part_shipped';
  const toSend = o.lines.filter((l) => left(l) > 0);
  const lines = addressLines(o.buyer);
  const changed = (next: OrderDetail) => { put(`orders/${id}`, next); stale('orders', 'home', 'payments'); };
  return (
    <>
      <Title back={back} side={<>{o.lines.some((l) => l.ships && l.quantity > l.canceled) ? <Button icon="print" onClick={() => printSlips([id], me).catch((e) => say({ text: e.message, tone: 'bad' }))}>Packing slip</Button> : null}</>}>Order {o.number}</Title>
      <p class="sub"><Chip tone={o.late ? 'bad' : ORDER_STATUS[o.status].tone}>{o.late ? 'Late' : ORDER_STATUS[o.status].text}</Chip><span>Ordered {day(o.date, { long: true })}</span>{open && o.ship_by ? <span>{shipBy(o.ship_by, o.late)}</span> : null}{o.date_shipped && o.status === 'shipped' ? <span>Shipped {day(o.date_shipped, { long: true })}</span> : null}</p>
      <div class="split">
        <div class="stack">
          {o.buyer.note ? <Notice icon="info" title="Note from the shopper">{o.buyer.note}</Notice> : null}
          {toSend.length ? <Ship key={o.shipments.length} order={o} lines={toSend} onDone={changed} onCancel={() => setCanceling(true)} /> : null}
          <Lines title={toSend.length && toSend.length < o.lines.length ? 'Everything in this order' : 'Items'} order={o} hide={toSend.length === o.lines.length && o.status === 'to_ship'} />
          {o.shipments.length ? (
            <section class="block" aria-labelledby="shipments"><header><h2 id="shipments">Shipments</h2></header><ul class="shipments">{o.shipments.map((s) => (
              <li key={s.id}><Icon name="truck" /><div><strong>{s.carrier ?? 'Shipped'}{s.tracking_code ? <span class="code">{s.tracking_url ? <a href={s.tracking_url} target="_blank" rel="noopener">{s.tracking_code}</a> : s.tracking_code}<Copy text={s.tracking_code} label="Copy tracking number" /></span> : null}</strong><p>{day(s.date)}: {s.items.map((i) => `${i.quantity === null ? '' : `${count(i.quantity)} × `}${i.name}${i.variant ? `, ${i.variant}` : ''}`).join('; ')}</p></div></li>
            ))}</ul></section>
          ) : null}
        </div>
        <aside class="stack">
          <section class="block" aria-labelledby="shipto"><header><h2 id="shipto">Ship to</h2>{lines.length > 1 ? <Copy text={lines.join('\n')} label="Copy address" /> : null}</header>
            {lines.length > 1 ? <address>{lines.map((l, i) => <span key={i}>{l}</span>)}{o.buyer.phone ? <a href={`tel:${o.buyer.phone.replace(/[^+\d]/g, '')}`}>{o.buyer.phone}</a> : null}</address> : <p class="calm">{o.lines.some((l) => l.ships) ? 'No address on this order. Ask the store.' : `Nothing to post. Sold to ${o.buyer.name || 'a shopper'}.`}</p>}
          </section>
          <section class="block" aria-labelledby="earn"><header><h2 id="earn">What you get</h2>{(() => { const c = moneyChip(o.money); return c ? <Chip tone={c.tone}>{c.text}</Chip> : null; })()}</header>
            <Breakdown amounts={o.amounts} currency={o.currency} rates={o.lines.map((l) => l.rate)} />
            {o.money.state === 'held' ? <Notice tone="warn">{heldWhy(o.money)}{o.money.reason === 'seller_not_ready' ? <> <a href={to('payments')}>Set up payments</a></> : null}</Notice> : o.money.state !== 'none' ? <p class="muted">{moneyWhen(o.money, me.sell, seller, o.currency)}</p> : null}
            {o.payments.length > 1 || (o.payments.length && o.money.sent !== o.money.due) ? <dl class="lines small">{o.payments.map((p) => <div key={p.id}><dt>{day(p.date)}, {p.kind === 'transfer' ? 'sent to you' : p.kind === 'reversal' ? 'taken back' : 'kept for what you owed'}</dt><dd>{money(p.kind === 'reversal' ? -p.amount : p.amount, o.currency)}</dd></div>)}</dl> : null}
          </section>
        </aside>
      </div>
      {canceling ? <Cancel order={o} onClose={() => setCanceling(false)} onDone={(next, n) => { changed(next); setCanceling(false); say(`${plural(n, 'item')} canceled. The store refunds the shopper.`); }} /> : null}
    </>
  );
}

export function Breakdown({ amounts: a, currency, rates }: { amounts: Amounts; currency: string; rates?: number[] }) {
  const one = rates && new Set(rates).size === 1 ? rates[0]! : null;
  const rows: [string, number][] = [['Items', a.items], ['Discounts', -a.discounts], ['Shipping', a.shipping], ['Tax', a.tax], [one === null ? 'Commission' : `Commission, ${percent(one)}`, -a.commission], ['Order fee', -a.fee], ['Refunds', -a.refunds]];
  return <dl class="lines">{rows.filter(([k, v], i) => i === 0 || v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{money(v, currency)}</dd></div>)}<div class="sum"><dt>Your share</dt><dd>{money(a.net, currency)}</dd></div></dl>;
}

function Lines({ title, order, hide }: { title: string; order: OrderDetail; hide: boolean }) {
  const { seller } = useArea();
  if (hide) return null;
  return (
    <section class="block" aria-labelledby="items"><header><h2 id="items">{title}</h2></header>
      <ul class="lineitems">{order.lines.map((l) => {
        const kept = l.quantity - l.canceled;
        return (
          <li key={l.item_id} class={cx(!kept && 'gone')}><Thumb src={l.image} size={48} /><div><strong>{l.name}</strong><p>{[l.options ?? l.variant, ownSku(l.sku, seller.sku_prefix) && `SKU ${ownSku(l.sku, seller.sku_prefix)}`].filter(Boolean).join(' · ')}</p>
            <p class="states">{[l.shipped && kept ? (l.shipped >= kept ? 'Shipped' : `${count(l.shipped)} of ${count(kept)} shipped`) : null, l.canceled ? (kept ? `${count(l.canceled)} canceled` : 'Canceled') : null, l.returned ? `${count(l.returned)} returned` : null, !l.ships ? 'Digital' : null].filter(Boolean).join(' · ')}</p></div>
            <span class="qty">{count(l.quantity)} × {money(l.price, order.currency)}</span></li>
        );
      })}</ul>
    </section>
  );
}

const Stepper = ({ value, max, onValue, label }: { value: number; max: number; onValue: (n: number) => void; label: string }) => (
  <span class="stepper" role="group" aria-label={label}>
    <button type="button" aria-label="One less" aria-disabled={value <= 0 || undefined} onClick={() => { if (value > 0) onValue(value - 1); }}>−</button>
    <output aria-live="polite">{count(value)}</output><span class="of">of {count(max)}</span>
    <button type="button" aria-label="One more" aria-disabled={value >= max || undefined} onClick={() => { if (value < max) onValue(value + 1); }}>+</button>
  </span>
);

function Ship({ order, lines, onDone, onCancel }: { order: OrderDetail; lines: Line[]; onDone: (o: OrderDetail) => void; onCancel: () => void }) {
  const { me, seller } = useArea();
  const say = useSay();
  const box = useRef<HTMLFormElement>(null);
  // one key for this form: sent twice, it ships once
  const [key] = useState(() => crypto.randomUUID());
  const [chose, setChose] = useState<Record<string, number>>({});
  const n = (l: Line) => Math.min(chose[l.item_id] ?? l.left, l.left);
  const [code, setCode] = useState('');
  const [carrier, setCarrier] = useState(() => { try { return localStorage.getItem('seller-desk:carrier') ?? ''; } catch { return ''; } });
  const [chosen, setChosen] = useState(false);
  const [other, setOther] = useState('');
  const [url, setUrl] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const total = lines.reduce((s, l) => s + n(l), 0);
  const all = lines.reduce((s, l) => s + l.left, 0);
  const many = lines.length > 1 || all > 1;
  const typed = (v: string) => { setCode(v); const c = carrierOf(v); if (c && !chosen) setCarrier(c); };
  const next = nextToShip(order.id);
  useEffect(() => { if (next) readAhead(`orders/${next}`); }, [next]);
  const submit = async (e: Event) => {
    e.preventDefault();
    if (!total) return setErrors({ items: 'Choose at least one item.' });
    setBusy(true);
    const items = lines.map((l) => ({ item_id: l.item_id, quantity: n(l) })).filter((i) => i.quantity);
    const r = await send<{ ok: true }>(`orders/${order.id}/ship`, { key, items, carrier: carrier === 'other' ? '' : carrier, carrier_name: carrier === 'other' ? other : '', tracking_code: code.trim(), tracking_url: carrier === 'other' ? url.trim() : '' });
    setBusy(false);
    if (r.errors) { setErrors(r.errors); showFirstError(box.current); return; }
    if (chosen && carrier && carrier !== 'other') try { localStorage.setItem('seller-desk:carrier', carrier); } catch { /* fine */ }
    const after = order.lines.map((l) => { const q = items.find((i) => i.item_id === l.item_id)?.quantity ?? 0; return { ...l, shipped: l.shipped + q, left: l.left - q }; });
    const done = after.every((l) => left(l) <= 0);
    const name = carrier === 'other' ? other.trim() || null : me.carriers.find((c) => c.id === carrier)?.name ?? null;
    onDone({ ...order, lines: after, status: done ? 'shipped' : 'part_shipped', late: done ? false : order.late, date_shipped: done ? new Date().toISOString() : order.date_shipped, shipments: [...order.shipments, { id: key, date: new Date().toISOString(), carrier: name, tracking_code: code.trim() || null, tracking_url: null, items: items.map((i) => { const l = order.lines.find((x) => x.item_id === i.item_id)!; return { ...i, name: l.name, variant: l.variant }; }) }] });
    say({ text: done ? `Order ${order.number} is marked as shipped.` : `${plural(total, 'item')} marked as shipped.`, ...(done && next ? { action: { label: 'Next order', run: () => go(to(`orders/${next}`)) } } : {}) });
  };
  return (
    <form class="panel ship" ref={box} onSubmit={submit} noValidate>
      <h2>{order.shipments.length ? 'Ship the rest' : 'Ship this order'}</h2>
      <ul class="lineitems">{lines.map((l) => (
        <li key={l.item_id}><Thumb src={l.image} size={48} /><div><strong>{l.name}</strong><p>{[l.options ?? l.variant, ownSku(l.sku, seller.sku_prefix) && `SKU ${ownSku(l.sku, seller.sku_prefix)}`].filter(Boolean).join(' · ')}</p></div>
          {many ? <Stepper label={`How many of ${l.name}`} value={n(l)} max={l.left} onValue={(v) => { setChose((s) => ({ ...s, [l.item_id]: v })); setErrors({}); }} /> : <span class="qty">1</span>}</li>
      ))}</ul>
      {errors.items ? <p class="err" role="alert">{errors.items}</p> : null}
      <div class="two tracking">
        <Field label="Tracking number" optional>{(a) => <Input {...a} value={code} onValue={typed} autoComplete="off" maxLength={100} />}</Field>
        <Field label="Carrier" optional>{(a) => <Select {...a} value={carrier} onValue={(v) => { setCarrier(v); setChosen(true); }} options={[{ id: '', name: 'No carrier' }, ...me.carriers, { id: 'other', name: 'Another carrier' }]} />}</Field>
      </div>
      {carrier === 'other' ? <div class="two"><Field label="Carrier’s name">{(a) => <Input {...a} value={other} onValue={setOther} maxLength={60} />}</Field><Field label="Tracking link" optional error={errors.tracking_url}>{(a) => <Input {...a} value={url} onValue={(v) => { setUrl(v); setErrors({}); }} inputMode="url" placeholder="https://" />}</Field></div> : null}
      <FormError errors={errors._form ? { _form: errors._form } : {}} />
      <div class="btns"><Button kind="main" type="submit" busy={busy} disabled={!total}>{total < all ? `Mark ${plural(total, 'item')} as shipped` : 'Mark as shipped'}</Button><Button kind="plain" onClick={onCancel}>Can’t send something?</Button></div>
      <p class="hint">The shopper gets an email{code.trim() ? ' with the tracking number' : ''}.</p>
    </form>
  );
}

function Cancel({ order, onClose, onDone }: { order: OrderDetail; onClose: () => void; onDone: (o: OrderDetail, n: number) => void }) {
  const lines = order.lines.filter((l) => cancelable(l) > 0);
  const [n, setN] = useState<Record<string, number>>(() => (lines.length === 1 ? { [lines[0]!.item_id]: cancelable(lines[0]!) } : {}));
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const total = Object.values(n).reduce((a, b) => a + b, 0);
  const submit = async () => {
    if (!total) return setErrors({ items: 'Choose what you can’t send.' });
    setBusy(true);
    const r = await send<{ ok: true }>(`orders/${order.id}/cancel`, { reason, items: lines.filter((l) => n[l.item_id]).map((l) => ({ item_id: l.item_id, quantity: n[l.item_id], was: l.canceled })) });
    setBusy(false);
    if (r.errors) { setErrors(r.errors); showFirstError(box.current); return; }
    const after = order.lines.map((l) => { const q = n[l.item_id] ?? 0; return { ...l, canceled: l.canceled + q, left: Math.max(0, l.left - q) }; });
    const kept = after.filter((l) => l.quantity > l.canceled);
    onDone({ ...order, lines: after, status: !kept.length ? 'canceled' : kept.every((l) => left(l) <= 0) ? 'shipped' : order.status, late: kept.some((l) => left(l) > 0) && order.late }, total);
  };
  return (
    <Dialog title="What can’t you send?" onClose={onClose} busy={busy} foot={<><Button onClick={onClose} disabled={busy}>Keep the order</Button><Button kind="danger" busy={busy} onClick={submit}>{total ? `Cancel ${plural(total, 'item')}` : 'Cancel items'}</Button></>}>
      <div ref={box} class="stack">
        <p class="prose">You aren’t paid for canceled items, and the store refunds the shopper. They don’t go back into your stock. This can’t be undone.</p>
        <ul class="lineitems">{lines.map((l) => <li key={l.item_id}><Thumb src={l.image} size={44} /><div><strong>{l.name}</strong><p>{l.options ?? l.variant}</p></div><Stepper label={`How many of ${l.name}`} value={n[l.item_id] ?? 0} max={cancelable(l)} onValue={(v) => { setN((s) => ({ ...s, [l.item_id]: v })); setErrors({}); }} /></li>)}</ul>
        {errors.items ? <p class="err" role="alert">{errors.items}</p> : null}
        <Field label="Why?" error={errors.reason} hint="The store sees this.">{(a) => <Textarea {...a} rows={2} value={reason} onValue={(v) => { setReason(v); setErrors({}); }} maxLength={300} placeholder="Sold the last one at a fair" />}</Field>
        <FormError errors={errors._form ? { _form: errors._form } : {}} />
      </div>
    </Dialog>
  );
}
