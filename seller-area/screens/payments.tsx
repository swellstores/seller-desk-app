import { useEffect, useRef, useState } from 'preact/hooks';
import { FORM, readFile, send, stale, useRead } from '../lib/api';
import { COUNTRIES } from '../lib/countries';
import { save } from '../lib/save';
import { countryName, day, money, plural, soon, TheStore } from '../lib/format';
import { moneyChip, moneyWhen } from '../lib/money-words';
import { to } from '../lib/router';
import type { PaidRow, Page, Seller, Totals, UpcomingRow } from '../types';
import { Icon } from '../ui/icons';
import { Bones, Button, Chip, Dialog, Empty, Field, Input, Notice, Pager, Select, Tabs, Trouble, useLastPage, useSay, useTold } from '../ui/kit';
import { Title, useArea } from '../app';
import { Breakdown } from './order';

export function Payments({ query }: { query: URLSearchParams }) {
  const { me, seller } = useArea();
  const tab = query.get('tab') === 'paid' ? 'paid' : 'upcoming';
  const page = Number(query.get('page')) || 1;
  const { data, error, again } = useRead<Page<UpcomingRow & PaidRow> & { totals: Totals[] }>(`payments?${new URLSearchParams({ tab, ...(page > 1 ? { page: String(page) } : {}) })}`);
  const [saving, setSaving] = useState(false);
  // while the other tab or page loads, the totals stay
  const kept = useRef<Totals[]>([]);
  if (data) kept.current = data.totals;
  const totals = kept.current;
  const here = (n: number) => to('payments', { tab: tab === 'paid' ? tab : '', page: n });
  const past = useLastPage(data, page, here);
  const none = tab === 'paid' ? 'Nothing sent yet' : 'Nothing on the way';
  useTold(!data || past ? null : data.count ? plural(data.count, 'payment') : none);
  return (
    <>
      <Title page={data?.page} side={<Button icon="save" onClick={() => setSaving(true)}>Download</Button>}>Payments</Title>
      {seller.status !== 'closed' || totals.some((t) => t.upcoming > 0 || t.held > 0) ? <Stripe /> : null}
      {totals.length ? <div class="totals">{totals.map((t) => (
        <dl key={t.currency}>
          <div><dt>On the way</dt><dd>{money(t.upcoming, t.currency)}</dd>{t.next ? <dd class="note">{money(t.next.amount, t.currency)} {soon(t.next.date).replace(/^(?!to)/, 'on ')}</dd> : null}</div>
          {t.held ? <div><dt>On hold</dt><dd>{money(t.held, t.currency)}</dd><dd class="note">Each one says why</dd></div> : null}
          {t.owed ? <div><dt>You owe</dt><dd class="red">{money(t.owed, t.currency)}</dd><dd class="note">Comes out of your next orders</dd></div> : null}
        </dl>
      ))}</div> : null}
      <Tabs tabs={[{ id: 'upcoming', label: 'On the way' }, { id: 'paid', label: 'Sent' }]} at={tab} href={(id) => to('payments', { tab: id === 'paid' ? id : '' })} />
      {error ? <Trouble error={error} again={again} /> : !data || past ? <Bones rows={5} /> : !data.results.length ? <Empty icon="payments" title={none}>{tab === 'paid' ? 'Payments show up here as they leave for your bank.' : me.sell.pay_when === 'paid' ? `Your share of an order is sent ${seller.hold_days ? `${plural(seller.hold_days, 'day')} after it’s paid` : 'once it’s paid'}.` : `Your share of an order is sent ${seller.hold_days ? `${plural(seller.hold_days, 'day')} after it ships` : 'when it ships'}.`}</Empty> : (
        <>
          {tab === 'paid' ? <div class="rows paid"><ul>{data.results.map((r) => (
            <li key={r.id}><span class="on">{day(r.date)}</span><div class="what"><a class="cover" href={to(`orders/${r.order_id}`)}>Order {r.number}</a><p>{r.kind === 'transfer' ? 'Sent to your Stripe account' : r.kind === 'reversal' ? 'Taken back for a refund' : 'Kept for what you owed'}</p></div><div class="money"><span>{money(r.kind === 'reversal' ? -r.amount : r.amount, r.currency)}</span></div></li>
          ))}</ul></div> : <div class="rows due"><ul>{data.results.map((r) => {
            const chip = moneyChip(r.money);
            return (
              <li key={r.id}><details><summary><div class="what"><strong>Order {r.number}</strong><p>{moneyWhen(r.money, me.sell, seller, r.currency)}</p></div><span class="mark-at">{chip ? <Chip tone={chip.tone}>{chip.text}</Chip> : null}</span><span class="amount">{money(r.money.state === 'owes' ? -r.money.owed : r.money.due - r.money.sent, r.currency)}</span><Icon name="down" size={18} /></summary>
                <div class="more"><Breakdown amounts={r.amounts} currency={r.currency} />{r.money.sent ? <p class="muted">{money(r.money.sent, r.currency)} was already sent.</p> : null}<a href={to(`orders/${r.id}`)}>Open the order</a></div></details></li>
            );
          })}</ul></div>}
          <Pager page={data.page} pages={data.pages} href={here} />
        </>
      )}
      {saving ? <Download onClose={() => setSaving(false)} /> : null}
    </>
  );
}

function Stripe() {
  const { seller, setSeller, me } = useArea();
  const say = useSay();
  const s = seller.stripe;
  const [busy, setBusy] = useState<'start' | 'open' | 'check' | null>(null);
  const [country, setCountry] = useState(seller.country);
  const [moving, setMoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    setBusy('start');
    setError(null);
    const r = await send<{ url: string }>('stripe', { return_to: location.origin + location.pathname, ...(country !== seller.country ? { country } : {}) });
    if (r.errors) { setBusy(null); if (r.errors.country) setMoving(true); return setError(r.errors.country ?? r.errors[FORM] ?? 'Something went wrong. Try again.'); }
    location.assign(r.url);
  };
  const check = async (quiet = false) => {
    setBusy('check');
    const r = await send<{ seller: Seller }>('stripe/refresh');
    setBusy(null);
    if (r.errors) return quiet ? undefined : say({ text: Object.values(r.errors)[0]!, tone: 'bad' });
    setSeller(r.seller);
    stale('home', 'payments');
    if (r.seller.stripe.ready) say(r.seller.status === 'setup' || seller.stripe.ready ? 'Stripe has everything it needs.' : 'You’re all set. Stripe can send you money.');
  };
  // back from Stripe: its own word that something changed can come later than the seller does
  useEffect(() => {
    const at = new URL(location.href);
    const why = at.searchParams.get('stripe');
    if (!why) return;
    at.searchParams.delete('stripe');
    history.replaceState(history.state, '', at.pathname + at.search + at.hash);
    if (why === 'again') void start(); else void check(true);
  }, []);
  // a page kept by the browser while the seller was at Stripe comes back as it was left
  useEffect(() => { const back = (e: PageTransitionEvent) => { if (e.persisted) { setBusy(null); void check(true); } }; window.addEventListener('pageshow', back); return () => window.removeEventListener('pageshow', back); }, []);
  const open = async () => {
    const tab = window.open('', '_blank');
    setBusy('open');
    const r = await send<{ url: string }>('stripe/dashboard');
    setBusy(null);
    if (r.errors) { tab?.close(); return say({ text: Object.values(r.errors)[0]!, tone: 'bad' }); }
    if (tab) { tab.opener = null; tab.location.href = r.url; } else location.assign(r.url);
  };
  // the store can send them money, but Stripe keeps it until it may pay their bank
  if (s.ready && !s.payouts) return <Notice tone={s.due ? 'warn' : 'info'} icon={s.due ? 'alert' : 'clock'} title={s.due ? 'Stripe needs something else before it pays your bank' : 'Stripe isn’t paying your bank yet'} action={s.due ? <Button kind="main" small busy={busy === 'start'} onClick={start}>Update details</Button> : <Button small busy={busy === 'check'} onClick={() => void check()}>Check again</Button>}>{s.due ? 'Your shop stays open, and Stripe keeps your money for you until it’s there.' : 'Stripe is still checking your details, and keeps your money for you until it’s done.'}{error ? <p class="err">{error}</p> : null}</Notice>;
  if (s.ready) return <div class="connected"><Icon name="check" /><p>Stripe sends your money to your bank.{s.due ? ' It will need another detail soon.' : ''}</p><div class="btns">{s.due ? <Button small busy={busy === 'start'} onClick={start}>Update details</Button> : null}<Button small icon="out" busy={busy === 'open'} onClick={open}>Open Stripe</Button></div></div>;
  if (s.started && s.submitted) return <Notice tone={s.due ? 'warn' : 'info'} icon={s.due ? 'alert' : 'clock'} title={s.due ? 'Stripe needs something else from you' : 'Stripe is checking your details'} action={s.due ? <Button kind="main" small busy={busy === 'start'} onClick={start}>Finish with Stripe</Button> : <Button small busy={busy === 'check'} onClick={() => void check()}>Check again</Button>}>{s.due ? 'You can’t be paid until it’s there.' : 'This usually takes a few minutes, and sometimes a day or two. We’ll email you if it needs anything.'}{error ? <p class="err">{error}</p> : null}</Notice>;
  const countries = COUNTRIES.map((id) => ({ id, name: countryName(id) })).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <section class="panel connect" aria-labelledby="connect">
      <h2 id="connect">{s.started ? 'Finish setting up payments' : 'Set up payments'}</h2>
      <p>{TheStore(me)} pays sellers through Stripe. You’ll need your bank details and something that shows who you are. It takes about five minutes.{s.required && seller.status === 'setup' ? ' Your shop opens as soon as this is done.' : ''}</p>
      {moving || !seller.country ? <Field label="Country you’re paid in" hint="Where your bank account is.">{(a) => <Select {...a} value={country} onValue={setCountry} options={country ? countries : [{ id: '', name: 'Choose a country' }, ...countries]} />}</Field>
        : <p class="muted">You’re paid in {countryName(seller.country)}. <button type="button" class="link" onClick={() => setMoving(true)}>Change</button></p>}
      {error ? <p class="err" role="alert">{error}</p> : null}
      <div class="btns"><Button kind="main" busy={busy === 'start'} disabled={!country} onClick={start}>{s.started && country === seller.country ? 'Continue with Stripe' : 'Set up with Stripe'}</Button>{s.started ? <Button busy={busy === 'check'} onClick={() => void check()}>I’ve finished</Button> : null}</div>
    </section>
  );
}

function Download({ onClose }: { onClose: () => void }) {
  const today = new Date();
  const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const y = today.getFullYear();
  const [from, setFrom] = useState(iso(new Date(y, 0, 1)));
  const [until, setUntil] = useState(iso(today));
  const spans: [string, string, string][] = [['This month', iso(new Date(y, today.getMonth(), 1)), iso(today)], ['Last month', iso(new Date(y, today.getMonth() - 1, 1)), iso(new Date(y, today.getMonth(), 0))], ['This year', iso(new Date(y, 0, 1)), iso(today)], ['Last year', iso(new Date(y - 1, 0, 1)), iso(new Date(y - 1, 11, 31))]];
  const bad = !from || !until || from > until;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const get = async () => {
    setBusy(true);
    try {
      save(`payments ${from} to ${until}.csv`, await readFile(`payments.csv?from=${from}&to=${until}`));
      onClose();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog title="Download your orders and payments" onClose={onClose} busy={busy} foot={<><Button onClick={onClose} disabled={busy}>Cancel</Button><Button kind="main" icon="save" busy={busy} disabled={bad} onClick={get}>Download CSV</Button></>}>
      <p class="prose">A line for each order, with commission, refunds and what you were paid. Opens in any spreadsheet.</p>
      <div class="spans">{spans.map(([name, a, b]) => <button type="button" key={name} aria-pressed={from === a && until === b} onClick={() => { setFrom(a); setUntil(b); setError(null); }}>{name}</button>)}</div>
      <div class="two"><Field label="From">{(a) => <Input {...a} type="date" value={from} onValue={setFrom} max={until} />}</Field><Field label="To" error={from > until ? 'Choose a day after the first one.' : undefined}>{(a) => <Input {...a} type="date" value={until} onValue={setUntil} min={from} />}</Field></div>
      {error ? <p class="err" role="alert">{error}</p> : null}
    </Dialog>
  );
}
