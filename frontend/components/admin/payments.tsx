"use client";

import { useState } from "react";
import { A, day, fullTime, money, plural, post, refresh, shipDay, until, useAddress, useApi, type Obj } from "./lib";
import { Avatar, Badge, Bones, Btn, Empty, Failure, HELD, Notice, NoMatch, PageHead, Pager, Search, SellerFilter, Tabs, useSession, useToast } from "./ui";

export const MOVE: Record<string, string> = { transfer: "Sent to the seller", reversal: "Taken back", offset: "Taken from another payment" };

const EMPTY: Record<string, [string, string]> = {
  attention: ["Every payment is on track", "Payments Stripe refuses, or that your balance can’t cover, show up here."],
  upcoming: ["Nothing coming up", "Once a seller’s items ship, their payment shows up here with the day it goes out."],
  unshipped: ["Nothing left to ship", "What sellers are due for items they haven’t shipped shows up here."],
  held: ["Nothing is held", "Payments wait here when a refund, a dispute or the seller’s Stripe account is in the way."],
  owed: ["No one owes you", "When a refund comes after a seller was paid, what they owe shows up here."],
  sent: ["Nothing sent yet", "Payments show up here once they reach a seller’s Stripe account."],
};

export function useRetry() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (body: Obj) => {
    setBusy(true);
    try {
      const r = await post<Obj>("/payments/retry", body);
      if (r.errors) toast(Object.values(r.errors)[0]!, true);
      else {
        toast(`Trying ${r.done === 1 ? "it" : plural(r.done, "payment")} again. This takes a few seconds.`);
        // the seller's queue does the paying; look again once it has had time to
        setTimeout(() => refresh(), 5000);
      }
    } catch (e) {
      toast((e as Error).message, true);
    }
    setBusy(false);
  };
  return { busy, run };
}

export function Retry({ ids, error }: { ids: string[]; error?: string | null }) {
  const { busy, run } = useRetry();
  return (
    <div className="retry">
      {error && <p className="muted small">Stripe said: {error}</p>}
      <Btn small loading={busy} onClick={() => void run({ ids })}>
        Try again now
      </Btn>
    </div>
  );
}

export default function Payments() {
  const { query } = useAddress();
  const { data, error, busy, retry } = useApi<Obj>(`/payments${query.size ? `?${query}` : ""}`, { keep: true });
  const again = useRetry();
  const session = useSession();
  const tab = query.get("tab") ?? "upcoming";
  const search = query.get("search");
  const shown = data?.tab ?? tab;
  const low = data?.tab === "attention" && data.results.some((r: Obj) => r.money.reason === "balance_low");
  return (
    <>
      <PageHead title="Payments">
        <SellerFilter seller={data?.seller} />
      </PageHead>
      {session?.stripe_problem && (
        <Notice tone="danger" icon="key" title="Sellers can’t be paid yet" actions={<Btn small kind="primary" href={session.settings} blank>Open settings</Btn>}>
          {session.stripe_problem}
        </Notice>
      )}
      <div className="figures cards">
        {(data?.due.length ? data.due : [{ currency: undefined, due: 0, held: 0, owed: 0 }]).map((d: Obj, i: number) => (
          <div key={d.currency ?? i} className="card-row">
            <div>
              <span>Due to {data?.seller ? data.seller.name : "sellers"}</span>
              <strong>{data ? money(d.due, d.currency) : <span className="bone inline" />}</strong>
            </div>
            <div>
              <span>Held</span>
              <strong>{data ? money(d.held, d.currency) : <span className="bone inline" />}</strong>
            </div>
            <div>
              <span>Owed to you</span>
              <strong>{data ? money(d.owed, d.currency) : <span className="bone inline" />}</strong>
            </div>
          </div>
        ))}
      </div>
      <div className="bar">
        <Tabs
          label="Payments"
          value={tab}
          tabs={[{ id: "attention", label: "Needs attention", count: data?.counts.attention }, { id: "upcoming", label: "Coming up" }, { id: "unshipped", label: "Not shipped yet" }, { id: "held", label: "Held", count: data?.counts.held }, { id: "owed", label: "Owed to you", count: data?.counts.owed }, { id: "sent", label: "Sent" }]}
        />
        <Search placeholder="Search by order or seller" />
      </div>
      {data?.tab === "attention" && data.results.length > 0 && (
        <Notice tone="warning" icon="card" title={low ? "Your Stripe balance is too low for some of these" : data.count === 1 ? "Stripe refused this payment" : "Stripe refused these payments"} actions={<><Btn small loading={again.busy} onClick={() => void again.run({ all: true })}>Try all again now</Btn><Btn small kind="plain" href={`https://dashboard.stripe.com/${session?.test ? "test/" : ""}balance/overview`} blank>Stripe balance</Btn></>}>
          {low ? "They go out by themselves once your balance covers them. They’re tried again every day." : data.count === 1 ? "It’s tried again every day." : "They’re tried again every day. The reason Stripe gave is with each one."}
        </Notice>
      )}
      <div className="panel" aria-busy={busy}>
        {error ? (
          <Failure error={error} retry={retry} />
        ) : !data ? (
          <Bones />
        ) : data.results.length === 0 ? (
          search ? (
            <NoMatch icon="card" search={search}>
              Try the order’s number or the seller.
            </NoMatch>
          ) : (
            <Empty icon="card" title={EMPTY[shown]?.[0] ?? "No payments"}>
              {EMPTY[shown]?.[1]}
            </Empty>
          )
        ) : (
          <>
            {shown === "sent" ? <MoveTable rows={data.results} sellers /> : <DueTable rows={data.results} tab={shown} />}
            <Pager page={data.page} pages={data.pages} count={data.count} />
          </>
        )}
      </div>
    </>
  );
}

function DueTable({ rows, tab }: { rows: Obj[]; tab: string }) {
  const { busy, run } = useRetry();
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Order</th>
          <th>Seller</th>
          <th>{tab === "owed" ? "Why" : tab === "upcoming" ? "Goes out" : tab === "unshipped" ? "Due to ship" : "Why it waits"}</th>
          <th className="num">{tab === "owed" ? "Owed" : "Amount"}</th>
          {tab === "attention" && <th aria-label="Try again" />}
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="lead">
              <A className="cover" href={`/orders/${r.order_id}`}>
                #{r.number}
              </A>
              <span className="muted small clip">{day(r.date)}</span>
            </td>
            <td data-label="Seller">
              <SellerName seller={r.seller} />
            </td>
            <td data-label={tab === "upcoming" ? "Goes out" : tab === "unshipped" ? "Due to ship" : "Why"}>
              {tab === "upcoming" ? (
                Date.parse(r.money.date) <= Date.now() ? "Now" : day(r.money.date)
              ) : tab === "unshipped" ? (
                r.late ? <Badge tone="danger">Late</Badge> : r.ship_by ? day(shipDay(r.ship_by)) : <span className="muted">No date</span>
              ) : tab === "owed" ? (
                "A refund after they were paid"
              ) : (
                <span>
                  {HELD[r.money.reason] ?? "Waiting"}
                  {r.money.reason === "order_unpaid" && <span className="muted small said">Record the rest of the payment on the order to release it</span>}
                  {r.error && <span className="muted small said">Stripe said: {r.error}</span>}
                  {r.retry_at && <span className="muted small clip">Next try {until(r.retry_at)}, {new Date(r.retry_at).toLocaleTimeString(undefined, { timeStyle: "short" })}</span>}
                </span>
              )}
            </td>
            <td className="num" data-label="Amount">
              {money(tab === "owed" ? r.money.owed : r.money.due - r.money.sent, r.currency)}
            </td>
            {tab === "attention" && (
              <td className="act">
                <Btn small disabled={busy} onClick={() => void run({ ids: [r.id] })}>
                  Try again
                </Btn>
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const SellerName = ({ seller }: { seller: Obj }) => (
  <span className="who small-who">
    <Avatar src={seller.logo} name={seller.name} size={22} />
    <span className="clip">{seller.name}</span>
  </span>
);

export function MoveTable({ rows, sellers }: { rows: Obj[]; sellers?: boolean }) {
  return (
    <table className="table">
      {sellers && (
        <thead>
          <tr>
            <th>Payment</th>
            <th>Seller</th>
            <th>State</th>
            <th>When</th>
            <th className="num">Amount</th>
          </tr>
        </thead>
      )}
      <tbody>
        {rows.map((m) => (
          <tr key={m.id}>
            <td className="lead">
              {m.order_id ? (
                <A className="cover" href={`/orders/${m.order_id}`}>
                  Order #{m.order_number}
                </A>
              ) : (
                <strong>Order #{m.order_number}</strong>
              )}
              <span className="muted small clip">{MOVE[m.kind] ?? m.kind}</span>
            </td>
            {sellers && (
              <td data-label="Seller">
                <SellerName seller={m.seller} />
              </td>
            )}
            <td data-label="State">
              {m.status === "done" ? <Badge tone="success">Done</Badge> : m.status === "failed" ? <Badge tone="danger">Failed</Badge> : <Badge>On its way</Badge>}
              {m.status === "failed" && m.error && <span className="muted small said">{m.error}</span>}
            </td>
            <td data-label="When">
              <span title={fullTime(m.date)}>{day(m.date)}</span>
            </td>
            <td className="num" data-label="Amount">
              {m.kind === "transfer" ? "" : "−"}
              {money(Math.abs(m.amount), m.currency)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
