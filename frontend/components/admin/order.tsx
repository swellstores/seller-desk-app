"use client";

import type { ReactNode } from "react";
import { A, day, money, plural, shipDay, until, useApi, type Obj } from "./lib";
import { Avatar, Badge, Btn, Facts, Failure, HELD, MoneyBadge, Notice, PageHead, Panel, ShipBadge, Thumb, useDashboard } from "./ui";
import { MOVE, Retry } from "./payments";

// One order whole: what each seller sold and shipped, how their money was worked out, and where it is
export default function Order({ id }: { id: string }) {
  const { data: o, error, retry } = useApi<Obj>(`/orders/${id}`);
  const dashboard = useDashboard();
  const back = { href: "/orders", label: "Orders" };
  if (error) return (<><PageHead title="Order" back={back} /><div className="panel"><Failure error={error} retry={retry} /></div></>);
  if (!o) return (<><PageHead title={<span className="bone inline" />} back={back} /><div className="split side"><div className="panel ghost" style={{ height: 420 }} /><div className="panel ghost" style={{ height: 220 }} /></div></>);
  const c = o.currency;
  const open = o.decisions.filter((d: Obj) => d.status === "open");
  const kept = o.parts.reduce((n: number, p: Obj) => n + p.commission, 0);
  const store = o.store_items.reduce((n: number, i: Obj) => n + i.total, 0);
  return (
    <>
      <PageHead
        back={back}
        title={
          <span className="who title">
            Order #{o.number}
            {o.canceled && <Badge>Canceled</Badge>}
          </span>
        }
        note={[o.buyer, day(o.date), plural(o.parts.length, "seller")].filter(Boolean).join(" · ")}
      >
        {o.exists && (
          <Btn href={dashboard(`/orders/${o.id}`)} blank>
            Order in the dashboard
          </Btn>
        )}
      </PageHead>
      {!o.exists && <Notice tone="warning" icon="x" title="This order was deleted from your store">What sellers were due for it is kept here.</Notice>}
      {o.disputes.filter((d: Obj) => d.status === "open").map((d: Obj) => (
        <Notice key={d.id} tone="danger" icon="shield" title={`The shopper disputed ${money(d.amount, d.currency)}`} actions={<Btn small href="/disputes">See the dispute</Btn>}>
          Payments to sellers for this order wait until it’s settled.{d.due ? ` Your answer is due ${until(d.due)}.` : ""}
        </Notice>
      ))}
      {o.parts.some((p: Obj) => p.money.reason === "order_unpaid") && (
        <Notice tone="warning" icon="card" title="Payments for this order wait: it isn’t paid in full" actions={o.exists && <Btn small href={dashboard(`/orders/${o.id}`)} blank>Record a payment</Btn>}>
          Sellers are paid once it is. If the shopper paid you another way, record that payment on the order. Marking the order as paid isn’t enough when part of it was paid by card.
        </Notice>
      )}
      {o.to_refund > 0 && (
        <Notice tone="warning" icon="back" title={`${money(o.to_refund, c)} to refund for canceled items`} actions={<Btn small kind="primary" href={dashboard(`/orders/${o.id}`)} blank>Refund the shopper</Btn>}>
          {o.cancel_note ?? "The shopper has paid for items that were canceled since."}
        </Notice>
      )}
      {open.map((d: Obj) => (
        <Notice key={d.id} tone="warning" icon="split" title={`A refund of ${money(d.amount, d.currency)} to divide`} actions={<Btn small kind="primary" href="/refunds">Divide it</Btn>}>
          It wasn’t for particular items, so you decide which sellers it comes from. Payments for this order wait until then.
        </Notice>
      ))}
      <div className="split side">
        <div className="stack">
          {o.parts.map((p: Obj) => (
            <Part key={p.id} p={p} />
          ))}
          {o.store_items.length > 0 && (
            <Panel title="Your own items" flush>
              <ul className="lines">
                {o.store_items.map((i: Obj, n: number) => (
                  <li key={n}>
                    <span className="grow">
                      {i.quantity} × {i.name}
                    </span>
                    <span className="num">{money(i.total, c)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
        <div className="stack">
          <Panel title="This order">
            <Facts
              rows={[
                ...(o.exists ? ([["Order total", money(o.total, c)], ["Paid", money(o.paid, c)], ...(o.refunded ? [["Refunded", `−${money(o.refunded, c)}`]] : [])] as [ReactNode, ReactNode][]) : []),
                ["Commission you keep", money(kept, c)],
                ...(store ? [["Your own items", money(store, c)] as [ReactNode, ReactNode]] : []),
              ]}
            />
          </Panel>
          {(o.refunds.length > 0 || o.decisions.length > 0) && (
            <Panel title="Refunds">
              <ul className="history">
                {o.refunds.map((r: Obj) => (
                  <li key={r.id}>
                    <span className="grow">
                      {money(r.amount, r.currency)}
                      {r.reason && <span className="history-note">{r.reason}</span>}
                    </span>
                    <span className="muted small">{day(r.date)}</span>
                  </li>
                ))}
                {o.decisions.filter((d: Obj) => d.status === "placed").map((d: Obj) => (
                  <li key={d.id}>
                    <span className="grow">
                      {money(d.amount, d.currency)} divided
                      <span className="history-note">{d.shares.map((s: Obj) => `${s.seller?.name ?? "Your store"} ${money(s.amount, d.currency)}`).join(", ")}</span>
                    </span>
                    <span className="muted small">{day(d.date_placed)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          )}
        </div>
      </div>
    </>
  );
}

function Part({ p }: { p: Obj }) {
  const c = p.currency;
  const a = p.amounts;
  const sums: [string, number][] = [
    ["Items", a.items], ["Discounts they pay for", -a.discounts], ["Shipping", a.shipping], ["Sales tax", a.tax], ["Your commission", -a.commission], ["Your fixed fee", -a.fee], ["Refunds", -a.refunds],
  ];
  const held = p.money.reason ? HELD[p.money.reason] : null;
  return (
    <Panel
      flush
      title={
        <span className="who">
          <Avatar src={p.seller.logo} name={p.seller.name} size={30} />
          <span>
            <A href={`/sellers/${p.seller.id}`}>{p.seller.name}</A> <span className="muted part-number">#{p.number}</span>
          </span>
        </span>
      }
      actions={
        <>
          <ShipBadge status={p.status} late={p.late} />
          <MoneyBadge money={p.money} currency={c} />
        </>
      }
    >
      <ul className="lines">
        {p.lines.map((l: Obj) => {
          const left = l.quantity - (l.canceled ?? 0);
          return (
            <li key={l.item_id} className={left <= 0 ? "off" : undefined}>
              <Thumb src={l.image} size={40} />
              <span className="grow">
                <span>
                  {left > 0 ? left : l.quantity} × {l.name}
                </span>
                <span className="muted small">
                  {[l.variant, l.sku, l.canceled > 0 && `${l.canceled} canceled`, l.returned > 0 && `${l.returned} returned`, l.ships && l.shipped > 0 && l.shipped < left && `${l.shipped} shipped`].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="num">{money(l.total ?? l.price * left, c)}</span>
            </li>
          );
        })}
      </ul>
      <div className="part-body">
        <div>
          <h3>Shipping</h3>
          {p.shipments.length > 0 ? (
            <ul className="plain">
              {p.shipments.map((s: Obj) => (
                <li key={s.id}>
                  {day(s.date)}
                  {s.carrier ? ` with ${s.carrier}` : ""}
                  {s.tracking_code && (
                    <>
                      {" "}
                      {s.tracking_url ? (
                        <a href={s.tracking_url} target="_blank" rel="noreferrer">
                          {s.tracking_code}
                        </a>
                      ) : (
                        <span className="muted">{s.tracking_code}</span>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">{p.status === "canceled" ? `Canceled${p.canceled_by ? ` by ${({ seller: "the seller", store: "your store", shopper: "the shopper" } as Record<string, string>)[p.canceled_by] ?? p.canceled_by}` : ""}` : p.status === "shipped" ? "Nothing to ship" : p.ship_by ? `Due ${until(shipDay(p.ship_by))}, ${day(shipDay(p.ship_by))}` : "Not shipped yet"}</p>
          )}
          <h3>Payment</h3>
          {p.moves.length > 0 && (
            <ul className="plain">
              {p.moves.map((m: Obj) => (
                <li key={m.id}>
                  {money(Math.abs(m.amount), m.currency)} {MOVE[m.kind]?.toLowerCase() ?? m.kind}
                  {m.status !== "done" && <span className="muted"> ({m.status === "failed" ? "failed" : "on its way"})</span>} <span className="muted">{day(m.date)}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="muted">
            {held ? `Waiting. ${held}.` : p.money.state === "scheduled" ? `${money(p.money.due - p.money.sent, c)} goes out ${day(p.money.date)}.` : p.money.state === "after_shipping" ? `${money(p.money.due - p.money.sent, c)} goes out after the items ship.` : p.money.state === "owes" ? `They owe you ${money(p.money.owed, c)}. It’s taken from their next payments.` : p.money.state === "none" ? "Nothing is due." : ""}
          </p>
          {p.attention || ["balance_low", "stripe_error"].includes(p.money.reason) ? <Retry ids={[p.id]} error={p.error} /> : null}
        </div>
        <dl className="sum">
          {sums.filter(([k, v]) => v !== 0 || k === "Items").map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v < 0 ? `−${money(-v, c)}` : money(v, c)}</dd>
            </div>
          ))}
          <div className="total">
            <dt>Due to {p.seller.name}</dt>
            <dd>{money(a.net, c)}</dd>
          </div>
        </dl>
      </div>
    </Panel>
  );
}
