import { createContext, type ComponentChildren } from 'preact';
import { useContext, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { connect, forget, put, readAhead, readSoon, send, stale, useRead } from './lib/api';
import { ago, count, day, useLocale } from './lib/format';
import { go, ours, read, to, toStart, unsaved, useRoute } from './lib/router';
import type { Context, Home as HomeData, Me, Seller } from './types';
import { Icon, type IconName } from './ui/icons';
import { Bones, Button, cx, Dialog, Empty, Notice, small, Toasts, Trouble, useSay } from './ui/kit';
import { titleOf } from './ui/place';
import { Apply, Declined, Guest, Review } from './screens/apply';
import { Home } from './screens/home';
import { Orders } from './screens/orders';
import { OrderScreen } from './screens/order';
import { Listings } from './screens/listings';
import { Editor } from './screens/editor';
import { Import } from './screens/import';
import { Payments } from './screens/payments';
import { Shop } from './screens/shop';

interface Area { me: Me; seller: Seller; context: Context; href: (path: string) => string; setSeller: (s: Seller) => void }
const AreaContext = createContext<Area | null>(null);
export const useArea = () => useContext(AreaContext)!;

const TopContext = createContext<'h1' | 'h2'>('h2');
// A screen's name. The page's h1 when the storefront says this is the whole page. `page`: which page of a list is shown;
// turning it starts again from the top.
export function Title({ children, back, side, page }: { children: ComponentChildren; back?: { href: string; label: string }; side?: ComponentChildren; page?: number }) {
  const Tag = useContext(TopContext);
  const box = useRef<HTMLElement>(null);
  const shown = useRef(page);
  useEffect(() => {
    if (page === undefined || page === shown.current) return;
    const turned = shown.current !== undefined;
    shown.current = page;
    const at = (box.current!.getRootNode() as ShadowRoot).activeElement;
    if (!turned || (at && !at.closest('.pager') && at !== titleOf(box.current!))) return; // searching, or choosing a tab
    titleOf(box.current!)?.focus({ preventScroll: true });
    toStart(box.current);
  }, [page]);
  return (
    <header class="title" ref={box}>
      {back ? <a class="backlink" href={back.href}><Icon name="left" size={18} />{back.label}</a> : null}
      <div><Tag tabIndex={-1} data-title>{children}</Tag>{side ? <div class="btns">{side}</div> : null}</div>
    </header>
  );
}

// What was known when this tab last showed the area, to draw it at once on a reload. It never outlives the tab. Someone
// else may have signed in since, so what only the seller should see isn't kept.
const KEPT = 'seller-desk:me';
const WANTED = 'seller-desk:wanted';
const kept = (): Me | undefined => { try { return JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') ?? undefined; } catch { return undefined; } };
const toKeep = (me: Me): Me => ({ ...me, kept: true, account: null, seller: { ...me.seller!, email: '', phone: '', contact_name: '' } });
const keep = (key: string, v: unknown) => { try { if (v === null) sessionStorage.removeItem(key); else sessionStorage.setItem(key, typeof v === 'string' ? v : JSON.stringify(v)); } catch { /* storage is off */ } };

export function Root({ context }: { context: Context }) {
  const sample = context.sample as Partial<Me> | undefined;
  const [out, setOut] = useState(false);
  const started = useRef(false);
  if (!started.current) {
    started.current = true;
    connect(context.proxy, () => setOut(true));
    const was = sample ? undefined : kept();
    if (was?.state === 'seller') {
      put('me', was);
      // the screen's own data is asked for together with who's asking, not after
      const r = read();
      if (!r.path) readAhead('home');
      stale('me');
    }
  }
  const me = useRead<Me>(sample ? null : 'me');
  const href = (path: string) => (context.href ? context.href(path) : path);
  const signIn = (path: string) => {
    if (ours() && location.hash.length > 2) keep(WANTED, location.hash);
    location.assign(`${href(path)}?return=${encodeURIComponent(location.pathname)}`);
  };
  // Signed out with something unsaved on the screen: it stays there until they're back
  const last = useRef<Me>();
  const owner = useRef<string>();
  const gone = me.data?.state === 'guest' && Boolean(last.current) && unsaved();
  const data = sample ? undefined : gone ? last.current : me.data;
  if (data?.state === 'seller') {
    if (owner.current && owner.current !== data.seller!.id) forget();
    owner.current = data.seller!.id;
    last.current = data;
  } else if (data) last.current = undefined;
  useEffect(() => { if (gone) setOut(true); }, [me.data]);
  useEffect(() => {
    if (!data) return;
    if (!data.kept) keep(KEPT, data.state === 'seller' ? toKeep(data) : null);
    // back from signing in: on to the page the link was for
    const wanted = (() => { try { return sessionStorage.getItem(WANTED); } catch { return null; } })();
    if (data.state === 'seller' && wanted) {
      keep(WANTED, null);
      if (location.hash.length < 3 && ours(wanted)) go(wanted, true);
    }
  }, [data]);
  if (data) useLocale(data.store.locale, data.store.currency);
  return (
    <TopContext.Provider value={context.page?.body ? 'h1' : 'h2'}>
      <Toasts>
        {sample ? <Guest me={undefined} signIn={() => {}} />
          : !data ? (me.error ? <Trouble error={me.error} again={me.again} /> : <Loading />)
            : data.state === 'guest' ? <Guest me={data} signIn={signIn} />
              : data.state === 'apply' ? <Apply me={data} done={() => stale('me')} />
                : data.state === 'review' ? <Review me={data} />
                  : data.state === 'declined' ? <Declined me={data} done={() => stale('me')} />
                    : <Workspace key={data.seller!.id} me={data} context={context} href={href} />}
        {out && data?.state === 'seller' ? (
          <Dialog title="You’ve been signed out" onClose={() => setOut(false)} foot={<><Button onClick={() => { setOut(false); stale('me'); }}>I’ve signed in</Button><Button kind="main" href={href('/account/login')} target="_blank">Sign in</Button></>}>
            <p class="prose">Sign in again in a new tab, then come back here. {unsaved() ? 'What you’ve typed is still on this page.' : ''}</p>
          </Dialog>
        ) : null}
      </Toasts>
    </TopContext.Provider>
  );
}

const Loading = () => <div class="shell loading"><div class="side" /><div class="screen"><Bones rows={7} /></div></div>;

export const Mark = ({ seller, size = 40 }: { seller: Pick<Seller, 'name' | 'logo'>; size?: number }) => (seller.logo
  ? <img class="mark" src={small(seller.logo.url, size * 2)} alt="" width={size} height={size} />
  : <span class="mark" style={{ width: size, height: size, fontSize: size * 0.42 }} aria-hidden="true">{seller.name.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).slice(0, 2).map((w) => [...w.replace(/[^\p{L}\p{N}]/gu, '')][0]).join('').toUpperCase()}</span>);

const STATUS: Record<Seller['status'], string> = { setup: 'Setting up', active: 'Open', away: 'Away', suspended: 'Closed by the store', closed: 'Closed' };

function Workspace({ me, context, href }: { me: Me; context: Context; href: (p: string) => string }) {
  const seller = me.seller!;
  const top = useRef<HTMLDivElement>(null);
  const route = useRoute(() => top.current);
  const home = useRead<HomeData>('home');
  const area = useMemo<Area>(() => ({ me, seller, context, href, setSeller: (s) => put<Me>('me', (was) => ({ ...was, seller: s })) }), [me, seller]);
  const [first = '', second] = route.parts;

  // counts in the menu keep up while the page stays open
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') stale('home'); }, 180_000);
    return () => clearInterval(t);
  }, []);
  // a new screen is announced, and the keyboard starts from its top
  const shown = useRef(route.path);
  useEffect(() => {
    if (shown.current === route.path) return;
    shown.current = route.path;
    titleOf(top.current!)?.focus({ preventScroll: true });
  }, [route.path]);

  const nav: { id: string; label: string; icon: IconName; count?: number; ahead: string }[] = [
    { id: '', label: 'Home', icon: 'home', ahead: 'home' },
    { id: 'orders', label: 'Orders', icon: 'orders', count: home.data?.to_ship, ahead: 'orders?tab=to_ship' },
    { id: 'listings', label: 'Listings', icon: 'listings', count: home.data?.listings.changes, ahead: 'listings?tab=all' },
    { id: 'payments', label: 'Payments', icon: 'payments', ahead: 'payments?tab=upcoming' },
    { id: 'shop', label: 'Shop page', icon: 'shop', ahead: 'me' },
  ];
  const shopUrl = seller.slug && seller.status !== 'setup' && seller.status !== 'closed' && seller.status !== 'suspended' ? href(`/categories/${seller.slug}`) : null;
  const closed = seller.status === 'suspended' || seller.status === 'closed';
  return (
    <AreaContext.Provider value={area}>
      <div class="shell" ref={top}>
        <div class="side">
          <div class="who"><Mark seller={seller} /><div><strong>{seller.name}</strong><span class={cx('state', seller.status)}>{STATUS[seller.status]}{seller.status === 'away' && seller.away_until ? ` until ${day(seller.away_until)}` : ''}</span></div></div>
          <nav class="nav" aria-label="Your shop">
            {nav.map((n) => (
              <a key={n.id} href={to(n.id)} aria-current={first === n.id ? 'page' : undefined} onPointerEnter={() => readSoon(n.ahead)} onFocus={() => readAhead(n.ahead)}>
                <Icon name={n.icon} /><span>{n.id === 'shop' ? <>Shop<span class="more"> page</span></> : n.label}</span>{n.count ? <b aria-label={`${count(n.count)} ${n.id === 'orders' ? 'to ship' : 'need changes'}`}>{n.count > 99 ? '99+' : n.count}</b> : null}
              </a>
            ))}
          </nav>
          {shopUrl || me.sell.support_email ? <div class="outs">{shopUrl ? <a href={shopUrl} target="_blank" rel="noopener">See your shop<Icon name="out" size={16} /></a> : null}{me.sell.support_email ? <a href={`mailto:${me.sell.support_email}`}>Contact the store</a> : null}</div> : null}
        </div>
        <div class="screen">
          {closed ? <Notice tone="bad" title={seller.status === 'closed' ? 'Your shop is closed' : 'The store has closed your shop for now'}>{seller.suspend_reason ? <p>“{seller.suspend_reason}”</p> : null}<p>Your listings are off sale and can’t be changed. Please still send the orders you have.{me.sell.support_email ? ' Contact the store if you have questions.' : ''}</p></Notice> : null}
          {seller.status === 'away' ? <Away /> : null}
          <Screen key={first === 'orders' || first === 'listings' ? `${first}/${second ?? ''}` : first} first={first} second={second} query={route.query} />
        </div>
      </div>
    </AreaContext.Provider>
  );
}

function Screen({ first, second, query }: { first: string; second: string | undefined; query: URLSearchParams }) {
  if (first === '') return <Home />;
  if (first === 'orders') return second ? <OrderScreen id={second} /> : <Orders query={query} />;
  if (first === 'listings') return second === 'import' ? <Import /> : second ? <Editor id={second === 'new' ? null : second} /> : <Listings query={query} />;
  if (first === 'payments') return <Payments query={query} />;
  if (first === 'shop') return <Shop />;
  return <Empty icon="search" title="This page isn’t here" action={<Button href={to('')}>Go to Home</Button>} />;
}

function Away() {
  const { seller, setSeller } = useArea();
  const say = useSay();
  const [busy, setBusy] = useState(false);
  const back = async () => {
    setBusy(true);
    const r = await send<{ seller: Seller }>('away', { away: false });
    setBusy(false);
    if (r.errors) return say({ text: Object.values(r.errors)[0]!, tone: 'bad' });
    setSeller(r.seller);
    say('Welcome back. Your listings are on sale again.');
  };
  return <Notice icon="away" title={`You’re away until ${day(seller.away_until, { long: true })}`} action={<Button small busy={busy} onClick={back}>I’m back</Button>}>Your listings are off sale until then.</Notice>;
}
export { ago };
