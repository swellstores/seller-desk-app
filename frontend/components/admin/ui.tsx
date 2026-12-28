"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { SwellBadge, SwellButton, SwellInput, SwellStatus } from "@swell/swell-ui/react";
import { A, ApiError, day, go, money, useAddress, useApi, useDebounced, withQuery, type Obj } from "./lib";
import { Icon, type IconName } from "./icons";

// ---- the frame ----

export interface Counts { applications: number; listings: number; refunds: number; to_refund: number; payments: number; disputes: number; blocked: number; late: number }
export interface Session { counts: Counts; dashboard: string; settings: string; test: boolean; stripe_problem: string | null }

const NAV: { href: string; label: string; count?: (c: Counts) => number; what?: string }[] = [
  { href: "/", label: "Overview" },
  { href: "/applications", label: "Applications", count: (c) => c.applications, what: "waiting" },
  { href: "/listings", label: "Listings", count: (c) => c.listings, what: "to review" },
  { href: "/sellers", label: "Sellers", count: (c) => c.blocked, what: "Stripe can’t pay" },
  { href: "/orders", label: "Orders", count: (c) => c.late, what: "late" },
  { href: "/payments", label: "Payments", count: (c) => c.payments, what: "need attention" },
  { href: "/refunds", label: "Refunds", count: (c) => c.refunds + c.to_refund, what: "to settle" },
  { href: "/disputes", label: "Disputes", count: (c) => c.disputes, what: "open" },
];

const SessionContext = createContext<Session | null>(null);
export const useSession = () => useContext(SessionContext);
// A record's own page in the dashboard; it opens beside this one, so a queue isn't lost
export const useDashboard = () => {
  const s = useSession();
  return (path: string) => (s ? `${s.dashboard}${path}` : "#");
};

type Toast = { message: string; danger?: boolean; id: number };
const ToastContext = createContext<(message: string, danger?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function Frame({ children }: { children: ReactNode }) {
  const { path } = useAddress();
  const session = useApi<Session>("/session");
  const [toast, setToast] = useState<Toast | null>(null);
  const show = useCallback((message: string, danger?: boolean) => setToast({ message, danger, id: Date.now() }), []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.danger ? 8000 : 4500);
    return () => clearTimeout(t);
  }, [toast]);
  const current = NAV.findLast((n) => (n.href === "/" ? path === "/" : path === n.href || path.startsWith(`${n.href}/`)))?.href;
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    // on a phone the tabs scroll sideways: keep the current one in view
    const tab = bar.current?.querySelector<HTMLElement>('[aria-current="page"]');
    if (bar.current && tab) bar.current.scrollLeft = Math.max(0, tab.offsetLeft - bar.current.clientWidth / 2 + tab.offsetWidth / 2);
  }, [current, session.data]);

  if (session.error?.status === 401 || session.error?.status === 403) {
    return (
      <main className="page">
        <Empty icon="lock" title="Open Seller Desk from your Swell dashboard">These pages show your marketplace’s sellers and money, so they only open for someone signed in to the store. In the dashboard, choose Marketplace.</Empty>
      </main>
    );
  }
  return (
    <SessionContext.Provider value={session.data}>
      <ToastContext.Provider value={show}>
        <nav className="nav" aria-label="Marketplace" ref={bar}>
          {NAV.map((n) => {
            const waiting = session.data && n.count ? n.count(session.data.counts) : 0;
            return (
              <A key={n.href} href={n.href} aria-current={n.href === current ? "page" : undefined}>
                {n.label}
                {waiting > 0 && (
                  <span className="count" title={`${waiting} ${n.what}`}>
                    {waiting > 99 ? "99+" : waiting}
                    <span className="sr"> {n.what}</span>
                  </span>
                )}
              </A>
            );
          })}
        </nav>
        <main className="page">{children}</main>
        <div className="toasts" role="status" aria-live="polite">
          {toast && (
            <div key={toast.id} className={toast.danger ? "toast danger" : "toast"}>
              <Icon name={toast.danger ? "x" : "check"} />
              {toast.message}
            </div>
          )}
        </div>
      </ToastContext.Provider>
    </SessionContext.Provider>
  );
}

export function PageHead({ title, note, back, children }: { title: ReactNode; note?: ReactNode; back?: { href: string; label: string }; children?: ReactNode }) {
  return (
    <header className="page-head">
      <div>
        {back && (
          <A className="crumb" href={back.href}>
            <Icon name="left" size={16} />
            {back.label}
          </A>
        )}
        <h1>{title}</h1>
        {note && <p className="muted">{note}</p>}
      </div>
      {children && <div className="row">{children}</div>}
    </header>
  );
}

// ---- pieces ----

export function Panel({ title, note, actions, flush, children, className }: { title?: ReactNode; note?: ReactNode; actions?: ReactNode; flush?: boolean; children: ReactNode; className?: string }) {
  return (
    <section className={`panel${className ? ` ${className}` : ""}`}>
      {title && (
        <div className="panel-head">
          <div>
            <h2>{title}</h2>
            {note && <p className="muted small">{note}</p>}
          </div>
          {actions && <div className="row">{actions}</div>}
        </div>
      )}
      <div className={flush ? "panel-body flush" : "panel-body"}>{children}</div>
    </section>
  );
}

export type Tone = "success" | "warning" | "danger" | undefined;
export const Badge = ({ tone, children }: { tone?: Tone; children: ReactNode }) => (
  <SwellBadge type={tone} size="small">
    {children}
  </SwellBadge>
);

export function Notice({ tone, icon, title, children, actions }: { tone?: Tone; icon?: IconName; title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className={`notice${tone ? ` ${tone}` : ""}`}>
      <span className="notice-icon">
        <Icon name={icon ?? "clock"} />
      </span>
      <div className="grow">
        <strong>{title}</strong>
        {children && <div>{children}</div>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}

export function Empty({ icon, title, children, action }: { icon?: IconName; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon && (
        <span className="empty-icon">
          <Icon name={icon} size={22} />
        </span>
      )}
      <h2>{title}</h2>
      {children && <p className="muted">{children}</p>}
      {action}
    </div>
  );
}

// A search that finds nothing: what it looks through, and the way out of a tab that leaves something out
export function NoMatch({ icon, search, all, children }: { icon: IconName; search: string; all?: string; children: ReactNode }) {
  const { query } = useAddress();
  const narrowed = all && query.has("tab") && query.get("tab") !== "all";
  return (
    <Empty icon={icon} title={`Nothing ${narrowed ? "here " : ""}matches “${search}”`} action={narrowed ? <Btn href={withQuery(query, { tab: "all" })}>{all}</Btn> : undefined}>
      {children}
    </Empty>
  );
}

export function Failure({ error, retry }: { error: ApiError; retry?: () => void }) {
  return (
    <Empty icon="x" title={error.status === 404 ? "This no longer exists" : "This didn’t load"} action={error.status !== 404 && retry ? <Btn onClick={retry}>Try again</Btn> : undefined}>
      {error.status === 404 ? "It may have been deleted since the list was loaded." : error.message}
    </Empty>
  );
}

export function Bones({ rows = 6, tall }: { rows?: number; tall?: boolean }) {
  return (
    <div className={tall ? "bones tall" : "bones"} role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i}>
          <span className="bone square" />
          <span className="bone" style={{ width: `${[46, 34, 52, 40][i % 4]}%` }} />
          <span className="bone end" style={{ width: `${[12, 9, 14][i % 3]}%` }} />
        </div>
      ))}
    </div>
  );
}

type BtnProps = { children: ReactNode; onClick?: () => void; kind?: "primary" | "plain" | "danger"; small?: boolean; loading?: boolean; disabled?: boolean; href?: string; blank?: boolean; keyHint?: string; title?: string; type?: "submit" };
export function Btn({ children, onClick, kind, small, loading, disabled, href, blank, keyHint, title, type }: BtnProps) {
  const inside = href && !blank;
  return (
    <SwellButton
      variant={kind === "primary" ? "primary" : kind === "danger" ? "destructive" : "secondary"}
      appearance={kind === "plain" ? "plain" : undefined}
      size={small ? "small" : "medium"}
      loading={loading}
      disabled={disabled}
      href={href}
      target={blank ? "_blank" : undefined}
      title={title}
      type={type}
      onClick={
        inside
          ? (e: any) => {
              if (e.metaKey || e.ctrlKey || e.shiftKey) return;
              e.preventDefault();
              go(href);
            }
          : onClick
      }
    >
      {children}
      {blank && <Icon name="out" size={14} />}
      {keyHint && (
        <kbd slot="end" aria-hidden="true">
          {keyHint}
        </kbd>
      )}
    </SwellButton>
  );
}

export function Avatar({ src, name, size = 32 }: { src?: string | null; name: string; size?: number }) {
  return src ? (
    <img className="avatar" src={sized(src, size * 2)} width={size} height={size} alt="" loading="lazy" />
  ) : (
    <span className="avatar" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden="true">
      {name.trim().charAt(0).toUpperCase() || "?"}
    </span>
  );
}
export function Thumb({ src, size = 44, alt = "" }: { src?: string | null; size?: number; alt?: string }) {
  return src ? (
    <img className="thumb" src={sized(src, size * 2)} width={size} height={size} alt={alt} loading="lazy" />
  ) : (
    <span className="thumb" style={{ width: size, height: size }} aria-hidden="true">
      <Icon name="photo" />
    </span>
  );
}
// Swell's image server cuts pictures to the size they're shown at
export const sized = (src: string, width: number) => (/^https:\/\/cdn\.(swell\.store|schema\.io)\//.test(src) ? `${src}${src.includes("?") ? "&" : "?"}width=${width}` : src);

export function Tabs({ value, tabs, label }: { value: string; tabs: { id: string; label: string; count?: number }[]; label: string }) {
  const { query } = useAddress();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const tab = box.current?.querySelector<HTMLElement>('[aria-current="true"]');
    if (box.current && tab) box.current.scrollLeft = Math.max(0, tab.offsetLeft - box.current.offsetLeft - box.current.clientWidth / 2 + tab.offsetWidth / 2);
  }, [value, tabs.map((t) => t.count).join()]);
  return (
    <div className="tabs" role="group" aria-label={label} ref={box}>
      {tabs.map((t) => (
        <A key={t.id} href={withQuery(query, { tab: t.id })} aria-current={t.id === value ? "true" : undefined}>
          {t.label}
          {t.count !== undefined && t.count > 0 && <span className="count quiet">{t.count}</span>}
        </A>
      ))}
    </div>
  );
}

// A list's search. It waits for a pause in typing, and puts the search in the address.
export function Search({ placeholder }: { placeholder: string }) {
  const { query } = useAddress();
  const inAddress = query.get("search") ?? "";
  const [text, setText] = useState(inAddress);
  const settled = useDebounced(text, 250);
  const sent = useRef(inAddress);
  useEffect(() => {
    if (settled.trim() === sent.current) return;
    sent.current = settled.trim();
    go(withQuery(new URLSearchParams(window.location.search), { search: sent.current }), { replace: true });
  }, [settled]);
  useEffect(() => {
    // the back button, or a link to another search
    if (inAddress !== sent.current) {
      sent.current = inAddress;
      setText(inAddress);
    }
  }, [inAddress]);
  return (
    <SwellInput className="search" type="search" size="small" placeholder={placeholder} aria-label={placeholder} value={text} onInput={(e) => setText(e.currentTarget.value)}>
      <span slot="start" className="search-icon">
        <Icon name="search" size={15} />
      </span>
    </SwellInput>
  );
}

export function Pager({ page, pages, count, size = 25 }: { page: number; pages: number; count: number; size?: number }) {
  const { query } = useAddress();
  if (pages <= 1) return null;
  const to = (p: number) => () => {
    go(withQuery(query, { page: p === 1 ? null : p }));
    window.scrollTo(0, 0);
  };
  return (
    <div className="pager" role="navigation" aria-label="Pages">
      <span className="muted small">
        {(page - 1) * size + 1}–{Math.min(count, page * size)} of {count.toLocaleString()}
      </span>
      <div className="row">
        <Btn small disabled={page <= 1} onClick={to(page - 1)}>
          Previous
        </Btn>
        <Btn small disabled={page >= pages} onClick={to(page + 1)}>
          Next
        </Btn>
      </div>
    </div>
  );
}

// The seller a list is narrowed to, with a way out
export function SellerFilter({ seller }: { seller: Obj | null | undefined }) {
  const { query } = useAddress();
  if (!seller) return null;
  return (
    <span className="filter">
      <Avatar src={seller.logo} name={seller.name} size={18} />
      {seller.name}
      <A href={withQuery(query, { seller: null })} aria-label={`Show every seller, not only ${seller.name}`}>
        <Icon name="x" size={14} />
      </A>
    </span>
  );
}

export function Dialog({ title, onClose, children, actions }: { title: string; onClose: () => void; children: ReactNode; actions: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      className="sheet"
      aria-labelledby={id}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) ref.current?.close();
      }}
    >
      <div className="sheet-body">
        <h2 id={id}>{title}</h2>
        {children}
        <div className="row end">{actions}</div>
      </div>
    </dialog>
  );
}

export const FormError = ({ children }: { children?: ReactNode }) => (children ? <SwellStatus type="danger">{children}</SwellStatus> : null);

export function Facts({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <dl className="facts">
      {rows.map(([k, v], i) => (
        <div key={i}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---- states, in words ----

export function SellerBadge({ status }: { status: string }) {
  const [tone, words] = ({ active: ["success", "Open"], away: [undefined, "Away"], setup: ["warning", "Setting up"], suspended: ["danger", "Suspended"], closed: [undefined, "Closed"] } as Record<string, [Tone, string]>)[status] ?? [undefined, status];
  return <Badge tone={tone}>{words}</Badge>;
}

const STRIPE: Record<string, [Tone, string]> = {
  none: [undefined, "Not started"], started: ["warning", "Not finished"], checking: ["warning", "Stripe is checking"], ready: ["success", "Ready"], needs: ["danger", "Stripe needs more"], stopped: ["danger", "Stopped by Stripe"], disconnected: ["danger", "Disconnected"],
};
export const StripeBadge = ({ stage }: { stage: string }) => <Badge tone={STRIPE[stage]?.[0]}>{STRIPE[stage]?.[1] ?? stage}</Badge>;

export function ShipBadge({ status, late }: { status: string; late?: boolean }) {
  if (late) return <Badge tone="danger">Late</Badge>;
  const [tone, words] = ({ to_ship: ["warning", "To ship"], part_shipped: ["warning", "Partly shipped"], shipped: ["success", "Shipped"], canceled: [undefined, "Canceled"] } as Record<string, [Tone, string]>)[status] ?? [undefined, status];
  return <Badge tone={tone}>{words}</Badge>;
}

export const HELD: Record<string, string> = {
  order_unpaid: "The shopper hasn’t paid in full", refund_to_place: "A refund has to be divided first", dispute: "The shopper disputed the payment", seller_not_ready: "The seller hasn’t finished with Stripe", seller_suspended: "The seller is suspended",
  balance_low: "Your Stripe balance is too low", stripe_error: "Stripe refused the payment",
};
export interface Money { state: string; reason: string | null; due: number; sent: number; owed: number; date: string | null }
export function MoneyBadge({ money: m, currency }: { money: Money; currency: string }) {
  if (m.state === "paid") return <Badge tone="success">Paid{m.date ? ` ${day(m.date)}` : ""}</Badge>;
  if (m.state === "owes") return <Badge tone="danger">Owes you {money(m.owed, currency)}</Badge>;
  if (m.state === "held") return <Badge tone="warning">Held</Badge>;
  if (m.state === "scheduled") return <Badge>{Date.parse(String(m.date)) <= Date.now() ? "Paying now" : `Pays ${day(m.date)}`}</Badge>;
  if (m.state === "after_shipping") return <Badge>After it ships</Badge>;
  return <Badge>Nothing due</Badge>;
}
