"use client";

import { A, day, money, plural, shipDay, until, useAddress, useApi, type Obj } from "./lib";
import { Bones, Empty, Failure, MoneyBadge, NoMatch, PageHead, Pager, Search, SellerFilter, ShipBadge, Tabs } from "./ui";

const EMPTY: Record<string, [string, string]> = {
  to_ship: ["Everything has shipped", "Orders sellers still have to ship show up here, the most pressing first."],
  late: ["No late orders", "Orders that weren’t shipped in time show up here."],
  shipped: ["Nothing shipped yet", "Orders show up here once a seller ships them."],
  canceled: ["Nothing canceled", "Orders a seller, a shopper or you canceled show up here."],
  all: ["No orders yet", "When a shopper buys from a seller, the seller’s part of the order shows up here."],
};

export default function Orders() {
  const { query } = useAddress();
  const { data, error, busy, retry } = useApi<Obj>(`/orders${query.size ? `?${query}` : ""}`, { keep: true });
  const search = query.get("search");
  const tab = query.get("tab") ?? data?.tab ?? (search || query.get("seller") ? "all" : "to_ship");
  return (
    <>
      <PageHead title="Orders" note="Each seller’s part of an order, on its own line.">
        <SellerFilter seller={data?.seller} />
      </PageHead>
      <div className="bar">
        <Tabs label="Orders" value={tab} tabs={[{ id: "to_ship", label: "To ship", count: data?.counts.to_ship }, { id: "late", label: "Late", count: data?.counts.late }, { id: "shipped", label: "Shipped" }, { id: "canceled", label: "Canceled" }, { id: "all", label: "All" }]} />
        <Search placeholder="Search by number, name or item" />
      </div>
      <div className="panel" aria-busy={busy}>
        {error ? (
          <Failure error={error} retry={retry} />
        ) : !data ? (
          <Bones />
        ) : data.results.length === 0 ? (
          search ? (
            <NoMatch icon="tag" search={search} all="Search all orders">
              Try the order’s number, the seller, the shopper’s name or an item.
            </NoMatch>
          ) : (
            <Empty icon="tag" title={EMPTY[tab]?.[0] ?? EMPTY.all![0]}>
              {EMPTY[tab]?.[1]}
            </Empty>
          )
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Seller</th>
                  <th>Shipping</th>
                  <th>Payment to the seller</th>
                  <th className="num">Total</th>
                  <th className="num">Commission</th>
                </tr>
              </thead>
              <tbody>
                {data.results.map((o: Obj) => (
                  <tr key={o.id}>
                    <td className="lead">
                      <A className="cover" href={`/orders/${o.order_id}`}>
                        #{o.number}
                      </A>
                      <span className="muted small clip">
                        {o.buyer || "No name"} · {plural(o.items.reduce((n: number, i: Obj) => n + i.quantity, 0), "item")} · {day(o.date)}
                      </span>
                    </td>
                    <td data-label="Seller">
                      <span className="clip">{o.seller.name}</span>
                    </td>
                    <td data-label="Shipping">
                      <span className="pair">
                        <ShipBadge status={o.status} late={o.late} />
                        {["to_ship", "part_shipped"].includes(o.status) && o.ship_by && <span className="muted small">due {until(shipDay(o.ship_by))}</span>}
                        {o.status === "shipped" && o.date_shipped && <span className="muted small">{day(o.date_shipped)}</span>}
                      </span>
                    </td>
                    <td data-label="Payment to the seller">
                      <MoneyBadge money={o.money} currency={o.currency} />
                    </td>
                    <td className="num" data-label="Total">
                      {money(o.total, o.currency)}
                    </td>
                    <td className="num" data-label="Commission">
                      {money(o.commission, o.currency)}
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
