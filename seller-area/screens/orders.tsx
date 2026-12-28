import { useRef, useState } from 'preact/hooks';
import { peek, readAhead, readSoon, useRead } from '../lib/api';
import { count, day, money, plural, shipBy } from '../lib/format';
import { moneyChip } from '../lib/money-words';
import { printSlips } from '../lib/print';
import { go, to } from '../lib/router';
import type { OrderRow, OrderStatus, Page } from '../types';
import { Bones, Button, Check, Chip, cx, Empty, Pager, Search, Tabs, Thumb, Trouble, useLastPage, useSay, useTold, type Tone } from '../ui/kit';
import { Title, useArea } from '../app';

export const ORDER_STATUS: Record<OrderStatus, { tone: Tone; text: string }> = { to_ship: { tone: 'info', text: 'To ship' }, part_shipped: { tone: 'info', text: 'Part shipped' }, shipped: { tone: 'good', text: 'Shipped' }, canceled: { tone: 'plain', text: 'Canceled' } };
const TABS = [{ id: 'to_ship', label: 'To ship' }, { id: 'shipped', label: 'Shipped' }, { id: 'canceled', label: 'Canceled' }, { id: 'all', label: 'All' }];

export function Orders({ query }: { query: URLSearchParams }) {
  const { me } = useArea();
  const say = useSay();
  const tab = TABS.some((t) => t.id === query.get('tab')) ? query.get('tab')! : 'to_ship';
  const search = query.get('q') ?? '';
  const page = Number(query.get('page')) || 1;
  const key = `orders?${new URLSearchParams({ tab, ...(search ? { search } : {}), ...(page > 1 ? { page: String(page) } : {}) })}`;
  const { data, error, again, busy } = useRead<Page<OrderRow> & { to_ship: number }>(key);
  const [picked, setPicked] = useState<string[]>([]);
  const [printing, setPrinting] = useState(false);
  const here = (over: Record<string, string | number>) => to('orders', { tab: tab === 'to_ship' ? '' : tab, q: search, ...over });
  const rows = data?.results ?? [];
  const chosen = picked.filter((id) => rows.some((r) => r.id === id));
  // while another tab loads, the count stays
  const toShip = useRef(peek<{ to_ship: number }>('home')?.to_ship);
  if (data) toShip.current = data.to_ship;
  const past = useLastPage(data, page, (n) => here({ page: n }));
  const none = search ? `No orders match “${search}”` : tab === 'to_ship' ? 'Nothing to ship' : tab === 'shipped' ? 'Nothing shipped yet' : tab === 'canceled' ? 'No canceled orders' : 'No orders yet';
  useTold(!data || past ? null : data.count ? plural(data.count, 'order') : none);
  const print = async () => {
    setPrinting(true);
    try { await printSlips(chosen, me); } catch (err) { say({ text: (err as Error).message, tone: 'bad' }); }
    setPrinting(false);
  };
  return (
    <>
      <Title page={data?.page}>Orders</Title>
      <div class="bar">
        <Tabs tabs={TABS.map((t) => ({ ...t, count: t.id === 'to_ship' ? toShip.current : undefined }))} at={tab} href={(id) => to('orders', { tab: id === 'to_ship' ? '' : id, q: search })} />
        <Search value={search} onValue={(q) => go(here({ q }), true)} label="Search orders" />
      </div>
      {error ? <Trouble error={error} again={again} /> : !data || past ? <Bones rows={6} tall /> : !rows.length ? (
        search ? <Empty icon="search" title={none} action={<Button href={here({ q: '' })}>Clear search</Button>}>Try an order number, a shopper’s name or an item.</Empty>
          : <Empty icon="orders" title={none}>{tab === 'to_ship' || tab === 'all' ? 'New orders show up here as soon as they’re paid, and we email you.' : null}</Empty>
      ) : (
        <>
          <OrderRows rows={rows} tab={tab} dim={busy && data.page !== page} picked={chosen} onPick={(id, on) => setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)))} onAll={(on) => setPicked(on ? rows.map((r) => r.id) : [])} />
          <Pager page={data.page} pages={data.pages} href={(n) => here({ page: n })} />
        </>
      )}
      {chosen.length ? <div class="float" role="region" aria-label="Selected orders"><span>{count(chosen.length)} selected</span><Button kind="main" small icon="print" busy={printing} onClick={print}>Print packing slips</Button><Button kind="plain" small icon="x" label="Clear selection" onClick={() => setPicked([])} /></div> : null}
    </>
  );
}

export function OrderRows({ rows, tab, dim, picked, onPick, onAll }: { rows: OrderRow[]; tab: string; dim?: boolean; picked?: string[]; onPick?: (id: string, on: boolean) => void; onAll?: (on: boolean) => void }) {
  const get = (o: OrderRow) => money(o.money.state === 'owes' ? -o.money.owed : o.money.due, o.currency);
  return (
    <div class={cx('rows orders', onPick && 'pick', dim && 'dim')} style={{ '--n': Math.max(...rows.map((o) => get(o).length)) }}>
      {onPick ? <div class="head"><Check label="Select every order here" checked={picked!.length === rows.length} mixed={picked!.length > 0 && picked!.length < rows.length} onValue={onAll!} /><span class="h-item">Order</span><span class="h-when">{tab === 'to_ship' ? 'Ship by' : 'Status'}</span><span class="h-money">You get</span></div> : null}
      <ul>{rows.map((o) => {
        const items = o.items.filter((i) => i.quantity > 0);
        const first = items[0] ?? o.items[0];
        const more = items.length - 1;
        const open = o.status === 'to_ship' || o.status === 'part_shipped';
        const chip = moneyChip(o.money);
        return (
          <li key={o.id}>
            {onPick ? <Check label={`Select order ${o.number}`} checked={picked!.includes(o.id)} onValue={(on) => onPick(o.id, on)} /> : null}
            <Thumb src={(first ?? o.items[0])?.image ?? null} size={44} />
            <div class="what">
              <a class="cover" href={to(`orders/${o.id}`)} onPointerEnter={() => readSoon(`orders/${o.id}`)} onTouchStart={() => readAhead(`orders/${o.id}`)}>{o.number}</a><span class="name">{o.buyer}</span>
              <p>{first ? <>{first.quantity > 1 ? `${count(first.quantity)} × ` : ''}{first.name}{first.variant ? `, ${first.variant}` : ''}</> : null}{more > 0 ? <em> and {count(more)} more</em> : null}</p>
            </div>
            <div class="when">{open ? <><span class={cx(o.late && 'red')}>{shipBy(o.ship_by, o.late)}</span>{o.status === 'part_shipped' ? <small>Part shipped</small> : null}</> : <><Chip tone={ORDER_STATUS[o.status].tone}>{ORDER_STATUS[o.status].text}</Chip>{o.date_shipped ? <small>{day(o.date_shipped)}</small> : null}</>}</div>
            <div class="money"><span>{get(o)}</span>{chip ? <Chip tone={chip.tone}>{chip.text}</Chip> : null}</div>
          </li>
        );
      })}</ul>
    </div>
  );
}
