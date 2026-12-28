import { useRef, useState } from 'preact/hooks';
import { useRead } from '../lib/api';
import { count, day, money, plural, shortMoney, soon, TheStore } from '../lib/format';
import { to } from '../lib/router';
import type { Home as Data } from '../types';
import { Icon, type IconName } from '../ui/icons';
import { Bones, Button, cx, Thumb, Trouble } from '../ui/kit';
import { Title, useArea } from '../app';
import { OrderRows } from './orders';

export function Home() {
  const { me, seller } = useArea();
  const { data, error, again } = useRead<Data>('home');
  if (error) return <Trouble error={error} again={again} />;
  if (!data) return <><Title>Home</Title><Bones rows={7} /></>;
  const { setup } = data;
  const steps = [
    { done: setup.payments, title: 'Set up payments', text: setup.payments_started ? 'Stripe still needs a few details.' : 'Tell Stripe where to send your money. It takes about five minutes.', go: setup.payments_started ? 'Continue' : 'Set up', href: to('payments') },
    { done: setup.profile, title: 'Tell shoppers who you are', text: 'Your story, where you ship from, and how returns work.', go: 'Write it', href: to('shop') },
    { done: setup.listing, title: 'Add your first listing', text: me.review ? `${TheStore(me)} looks at it before it goes on sale.` : 'It goes on sale as soon as you publish it.', go: 'Add a listing', href: to('listings/new') },
  ];
  const left = steps.filter((s) => !s.done).length;
  const closed = seller.status === 'suspended' || seller.status === 'closed';
  const l = data.listings;
  const tasks: { icon: IconName; text: string; note?: string; href: string; bad?: boolean }[] = [
    ...(data.late ? [{ icon: 'alert' as const, text: `${plural(data.late, 'order is', 'orders are')} late`, note: 'Ship today, or cancel what you can’t send.', href: to('orders'), bad: true }] : []),
    ...(!closed && l.changes ? [{ icon: 'listings' as const, text: `${plural(l.changes, 'listing needs', 'listings need')} changes`, note: 'The store said what to change.', href: to('listings', { tab: 'attention' }) }] : []),
    ...(!closed && l.sold_out ? [{ icon: 'orders' as const, text: `${plural(l.sold_out, 'listing is', 'listings are')} sold out`, note: 'Add stock to sell again.', href: to('listings', { tab: 'sold_out' }) }] : []),
  ];
  const next = data.totals.filter((t) => t.next);
  const quiet = !data.sales.orders && !data.sales.before && !data.orders.length;
  return (
    <>
      <Title side={closed ? null : <Button icon="plus" href={to('listings/new')}>New listing</Button>}>Home</Title>
      {left && !closed ? (
        <section class="panel setup" aria-labelledby="setup">
          <h2 id="setup">{seller.status === 'setup' ? 'Get your shop ready to open' : 'Finish setting up'}</h2>
          <ol>{steps.map((s, i) => (
            <li key={s.title} class={cx(s.done && 'done')}><span class="num" aria-hidden="true">{s.done ? <Icon name="check" size={16} /> : i + 1}</span><div><strong>{s.title}{s.done ? <span class="sr"> (done)</span> : null}</strong>{s.done ? null : <p>{s.text}</p>}</div>{s.done ? null : <Button small kind={steps.findIndex((x) => !x.done) === i ? 'main' : 'line'} href={s.href}>{s.go}</Button>}</li>
          ))}</ol>
        </section>
      ) : null}
      {tasks.length ? <ul class="tasks">{tasks.map((t) => <li key={t.text}><a href={t.href} class={t.bad ? 'red' : undefined}><Icon name={t.icon} /><strong>{t.text}</strong><span>{t.note}</span><Icon name="right" size={18} /></a></li>)}</ul> : null}
      <section class="block" aria-labelledby="toship">
        <header><h2 id="toship">To ship</h2>{data.to_ship > data.orders.length ? <a href={to('orders')}>All {count(data.to_ship)}</a> : null}</header>
        {data.orders.length ? <OrderRows rows={data.orders} tab="to_ship" /> : <p class="calm">{seller.status === 'setup' ? 'Your orders will show up here once your shop is open.' : 'Nothing waiting to ship. New orders show up here as soon as they’re paid.'}</p>}
      </section>
      {quiet ? null : (
        <div class="pair">
          <Sales sales={data.sales} />
          <div class="stack">
            <section class="block" aria-labelledby="nextpay">
              <header><h2 id="nextpay">Next payment</h2><a href={to('payments')}>All payments</a></header>
              {next.length ? next.map((t) => <p class="figure" key={t.currency}><strong>{money(t.next!.amount, t.currency)}</strong><span>{/^to/.test(soon(t.next!.date)) ? `Goes out ${soon(t.next!.date)}` : `Goes out on ${soon(t.next!.date)}`}</span></p>)
                : <p class="calm">{data.totals.some((t) => t.upcoming || t.held) ? 'Nothing has a date yet. Orders are paid after they ship.' : 'No payments waiting.'}</p>}
              {data.totals.map((t) => <dl class="lines" key={t.currency}><div><dt>On the way in all</dt><dd>{money(t.upcoming, t.currency)}</dd></div>{t.held ? <div><dt>On hold</dt><dd>{money(t.held, t.currency)}</dd></div> : null}{t.owed ? <div><dt>You owe</dt><dd>{money(t.owed, t.currency)}</dd></div> : null}</dl>)}
            </section>
            {data.top.length ? <section class="block" aria-labelledby="top"><header><h2 id="top">Best sellers</h2><span class="muted">30 days</span></header><ol class="top">{data.top.map((t) => <li key={t.name}><Thumb src={t.image} size={36} /><span>{t.name}</span><b>{count(t.quantity)}</b></li>)}</ol></section> : null}
          </div>
        </div>
      )}
    </>
  );
}

// Clean numbers for the axis: 0, half, top
function topOf(max: number): number {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  return [1, 2, 4, 5, 10].map((n) => n * p).find((n) => n >= max)!;
}

function Sales({ sales }: { sales: Data['sales'] }) {
  const [at, setAt] = useState<number | null>(null);
  const plot = useRef<HTMLDivElement>(null);
  const c = sales.currency;
  const days = sales.days;
  const top = topOf(Math.max(...days.map((d) => d.amount)));
  const change = sales.before > 0 ? Math.round(((sales.total - sales.before) / sales.before) * 100) : null;
  const on = at === null ? null : days[at];
  const find = (x: number) => {
    const b = plot.current!.getBoundingClientRect();
    setAt(Math.max(0, Math.min(days.length - 1, Math.floor(((x - b.left) / b.width) * days.length))));
  };
  return (
    <section class="block sales" aria-labelledby="sales">
      <header><h2 id="sales">Sales</h2><span class="muted">30 days</span></header>
      <p class="figure"><strong>{money(sales.total, c)}</strong><span>{plural(sales.orders, 'order')}{change === null || !change ? '' : `, ${change > 0 ? 'up' : 'down'} ${count(Math.abs(change))}% on the 30 days before`}</span></p>
      <div class="chart">
        <div class="axis" aria-hidden="true"><span>{shortMoney(top, c)}</span><span>{shortMoney(top / 2, c)}</span><span>0</span></div>
        <div class="plot" ref={plot} tabIndex={0} role="img" aria-label={`Sales by day. ${on ? `${day(on.date, { utc: true })}: ${money(on.amount, c)}` : `Total ${money(sales.total, c)}. Use the arrow keys to read each day.`}`}
          onPointerMove={(e) => find(e.clientX)} onPointerDown={(e) => find(e.clientX)} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}
          onKeyDown={(e) => { const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (step) { e.preventDefault(); setAt((n) => Math.max(0, Math.min(days.length - 1, n === null ? days.length - 1 : n + step))); } }}>
          {days.map((d, i) => <i key={d.date} class={cx(i === at && 'on')}><b style={{ height: `${Math.max(d.amount > 0 ? 1.5 : 0, (d.amount / top) * 100)}%` }} /></i>)}
          {on ? <span class="tip" style={{ left: `${((at! + 0.5) / days.length) * 100}%`, '--shift': `${(at! + 0.5) / days.length}` }}><strong>{money(on.amount, c)}</strong>{day(on.date, { utc: true })}</span> : null}
        </div>
        <div class="dates" aria-hidden="true"><span>{day(days[0]?.date, { utc: true })}</span><span>{day(days[days.length - 1]?.date, { utc: true })}</span></div>
      </div>
      <table class="sr"><caption>Sales by day</caption><thead><tr><th>Day</th><th>Sales</th></tr></thead><tbody>{days.filter((d) => d.amount).map((d) => <tr key={d.date}><td>{day(d.date, { utc: true })}</td><td>{money(d.amount, c)}</td></tr>)}</tbody></table>
      {sales.other_currencies ? <p class="muted small">{plural(sales.other_currencies, 'order')} in other currencies {sales.other_currencies === 1 ? 'isn’t' : 'aren’t'} counted here.</p> : null}
    </section>
  );
}
