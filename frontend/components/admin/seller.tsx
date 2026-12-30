"use client";

import { useEffect, useState, type ReactNode } from "react";
import { SwellInput, SwellSelect, SwellSelectOption, SwellTextarea } from "@swell/swell-ui/react";
import { A, day, listed, money, plural, post, refresh, since, useApi, useDebounced, type Obj } from "./lib";
import { Avatar, Badge, Btn, Dialog, Empty, Facts, Failure, FormError, MoneyBadge, Notice, PageHead, Panel, SellerBadge, ShipBadge, StripeBadge, useDashboard, useSession, useToast } from "./ui";
import { MoveTable } from "./payments";

export default function Seller({ id }: { id: string }) {
  const { data, error, retry } = useApi<Obj>(`/sellers/${id}`);
  const dashboard = useDashboard();
  const [asking, setAsking] = useState<"suspend" | "close" | "reopen" | "account" | null>(null);
  const back = { href: "/sellers", label: "Sellers" };
  if (error) return (<><PageHead title="Seller" back={back} /><div className="panel"><Failure error={error} retry={retry} /></div></>);
  if (!data) return (<><PageHead title={<span className="bone inline" />} back={back} /><div className="split side"><div className="panel ghost" style={{ height: 420 }} /><div className="panel ghost" style={{ height: 420 }} /></div></>);
  const { seller: s, account, stripe, defaults, totals, record, sales, orders, moves, listings, late, application } = data;
  const out = s.status === "suspended" || s.status === "closed";
  return (
    <>
      <PageHead
        back={back}
        title={
          <span className="who title">
            <Avatar src={s.logo} name={s.name} size={44} />
            {s.name}
            <SellerBadge status={s.status} />
          </span>
        }
      >
        {s.category_id && (
          <Btn href={dashboard(`/categories/${s.category_id}`)} blank kind="plain">
            Shop page
          </Btn>
        )}
        {out ? (
          <Btn kind="primary" onClick={() => setAsking("reopen")}>
            Reopen
          </Btn>
        ) : (
          <Btn onClick={() => setAsking("suspend")}>Suspend…</Btn>
        )}
        {s.status !== "closed" && <Btn onClick={() => setAsking("close")}>Close…</Btn>}
      </PageHead>

      {out && (
        <Notice tone={s.status === "suspended" ? "danger" : undefined} icon="lock" title={s.status === "suspended" ? "Suspended" : "Closed"}>
          {s.suspend_reason ? `The reason you gave: ${s.suspend_reason} ` : ""}
          {s.status === "suspended" ? "Their listings are off sale and payments wait until you reopen the shop." : "Their listings are off sale. Payments for orders already placed still go out."}
        </Notice>
      )}
      {s.status === "away" && (
        <Notice icon="clock" title={s.away_until ? `Away until ${day(s.away_until)}` : "Away"}>
          They paused their shop themselves, so their listings are off sale. {s.away_message}
        </Notice>
      )}
      {late > 0 && (
        <Notice tone="warning" icon="clock" title={`${plural(late, "order")} should have shipped by now`} actions={<Btn small href={`/orders?tab=late&seller=${s.id}`}>View</Btn>} />
      )}
      {!account && (
        <Notice tone="danger" icon="lock" title="No one can sign in to this shop" actions={<Btn small onClick={() => setAsking("account")}>Choose a customer</Btn>}>
          The customer account that ran it was deleted. Choose the account they use now, and they get their listings, orders and payments back.
        </Notice>
      )}
      {!(out && stripe.stage === "none" && !totals.some((t: Obj) => t.upcoming + t.held > 0)) && <StripeState id={s.id} stripe={stripe} name={s.name} required={defaults.require_ready} out={out} />}

      <div className="split side">
        <div className="stack">
          <Panel>
            <Figures sales={sales} totals={totals} record={record} listings={listings} id={s.id} />
          </Panel>
          <Panel title="Orders" flush actions={orders.count > 0 && <Btn small kind="plain" href={`/orders?seller=${s.id}`}>{orders.count > 5 ? `All ${orders.count}` : "Open in Orders"}</Btn>}>
            {orders.count === 0 ? (
              <p className="calm quiet">No orders yet.</p>
            ) : (
              <table className="table">
                <tbody>
                  {orders.results.map((o: Obj) => (
                    <tr key={o.id}>
                      <td className="lead">
                        <A className="cover" href={`/orders/${o.order_id}`}>
                          #{o.number}
                        </A>
                        <span className="muted small clip">{o.items.map((i: Obj) => `${i.quantity} × ${i.name}`).join(", ")}</span>
                      </td>
                      <td data-label="Ordered">{day(o.date)}</td>
                      <td data-label="Shipping">
                        <ShipBadge status={o.status} late={o.late} />
                      </td>
                      <td data-label="Payment">
                        <MoneyBadge money={o.money} currency={o.currency} />
                      </td>
                      <td className="num" data-label="Total">
                        {money(o.total, o.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
          <Panel title="Payments" flush actions={moves.count > 0 && <Btn small kind="plain" href={`/payments?tab=sent&seller=${s.id}`}>{moves.count > 5 ? `All ${moves.count}` : "Open in Payments"}</Btn>}>
            {moves.count === 0 ? <p className="calm quiet">Nothing sent yet.</p> : <MoveTable rows={moves.results} />}
          </Panel>
          <Panel title="Their shop">
            <Facts
              rows={[
                ["Sells", s.specialty || <None key="e" />],
                ["Story", s.about ? <span key="a" className="prose">{s.about}</span> : <None key="a" />],
                ["Shipping policy", s.shipping_policy ? <span key="b" className="prose">{s.shipping_policy}</span> : <None key="b" />],
                ["Returns policy", s.returns_policy ? <span key="c" className="prose">{s.returns_policy}</span> : <None key="c" />],
                ["Ships from", s.ships_from || <None key="d" />],
                ["Ships within", plural(s.handling_days ?? defaults.handling_days, "working day")],
              ]}
            />
          </Panel>
        </div>
        <div className="stack">
          <Terms seller={s} defaults={defaults} />
          <Contact seller={s} />
          {account && (
            <Panel title="Signs in as" note="The customer account that opens their seller area." actions={<Btn small kind="plain" onClick={() => setAsking("account")}>Change…</Btn>}>
              <a href={dashboard(`/customers/${account.id}`)} target="_blank" rel="noreferrer" className="clip">
                {account.email}
              </a>
            </Panel>
          )}
          <Notes seller={s} />
          <Panel title="History">
            <Facts
              rows={[
                ["Applied", application ? day(application.date) : <span key="x" className="muted">Added by you</span>],
                ["Opened", s.date_active ? day(s.date_active) : <span key="y" className="muted">Not yet</span>],
                ["Your terms", s.terms_accepted ? `Accepted ${day(s.terms_accepted)}` : <span key="z" className="muted">None to accept</span>],
              ]}
            />
          </Panel>
        </div>
      </div>
      {asking === "account" ? <AccountDialog seller={s} current={account} onClose={() => setAsking(null)} /> : asking && <StateDialog seller={s} action={asking} onClose={() => setAsking(null)} />}
    </>
  );
}

const None = () => <span className="muted">Not written yet</span>;

function Figures({ sales, totals, record, listings, id }: { sales: Obj[]; totals: Obj[]; record: Obj; listings: Obj; id: string }) {
  const both = [...new Set([...sales.map((x) => x.currency), ...totals.map((x) => x.currency)])];
  return (
    <div className="stack">
      {(both.length ? both : [null]).map((currency) => {
        const sold = sales.find((x) => x.currency === currency) ?? { sales: 0, commission: 0, orders: 0 };
        const t = totals.find((x) => x.currency === currency) ?? {};
        const c = currency ?? undefined;
        return (
          <div className="figures" key={currency ?? "none"}>
            <div>
              <span>Sold, last 30 days</span>
              <strong>{money(sold.sales, c)}</strong>
              <span className="change">{sold.orders ? plural(sold.orders, "order") : "No orders"}</span>
            </div>
            <div>
              <span>Commission from it</span>
              <strong>{money(sold.commission, c)}</strong>
            </div>
            <A href={`/payments?seller=${id}`}>
              <span>Due to them</span>
              <strong>{money((t.upcoming ?? 0) + (t.held ?? 0), c)}</strong>
              <span className="change">{t.held > 0 ? `${money(t.held, c)} of it is held` : ""}</span>
            </A>
            {t.owed > 0 && (
              <A href={`/payments?tab=owed&seller=${id}`}>
                <span>Owes you</span>
                <strong className="danger-text">{money(t.owed, c)}</strong>
                <span className="change">Taken from their next payment</span>
              </A>
            )}
          </div>
        );
      })}
      <p className="line-facts">
        <A href={`/listings?tab=live&seller=${id}`}>{plural(listings.live, "live listing")}</A>
        {listings.review > 0 && <A href={`/listings?seller=${id}`}>{listings.review} to review</A>}
        {listings.hidden > 0 && <span className="muted">{listings.hidden} hidden</span>}
        {listings.drafts > 0 && <span className="muted">{plural(listings.drafts, "draft")}</span>}
        <span className="muted">{record.on_time === null ? (record.shipped ? `${plural(record.shipped, "order")} shipped so far` : "Nothing shipped yet") : `${record.on_time}% shipped on time`}</span>
      </p>
    </div>
  );
}

function StripeState({ id, stripe, name, required, out }: { id: string; stripe: Obj; name: string; required: boolean; out: boolean }) {
  const toast = useToast();
  const session = useSession();
  const [busy, setBusy] = useState(false);
  if (stripe.stage === "ready") return null;
  const check = async () => {
    setBusy(true);
    try {
      const r = await post<Obj>(`/sellers/${id}/stripe`, {});
      if (r.errors) toast(Object.values(r.errors)[0]!, true);
      else {
        toast(r.stripe.stage === "ready" ? "Stripe can pay them now" : "Nothing new from Stripe");
        refresh();
      }
    } catch (e) {
      toast((e as Error).message, true);
    }
    setBusy(false);
  };
  const [title, words]: [string, string] = ({
    none: ["They haven’t set up payments yet", `${name} gives Stripe their details in the seller area, under Payments. ${out ? "What they’re due waits until that’s done." : required ? "Their listings go on sale once that’s done." : "Their listings can sell meanwhile; their payments wait."}`],
    started: ["They started with Stripe but didn’t finish", "They can pick up where they left off in the seller area, under Payments."],
    checking: ["Stripe is checking their details", "This usually takes minutes, sometimes a day or two. There’s nothing for you to do."],
    needs: [stripe.date_ready ? "Stripe stopped paying them" : "Stripe needs more from them", `Stripe asks for ${listed(stripe.needs)}. They add it in the seller area, under Payments, and waiting payments go out by themselves.`],
    stopped: ["Stripe won’t pay this seller", "Stripe turned their account down. They can ask Stripe why; the account can’t be fixed from here."],
    disconnected: ["Their Stripe account is no longer connected", "They can connect one again in the seller area, under Payments. Payments wait until then."],
  } as Record<string, [string, string]>)[stripe.stage] ?? ["Payments aren’t ready", ""];
  return (
    <Notice
      tone={["needs", "stopped", "disconnected"].includes(stripe.stage) ? "danger" : "warning"}
      icon="card"
      title={title}
      actions={
        stripe.account_id && (
          <>
            <Btn small loading={busy} onClick={() => void check()}>
              Check again
            </Btn>
            <Btn small kind="plain" href={`https://dashboard.stripe.com/${session?.test ? "test/" : ""}connect/accounts/${stripe.account_id}`} blank>
              Stripe
            </Btn>
          </>
        )
      }
    >
      {words}
      {stripe.date_checked && <span className="muted"> Checked {since(stripe.date_checked)} ago.</span>}
    </Notice>
  );
}

// A small form that offers to save once something in it changed
function useForm(initial: Record<string, string>, path: string, done: string) {
  const toast = useToast();
  const [saved, setSaved] = useState(initial);
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const key = JSON.stringify(initial);
  const dirty = Object.keys(values).some((k) => values[k] !== saved[k]);
  useEffect(() => {
    // newer values from the store, unless they'd undo what is being typed
    if (dirty) return;
    setSaved(initial);
    setValues(initial);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const set = (k: string) => (v: string) => {
    setValues((x) => ({ ...x, [k]: v }));
    setErrors(({ [k]: _, ...rest }) => rest);
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await post<Obj>(path, Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== saved[k])));
      if (r.errors) setErrors(r.errors);
      else {
        setSaved(values);
        toast(done);
        refresh();
      }
    } catch (e) {
      setErrors({ _form: (e as Error).message });
    }
    setBusy(false);
  };
  const bar = dirty && (
    <>
      <FormError>{errors._form}</FormError>
      <div className="row">
        <Btn small kind="primary" type="submit" loading={busy} onClick={() => void save()}>
          Save
        </Btn>
        <Btn
          small
          kind="plain"
          onClick={() => {
            setValues(saved);
            setErrors({});
          }}
        >
          Undo
        </Btn>
      </div>
    </>
  );
  return { values, errors, set, bar };
}

function Terms({ seller: s, defaults }: { seller: Obj; defaults: Obj }) {
  const f = useForm({ commission_rate: s.commission_rate === null ? "" : String(s.commission_rate), hold_days: s.hold_days === null ? "" : String(s.hold_days), listing_review: s.listing_review }, `/sellers/${s.id}`, "Terms saved");
  const review = defaults.listing_review === "none" ? "no reviews" : defaults.listing_review === "new" ? `the first ${defaults.trusted_after}` : "all of them";
  return (
    <Panel title="Terms" note="Leave a field empty to use the store’s own setting.">
      <div className="fields">
        <SwellInput size="small" label="Commission" inputmode="decimal" placeholder={String(defaults.rate)} hint={f.values.commission_rate === "" ? `Your usual ${defaults.rate}%, or the department’s own rate` : "Counts for new orders, before any department’s rate"} invalid={!!f.errors.commission_rate} error={f.errors.commission_rate} value={f.values.commission_rate} onInput={(e) => f.set("commission_rate")(e.currentTarget.value)}>
          <span slot="end" className="muted">
            %
          </span>
        </SwellInput>
        <SwellInput size="small" label="Days to wait before paying" inputmode="numeric" placeholder={String(defaults.hold_days)} hint={`Counted from when ${defaults.pay_when === "paid" ? "the order is paid" : "the items ship"}`} invalid={!!f.errors.hold_days} error={f.errors.hold_days} value={f.values.hold_days} onInput={(e) => f.set("hold_days")(e.currentTarget.value)}>
          <span slot="end" className="muted">
            days
          </span>
        </SwellInput>
        <SwellSelect size="small" label="Review their listings" invalid={!!f.errors.listing_review} error={f.errors.listing_review} value={f.values.listing_review} onChange={(e) => f.set("listing_review")(String(e.currentTarget.value))}>
          <SwellSelectOption value="default">As the store does ({review})</SwellSelectOption>
          <SwellSelectOption value="always">Always</SwellSelectOption>
          <SwellSelectOption value="never">Never</SwellSelectOption>
        </SwellSelect>
        {f.bar}
      </div>
    </Panel>
  );
}

function Contact({ seller: s }: { seller: Obj }) {
  const f = useForm({ name: s.name, contact_name: s.contact_name, email: s.email, phone: s.phone }, `/sellers/${s.id}`, "Contact details saved");
  const field = (k: string, label: string, more: Obj = {}) => <SwellInput size="small" label={label} invalid={!!f.errors[k]} error={f.errors[k]} value={f.values[k]} onInput={(e) => f.set(k)(e.currentTarget.value)} {...more} />;
  return (
    <Panel title="Contact">
      <div className="fields">
        {field("name", "Shop name")}
        {field("contact_name", "Name")}
        {field("email", "Email for orders and payments", { type: "email", hint: s.email && f.values.email.trim() !== s.email ? `${s.email} gets an email about the change` : undefined })}
        {field("phone", "Phone", { type: "tel" })}
        {f.bar}
      </div>
    </Panel>
  );
}

function Notes({ seller: s }: { seller: Obj }) {
  const f = useForm({ internal_notes: s.internal_notes }, `/sellers/${s.id}`, "Notes saved");
  return (
    <Panel title="Your notes" note="Only your team sees these.">
      <div className="fields">
        <SwellTextarea size="small" aria-label="Your notes" rows={3} maxlength={5000} value={f.values.internal_notes} onInput={(e) => f.set("internal_notes")(e.currentTarget.value)} />
        {f.bar}
      </div>
    </Panel>
  );
}

// Another customer account for the shop: found by the email they sign in with, and shown before it's chosen
function AccountDialog({ seller: s, current, onClose }: { seller: Obj; current: Obj | null; onClose: () => void }) {
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const typed = email.trim().toLowerCase();
  const settled = useDebounced(typed, 300);
  const complete = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(settled);
  const { data, error: failed } = useApi<Obj>(complete ? `/account?email=${encodeURIComponent(settled)}` : null);
  const found: Obj | null = settled === typed ? data?.account ?? null : null;
  const same = found && found.id === current?.id;
  const usable = found && !same && !data?.shop;
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      const r = await post<Obj>(`/sellers/${s.id}`, { account_id: found!.id });
      if (!r.errors) {
        toast(`${found!.email} now runs ${s.name}`);
        refresh();
        return onClose();
      }
      setError(Object.values<string>(r.errors)[0]!);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  };
  return (
    <Dialog
      title={`Who runs ${s.name}?`}
      onClose={onClose}
      actions={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind="primary" disabled={!usable} loading={busy} onClick={() => void save()}>
            Use this account
          </Btn>
        </>
      }
    >
      <p>Whoever signs in to your storefront with this account sees the shop’s orders and payments and can change its listings.{current ? ` ${current.email} no longer can.` : ""}</p>
      <SwellInput autoFocus type="email" label="The email they sign in with" autocomplete="off" value={email} onInput={(e) => setEmail(e.currentTarget.value)} />
      <div className="found" aria-live="polite">
        {!complete || settled !== typed ? null : failed ? (
          <p className="danger-text">{failed.message}</p>
        ) : !data ? (
          <p className="muted">Looking…</p>
        ) : !found ? (
          <p className="muted">No customer has this email. They create an account on your storefront first.</p>
        ) : (
          <>
            <span className="grow">
              <strong>{found.name ?? found.email}</strong>
              <span className="muted small">
                {found.orders ? plural(found.orders, "order") : "No orders"}, joined {day(found.date)}
              </span>
            </span>
            {same ? <Badge>Runs it now</Badge> : data.shop ? <Badge tone="warning">Runs {data.shop.name}</Badge> : null}
          </>
        )}
      </div>
      <FormError>{error}</FormError>
    </Dialog>
  );
}

function StateDialog({ seller: s, action, onClose }: { seller: Obj; action: "suspend" | "close" | "reopen"; onClose: () => void }) {
  const toast = useToast();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const words = {
    suspend: { title: `Suspend ${s.name}?`, text: "Their listings go off sale at once and payments wait until you reopen the shop. They can still ship the orders they have.", button: "Suspend", done: `${s.name} is suspended` },
    close: { title: `Close ${s.name}?`, text: "Their listings go off sale for good and they can’t add new ones. They can still ship the orders they have, and get paid for them.", button: "Close the shop", done: `${s.name} is closed` },
    reopen: { title: `Reopen ${s.name}?`, text: "Their live listings go back on sale, and payments that waited go out. If they haven’t finished with Stripe, the shop opens when they do.", button: "Reopen", done: `${s.name} is reopened` },
  }[action];
  const save = async () => {
    setBusy(true);
    setError({});
    try {
      const r = await post<Obj>(`/sellers/${s.id}/state`, { action, reason });
      if (r.errors) setError(r.errors);
      else {
        toast(words.done);
        refresh();
        onClose();
      }
    } catch (e) {
      setError({ _form: (e as Error).message });
    }
    setBusy(false);
  };
  return (
    <Dialog
      title={words.title}
      onClose={onClose}
      actions={
        <>
          <Btn onClick={onClose}>Cancel</Btn>
          <Btn kind={action === "reopen" ? "primary" : "danger"} loading={busy} onClick={() => void save()}>
            {words.button}
          </Btn>
        </>
      }
    >
      <p>{words.text}</p>
      {action !== "reopen" && (
        <SwellTextarea autoFocus label={action === "suspend" ? "Why? The seller gets this by email" : "Why?"} optional={action === "close" ? "Optional" : undefined} rows={3} maxlength={1000} invalid={!!error.reason} error={error.reason} value={reason} onInput={(e) => setReason(e.currentTarget.value)} />
      )}
      <FormError>{error._form}</FormError>
    </Dialog>
  );
}
