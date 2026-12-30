"use client";

import { useState } from "react";
import { SwellRadio, SwellRadioOption } from "@swell/swell-ui/react";
import { DailySales } from "./chart";
import { Icon, type IconName } from "./icons";
import { A, amounts, listed, money, plural, shipDay, since, until, useApi, type Obj } from "./lib";
import { Avatar, Btn, Empty, Failure, PageHead, Panel, useSession, type Counts, type Tone } from "./ui";

interface Todo { icon: IconName; tone: Tone; title: string; note: string; href: string; action: string }

// What waits for the store, most pressing first. Each line leads straight to where it's settled.
function todosOf(counts: Counts, d: Obj): Todo[] {
  const out: Todo[] = [];
  const add = (n: number, todo: Todo) => n > 0 && out.push(todo);
  const stuck = (reason: string) => d.payments.filter((p: Obj) => p.reason === reason).reduce((n: number, p: Obj) => n + p.orders, 0);
  const why = [stuck("balance_low") > 0 && "your Stripe balance is too low", stuck("stripe_error") > 0 && (counts.payments === 1 ? "Stripe refused it" : "Stripe refused some")].filter(Boolean) as string[];
  add(counts.disputes, { icon: "shield", tone: "danger", title: `${plural(counts.disputes, "disputed payment")} to answer`, note: d.dispute?.due ? `The first answer is due ${until(d.dispute.due)}` : "Answer in Stripe before the deadline", href: "/disputes", action: "Open" });
  add(counts.payments, { icon: "card", tone: "danger", title: `${plural(counts.payments, "payment")} to sellers didn’t go out`, note: why.length ? listed(why).replace(/^./, (c) => c.toUpperCase()) : "They were tried several times", href: "/payments?tab=attention", action: "See why" });
  add(counts.blocked, { icon: "lock", tone: "danger", title: `Stripe stopped paying ${counts.blocked === 1 ? d.blocked[0] : plural(counts.blocked, "seller")}`, note: counts.blocked > 1 ? `${listed(counts.blocked > d.blocked.length ? [...d.blocked, `${counts.blocked - d.blocked.length} more`] : d.blocked)} have details to give Stripe` : "They have details to give Stripe", href: "/sellers?tab=blocked", action: "View" });
  add(counts.to_refund, { icon: "back", tone: "warning", title: `${amounts(d.to_refund)} to refund for canceled items`, note: `Sellers canceled items the shopper has paid for, in ${plural(counts.to_refund, "order")}`, href: "/refunds?tab=back", action: "Refund" });
  add(counts.refunds, { icon: "split", tone: "warning", title: `${plural(counts.refunds, "refund")} to divide between sellers`, note: `${amounts(d.refunds)} in all. Payments for these orders wait until you do`, href: "/refunds", action: "Divide" });
  add(counts.late, { icon: "clock", tone: "warning", title: `${plural(counts.late, "order")} should have shipped by now`, note: d.late ? `The oldest was due ${until(shipDay(d.late.ship_by))}, from ${d.late.seller}` : "", href: "/orders?tab=late", action: "View" });
  add(counts.listings, { icon: "tag", tone: undefined, title: `${plural(counts.listings, "listing")} to review`, note: d.listing ? `${d.listing.name} has waited ${since(d.listing.date) || "a while"}` : "", href: "/listings", action: "Review" });
  add(counts.applications, { icon: "store", tone: undefined, title: `${plural(counts.applications, "person applied", "people applied")} to sell`, note: d.application ? `${d.application.name} has waited ${since(d.application.date)}` : "", href: "/applications", action: "Read" });
  return out;
}

function Todos({ todos }: { todos: Todo[] }) {
  return (
    <Panel title="Needs you" flush>
      {todos.length === 0 ? (
        <p className="calm">
          <Icon name="check" />
          Nothing is waiting for you.
        </p>
      ) : (
        <ul className="todos">
          {todos.map((t) => (
            <li key={t.href}>
              <A href={t.href}>
                <span className={`todo-icon${t.tone ? ` ${t.tone}` : ""}`}>
                  <Icon name={t.icon} />
                </span>
                <span className="grow">
                  <strong>{t.title}</strong>
                  {t.note && <span className="muted">{t.note}</span>}
                </span>
                <span className="todo-action">
                  {t.action}
                  <Icon name="right" size={16} />
                </span>
              </A>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function Setup({ setup, settings }: { setup: Obj; settings: string }) {
  const { stripe, commission, applications, sellers } = setup;
  // whether a setting was looked at can't be read from the store, so whoever sets it up says so
  const [seen, setSeen] = useState<string[]>(() => (localStorage.getItem("seller-desk-setup") ?? "").split(","));
  const see = (id: string) => {
    const next = [...seen, id];
    localStorage.setItem("seller-desk-setup", next.join());
    setSeen(next);
  };
  const steps: { id?: string; done: boolean; title: string; note: string; action?: string }[] = [
    { done: stripe.ok, title: "Connect Stripe", note: stripe.ok ? "Sellers are paid from your Stripe account." : stripe.started ? stripe.problem : "Sellers are paid from the Stripe account your checkout charges. Create a restricted key in Stripe and paste it in the settings.", action: stripe.ok ? undefined : stripe.started ? "Fix the key" : "Add the key" },
    { id: "commission", done: sellers > 0 || seen.includes("commission"), title: "Set your commission", note: `You keep ${commission.rate}%${commission.fixed_fee ? ` and ${commission.fixed_fee} per order` : ""} of each sale, and sellers are paid ${commission.hold_days ? `${plural(commission.hold_days, "day")} after ` : "as soon as "}${commission.pay_when === "paid" ? "the order is paid" : "they ship"}. A department or a seller can have its own rate.`, action: "Change" },
    { id: "sellers", done: sellers > 0 || seen.includes("sellers"), title: "Decide who can sell", note: `${!applications.open ? "Applications are closed." : applications.auto ? "Anyone who applies can start at once." : "You approve each application."} ${applications.review === "none" ? "Listings go on sale without a review." : applications.review === "new" ? "You review a new seller’s first listings." : "You review every listing and every change."}${applications.terms ? "" : " There’s no terms page for sellers to accept yet."}`, action: "Change" },
    { done: sellers > 0, title: "Welcome your first seller", note: "People apply on the page of your storefront that has the Seller area block. Their application shows up here." },
  ];
  const done = steps.filter((s) => s.done).length;
  return (
    <Panel title="Set up your marketplace" note={`${done} of ${steps.length} done`} flush>
      <ol className="steps">
        {steps.map((s, i) => (
          <li key={s.title} className={s.done ? "done" : undefined}>
            <span className="step-mark">{s.done ? <Icon name="check" size={14} /> : i + 1}</span>
            <div className="grow">
              <strong>
                {s.title}
                {s.done && <span className="sr"> (done)</span>}
              </strong>
              {!s.done && <p className="muted">{s.note}</p>}
            </div>
            <div className="row">
              {s.action && !s.done && (
                <Btn small kind={!s.id && !s.done ? "primary" : undefined} href={settings} blank>
                  {s.action}
                </Btn>
              )}
              {s.id && !s.done && (
                <Btn small onClick={() => see(s.id!)}>
                  Looks good
                </Btn>
              )}
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

function Change({ now, before }: { now: number; before: number }) {
  if (!before) return null;
  const by = Math.round(((now - before) / before) * 100);
  return (
    <span className={by > 0 ? "change up" : by < 0 ? "change down" : "change"}>
      {by === 0 ? "Same as" : `${by > 0 ? "+" : "−"}${Math.abs(by)}% on`} the 30 before
    </span>
  );
}

function Sales({ data }: { data: Obj }) {
  const currencies = [...new Set([...data.sales.map((s: Obj) => s.currency), ...data.due.map((s: Obj) => s.currency)])] as string[];
  const [chosen, setChosen] = useState(currencies[0] ?? "USD");
  const currency = currencies.includes(chosen) ? chosen : currencies[0]!;
  const s = data.sales.find((x: Obj) => x.currency === currency) ?? { sales: 0, before: 0, orders: 0, commission: 0, commission_before: 0, days: [] };
  const due = data.due.find((x: Obj) => x.currency === currency) ?? { due: 0, held: 0, owed: 0, orders: 0 };
  return (
    <Panel
      title="Last 30 days"
      actions={
        currencies.length > 1 && (
          <SwellRadio aria-label="Currency" appearance="segmented" size="small" value={currency} onChange={(e) => setChosen(String(e.currentTarget.value))}>
            {currencies.map((c) => (
              <SwellRadioOption key={c} value={c}>
                {c}
              </SwellRadioOption>
            ))}
          </SwellRadio>
        )
      }
    >
      <div className={due.owed > 0 ? "figures four" : "figures"}>
        <div>
          <span>Sold by sellers</span>
          <strong>{money(s.sales, currency)}</strong>
          <Change now={s.sales} before={s.before} />
        </div>
        <div>
          <span>Commission kept</span>
          <strong>{money(s.commission, currency)}</strong>
          <Change now={s.commission} before={s.commission_before} />
        </div>
        <A href="/payments">
          <span>Due to sellers</span>
          <strong>{money(due.due, currency)}</strong>
          <span className="change">{due.held > 0 ? `${money(due.held, currency)} of it is held` : due.orders ? `For ${plural(due.orders, "order")}` : "Everyone is paid up"}</span>
        </A>
        {due.owed > 0 && (
          <A href="/payments?tab=owed">
            <span>Sellers owe you</span>
            <strong>{money(due.owed, currency)}</strong>
            <span className="change">Taken from their next payments</span>
          </A>
        )}
      </div>
      {s.orders > 0 ? <DailySales days={s.days} currency={currency} /> : <p className="calm quiet">No sales in the last 30 days.</p>}
    </Panel>
  );
}

function TopSellers({ data }: { data: Obj }) {
  const { active = 0, away = 0, setup = 0, suspended = 0 } = data.sellers;
  const best = data.top[0]?.amount || 1;
  const states = [active && `${active} open`, away && `${away} away`, setup && `${setup} setting up`, suspended && `${suspended} suspended`].filter(Boolean) as string[];
  return (
    <Panel title="Top sellers" note={states.join(" · ")} actions={<Btn small kind="plain" href="/sellers">All sellers</Btn>} flush>
      {data.top.length === 0 ? (
        <p className="calm quiet">Sellers show up here once they’ve sold something in the last 30 days.</p>
      ) : (
        <ol className="top">
          {data.top.map((t: Obj) => (
            <li key={t.id}>
              <A href={`/sellers/${t.id}`}>
                <Avatar src={t.logo} name={t.name} size={30} />
                <span className="grow">
                  <span className="top-line">
                    <strong>{t.name}</strong>
                    <span className="num">{money(t.amount, t.currency)}</span>
                  </span>
                  <span className="meter" aria-hidden="true">
                    <span style={{ width: `${Math.max(2, (t.amount / best) * 100)}%` }} />
                  </span>
                </span>
              </A>
            </li>
          ))}
        </ol>
      )}
    </Panel>
  );
}

export default function Overview() {
  const session = useSession();
  const { data, error, retry } = useApi<Obj>("/overview");
  if (error) return <Failure error={error} retry={retry} />;
  const ready = data && session;
  const sold = ready && (data.sales.length > 0 || data.due.length > 0);
  const sellers = ready ? (Object.values(data.sellers) as number[]).reduce((a, b) => a + b, 0) : 0;
  const todos = ready ? todosOf(session.counts, data.details) : [];
  return (
    <>
      <PageHead title="Marketplace">
        {session && (
          <Btn href={session.settings} blank>
            Settings
          </Btn>
        )}
      </PageHead>
      {!ready ? (
        <Loading />
      ) : (
        <>
          {!data.setup.done && <Setup setup={data.setup} settings={session.settings} />}
          {(sellers > 0 || todos.length > 0) && <Todos todos={todos} />}
          {sold ? (
            <div className="split wide">
              <Sales data={data} />
              <TopSellers data={data} />
            </div>
          ) : (
            sellers > 0 && (
              <Panel>
                <Empty icon="tag" title="No sales yet">
                  Once a shopper buys from a seller, you’ll see sales, your commission and what each seller is due here.
                </Empty>
              </Panel>
            )
          )}
        </>
      )}
    </>
  );
}

function Loading() {
  return (
    <div className="stack" role="status" aria-label="Loading">
      <div className="panel ghost" style={{ height: 236 }} />
      <div className="split wide">
        <div className="panel ghost" style={{ height: 380 }} />
        <div className="panel ghost" style={{ height: 380 }} />
      </div>
    </div>
  );
}
