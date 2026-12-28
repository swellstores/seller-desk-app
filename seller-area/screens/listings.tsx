import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { keysOf, put, readAhead, readSoon, send, stale, useRead, type Sent } from '../lib/api';
import { count, decimals, money, num, plain, plural, symbol } from '../lib/format';
import { go, to } from '../lib/router';
import type { ListingRow, Page } from '../types';
import { Icon } from '../ui/icons';
import { Bones, Button, Chip, Confirm, cx, Empty, Menu, Pager, Search, Tabs, Thumb, Trouble, useLastPage, useSay, useTold, type Ask, type Tone } from '../ui/kit';
import { Title, useArea } from '../app';

const TABS = [{ id: 'all', label: 'All' }, { id: 'live', label: 'On sale' }, { id: 'attention', label: 'Needs changes' }, { id: 'review', label: 'In review' }, { id: 'draft', label: 'Drafts' }, { id: 'sold_out', label: 'Sold out' }, { id: 'hidden', label: 'Hidden' }];

export function listingChip(l: Pick<ListingRow, 'status' | 'sent_back' | 'pending' | 'on_sale' | 'stock' | 'hidden_by'>): { tone: Tone; text: string } {
  if (l.status === 'changes_requested' || l.sent_back) return { tone: 'warn', text: 'Needs changes' };
  if (l.status === 'in_review') return { tone: 'info', text: 'In review' };
  if (l.status === 'draft') return { tone: 'plain', text: 'Draft' };
  if (l.status === 'hidden') return { tone: l.hidden_by ? 'bad' : 'plain', text: l.hidden_by ? 'Taken down' : 'Hidden' };
  if (!l.on_sale) return { tone: 'plain', text: 'Ready' };
  if (l.stock !== null && l.stock <= 0) return { tone: 'bad', text: 'Sold out' };
  return { tone: 'good', text: 'On sale' };
}
export const changeRow = (row: Partial<ListingRow> & { id: string }) => keysOf('listings').filter((k) => k.startsWith('listings?')).forEach((k) => put<Page<ListingRow>>(k, (p) => ({ ...p, results: p.results.map((r) => (r.id === row.id ? { ...r, ...row } : r)) })));

export function Listings({ query }: { query: URLSearchParams }) {
  const { seller, href } = useArea();
  const say = useSay();
  const tab = TABS.some((t) => t.id === query.get('tab')) ? query.get('tab')! : 'all';
  const search = query.get('q') ?? '';
  const page = Number(query.get('page')) || 1;
  const { data, error, again } = useRead<Page<ListingRow>>(`listings?${new URLSearchParams({ tab, ...(search ? { search } : {}), ...(page > 1 ? { page: String(page) } : {}) })}`);
  const home = useRead<{ listings: { changes: number } }>('home');
  const [ask, setAsk] = useState<{ ask: Ask; run: () => void } | null>(null);
  const here = (over: Record<string, string | number>) => to('listings', { tab: tab === 'all' ? '' : tab, q: search, ...over });
  const closed = seller.status === 'suspended' || seller.status === 'closed';
  const past = useLastPage(data, page, (n) => here({ page: n }));
  const none = search ? `No listings match “${search}”` : { all: 'No listings yet', live: 'Nothing on sale', attention: 'Nothing to change', review: 'Nothing in review', draft: 'No drafts', sold_out: 'Nothing is sold out', hidden: 'Nothing hidden' }[tab] ?? 'Nothing here';
  useTold(!data || past ? null : data.count ? plural(data.count, 'listing') : none);
  const act = async (l: ListingRow, action: 'hide' | 'show' | 'delete' | 'withdraw', done: string) => {
    const before = { ...l };
    if (action === 'delete') keysOf('listings').filter((k) => k.startsWith('listings?')).forEach((k) => put<Page<ListingRow>>(k, (p) => ({ ...p, results: p.results.filter((r) => r.id !== l.id) })));
    else changeRow({ id: l.id, status: action === 'hide' ? 'hidden' : action === 'show' ? 'live' : 'draft', on_sale: action === 'show' && seller.status === 'active' });
    const r = await send<{ status: string }>(`listings/${l.id}/action`, { action });
    if (r.errors) { if (action !== 'delete') changeRow(before); stale('listings'); return say({ text: Object.values(r.errors)[0]!, tone: 'bad' }); }
    say({ text: done, ...(action === 'hide' ? { action: { label: 'Undo', run: () => void act({ ...l, status: 'hidden' }, 'show', `${l.name} is back on sale.`) } } : {}) });
    stale('listings', 'home');
  };
  return (
    <>
      <Title page={data?.page} side={closed ? null : <><Button icon="file" href={to('listings/import')}>Import</Button><Button kind="main" icon="plus" href={to('listings/new')}>New listing</Button></>}>Listings</Title>
      <div class="bar"><Tabs tabs={TABS.map((t) => ({ ...t, count: t.id === 'attention' ? home.data?.listings.changes : undefined }))} at={tab} href={(id) => to('listings', { tab: id === 'all' ? '' : id, q: search })} /><Search value={search} onValue={(q) => go(here({ q }), true)} label="Search listings" /></div>
      {error ? <Trouble error={error} again={again} /> : !data || past ? <Bones rows={7} tall /> : !data.results.length ? (
        search ? <Empty icon="search" title={none} action={<Button href={here({ q: '' })}>Clear search</Button>}>Try part of the name, or a SKU.</Empty>
          : tab === 'all' ? <Empty icon="listings" title={none} action={closed ? null : <><Button kind="main" icon="plus" href={to('listings/new')}>New listing</Button><Button href={to('listings/import')}>Import a spreadsheet</Button></>}>Add your first item: a photo, a few words and a price.</Empty>
            : <Empty icon="listings" title={none} />
      ) : (
        <>
          <div class="rows listings">
            <div class="head"><span class="h-item">Listing</span><span class="h-state">Status</span><span class="h-price">Price</span><span class="h-stock">Stock</span><span /></div>
            <ul>{data.results.map((l) => {
              const chip = listingChip(l);
              const can = !closed;
              return (
                <li key={l.id}>
                  <Thumb src={l.image} size={48} />
                  <div class="what"><a class="cover" href={to(`listings/${l.id}`)} onPointerEnter={() => readSoon(`listings/${l.id}`)} onTouchStart={() => readAhead(`listings/${l.id}`)}>{l.name || 'Untitled'}</a><p>{[l.sku && `SKU ${l.sku}`, l.variants && plural(l.variants, 'version')].filter(Boolean).join(' · ')}</p></div>
                  <div class="state"><Chip tone={chip.tone}>{chip.text}</Chip>{l.pending && !l.sent_back ? <small>Edits in review</small> : null}</div>
                  <Quick row={l} kind="price" fixed={!can || l.price_to !== null} />
                  <Quick row={l} kind="stock" fixed={!can || l.variants > 0} />
                  {can ? <Menu label={`More for ${l.name}`} items={[
                    { label: 'Edit', icon: 'file', href: to(`listings/${l.id}`) },
                    l.on_sale && { label: 'See it in the store', icon: 'out', href: href(`/products/${l.slug}`), out: true },
                    l.status === 'live' && { label: 'Take off sale', icon: 'hide', run: () => void act(l, 'hide', `${l.name} is off sale.`) },
                    l.status === 'hidden' && !l.hidden_by && { label: 'Put back on sale', icon: 'eye', run: () => void act(l, 'show', `${l.name} is back on sale.`) },
                    l.status === 'in_review' && { label: 'Take out of review', icon: 'back', run: () => void act(l, 'withdraw', `${l.name} is a draft again.`) },
                    { label: 'Delete', icon: 'trash', danger: true, run: () => setAsk({ ask: { title: `Delete ${l.name || 'this listing'}?`, text: 'Shoppers won’t see it any more. Past orders keep it. This can’t be undone.', yes: 'Delete listing', danger: true }, run: () => void act(l, 'delete', `${l.name || 'The listing'} is deleted.`) }) },
                  ]} /> : <span />}
                </li>
              );
            })}</ul>
          </div>
          <Pager page={data.page} pages={data.pages} href={(n) => here({ page: n })} />
        </>
      )}
      {ask ? <Confirm ask={ask.ask} onAnswer={(yes) => { setAsk(null); if (yes) ask.run(); }} /> : null}
    </>
  );
}

// Changes to one listing go out one after the other. The answer to an earlier one never covers a later one, and after one
// that failed the rest are dropped: they counted from a number that isn't there.
const lines = new Map<string, { last: Promise<unknown>; waiting: number; broken: boolean }>();
async function inLine(id: string, work: () => Promise<boolean>): Promise<{ sent: boolean; more: boolean }> {
  const line = lines.get(id) ?? { last: Promise.resolve(), waiting: 0, broken: false };
  lines.set(id, line);
  line.waiting++;
  const mine = line.last.then(async () => { const sent = !line.broken; if (sent && !(await work())) line.broken = true; return sent; });
  line.last = mine;
  const sent = await mine;
  if (!--line.waiting && lines.get(id) === line) lines.delete(id);
  return { sent, more: line.waiting > 0 };
}

// Price or stock, changed where it stands: Enter keeps it, Escape doesn't
function Quick({ row, kind, fixed }: { row: ListingRow; kind: 'price' | 'stock'; fixed: boolean }) {
  const say = useSay();
  const value = kind === 'price' ? row.price : row.stock;
  const [typed, setTyped] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement | null>(null);
  const leaving = useRef(false);
  const id = useId();
  const shown = kind === 'price' ? (value ? `${money(value, row.currency)}${row.price_to ? '+' : ''}` : 'Not set') : value === null ? 'Not counted' : count(value);
  const name = `${kind === 'price' ? 'Price' : 'Stock'} of ${row.name}`;
  // before the next key can arrive: selecting later would swallow the first digit typed
  useLayoutEffect(() => { if (typed !== null) { input.current?.focus(); input.current?.select(); } }, [typed !== null]);
  const close = (focus: boolean) => { leaving.current = true; setTyped(null); setError(null); if (focus) requestAnimationFrame(() => button.current?.focus()); };
  const keep = async (focus: boolean) => {
    if (typed!.trim() === plain(value, row.currency)) return close(focus);
    const read = num(typed!);
    // to the cent, or what the currency has instead
    const n = read !== null && kind === 'price' ? Number(read.toFixed(decimals(row.currency))) : read;
    if (n === null || (kind === 'price' ? !n : !Number.isInteger(n))) return setError(kind === 'price' ? 'Enter a price, like 25.' : 'Enter a whole number.');
    close(focus);
    changeRow(kind === 'price' ? { id: row.id, price: n } : { id: row.id, stock: n });
    let r: Sent<{ row: ListingRow }> | undefined;
    const { sent, more } = await inLine(row.id, async () => { r = await send(`listings/${row.id}/quick`, kind === 'price' ? { price: n } : { stock: n, was: row.stock }); return !r.errors; });
    if (!sent || !r) return;
    // it may have been saved all the same: read again, so the next change counts from the stock there is
    if (r.errors) { changeRow({ id: row.id, [kind]: value }); stale('listings'); return say({ text: `${row.name}: ${Object.values(r.errors)[0]}`, tone: 'bad' }); }
    if (!more) changeRow(r.row);
    if (kind === 'price' && row.sale_price !== null && r.row.sale_price === null) say(`${row.name} costs ${money(n, row.currency)}. Its sale has ended, as the sale price wasn’t lower.`);
    stale('home', `listings/${row.id}`);
  };
  if (fixed) return <div class={cx('quick', kind)}><span class="shown">{shown}{kind === 'price' && row.sale_price !== null ? <>{' '}<small>Sale {money(row.sale_price, row.currency)}</small></> : null}</span></div>;
  if (typed === null) return <div class={cx('quick', kind)}><button ref={button} type="button" aria-label={`${name}: ${shown}${kind === 'price' && row.sale_price !== null ? ` Sale ${money(row.sale_price, row.currency)}` : ''}. Change`} class={cx('shown', value === null || (kind === 'price' && !value) ? 'unset' : kind === 'stock' && value <= 0 && 'red')} onClick={() => { leaving.current = false; setTyped(plain(value, row.currency)); }}>{shown}{kind === 'price' && row.sale_price !== null ? <>{' '}<small>Sale {money(row.sale_price, row.currency)}</small></> : null}</button></div>;
  return (
    <div class={cx('quick', kind, 'editing')}>
      <span class={cx('input', error && 'bad')}>{kind === 'price' ? <span class="fix">{symbol(row.currency)}</span> : null}<input ref={input} value={typed} aria-label={name} aria-invalid={error ? true : undefined} aria-describedby={error ? id : undefined} inputMode={kind === 'price' ? 'decimal' : 'numeric'} autocomplete="off" onInput={(e) => { setTyped(e.currentTarget.value); setError(null); }}
        onBlur={() => { if (!leaving.current) void keep(false); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void keep(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); } }} /></span>
      {error ? <em role="alert" id={id}><Icon name="alert" size={14} />{error}</em> : null}
    </div>
  );
}
