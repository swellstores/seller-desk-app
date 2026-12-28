"use client";

import { A, day, money, until, useAddress, useApi, type Obj } from "./lib";
import { Badge, Bones, Btn, Empty, Failure, PageHead, Pager, Tabs, useSession } from "./ui";

// Stripe's reasons for a dispute, in words
const REASONS: Record<string, string> = {
  fraudulent: "Says they didn’t buy this", product_not_received: "Says it never arrived", product_unacceptable: "Says it’s not as described", duplicate: "Says they were charged twice", credit_not_processed: "Says a refund never came", subscription_canceled: "Says they had canceled", unrecognized: "Doesn’t recognize the charge",
  general: "Gave no particular reason",
};

export default function Disputes() {
  const { query } = useAddress();
  const session = useSession();
  const { data, error, busy, retry } = useApi<Obj>(`/disputes${query.size ? `?${query}` : ""}`, { keep: true });
  const tab = query.get("tab") ?? "open";
  return (
    <>
      <PageHead title="Disputes" note={data ? `You answer in Stripe. While one is open, payments to its sellers wait. If you lose, ${data.paid_by === "store" ? "your store pays" : "the amount comes from the sellers of the items"}.` : "You answer in Stripe. While one is open, payments to its sellers wait."} />
      <div className="bar">
        <Tabs label="Disputes" value={tab} tabs={[{ id: "open", label: "Open", count: data?.counts.open }, { id: "closed", label: "Settled" }]} />
      </div>
      <div className="panel" aria-busy={busy}>
        {error ? (
          <Failure error={error} retry={retry} />
        ) : !data ? (
          <Bones rows={4} />
        ) : data.results.length === 0 ? (
          <Empty icon="shield" title={tab === "open" ? "No open disputes" : "No settled disputes"}>
            {tab === "open" ? "When a shopper disputes a payment with their bank, it shows up here with the date you have to answer by." : "Disputes you’ve won or lost are kept here."}
          </Empty>
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>The shopper</th>
                  <th>Sellers</th>
                  <th>{data.tab === "open" ? "Answer by" : "Outcome"}</th>
                  <th className="num">Amount</th>
                  <th aria-label="Stripe" />
                </tr>
              </thead>
              <tbody>
                {data.results.map((d: Obj) => (
                  <tr key={d.id}>
                    <td className="lead">
                      <A className="cover" href={`/orders/${d.order_id}`}>
                        #{d.order_number}
                      </A>
                      <span className="muted small clip">Disputed {day(d.date)}</span>
                    </td>
                    <td data-label="The shopper">{REASONS[d.reason] ?? "Gave another reason"}</td>
                    <td data-label="Sellers">{d.sellers.map((s: Obj) => s.name).join(", ") || <span className="muted">Only your own items</span>}</td>
                    <td data-label={data.tab === "open" ? "Answer by" : "Outcome"}>
                      {data.tab === "open" ? <Due date={d.due} /> : <><Badge tone={d.status === "won" ? "success" : "danger"}>{d.status === "won" ? "Won" : "Lost"}</Badge> <span className="muted small">{day(d.date_closed)}</span></>}
                    </td>
                    <td className="num" data-label="Amount">
                      {money(d.amount, d.currency)}
                    </td>
                    <td className="act">
                      <Btn small kind={data.tab === "open" ? undefined : "plain"} href={`https://dashboard.stripe.com/${session?.test ? "test/" : ""}disputes/${d.stripe_id ?? ""}`} blank>
                        {data.tab === "open" ? "Answer" : "View"}
                      </Btn>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={data.page} pages={data.pages} count={data.count} />
          </>
        )}
      </div>
    </>
  );
}

function Due({ date }: { date: string | null }) {
  if (!date) return <span className="muted">See Stripe</span>;
  const days = (Date.parse(date) - Date.now()) / 86_400_000;
  return (
    <span className="pair">
      <Badge tone={days < 0 ? undefined : days < 3 ? "danger" : "warning"}>{days < 0 ? "Past" : until(date).replace(/^./, (c) => c.toUpperCase())}</Badge>
      <span className="muted small">{day(date)}</span>
    </span>
  );
}
