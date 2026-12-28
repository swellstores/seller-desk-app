"use client";

import { A, amounts, plural, useAddress, useApi, type Obj } from "./lib";
import { Avatar, Bones, Empty, Failure, NoMatch, PageHead, Pager, Search, SellerBadge, StripeBadge, Tabs } from "./ui";

const EMPTY: Record<string, [string, string]> = {
  open: ["No open shops yet", "A seller’s shop opens once they’re approved and Stripe can pay them."],
  setup: ["No one is setting up", "Sellers you approve are here until Stripe can pay them."],
  blocked: ["Stripe can pay everyone", "Sellers who were paid before and have something to sort out with Stripe show up here."],
  suspended: ["No one is suspended", "Suspended sellers’ listings are off sale and their payments wait."],
  closed: ["No closed shops", "Shops you close stay here with their history."],
  all: ["No sellers yet", "When you approve an application, the seller shows up here."],
};

export default function Sellers() {
  const { query } = useAddress();
  const { data, error, busy, retry } = useApi<Obj>(`/sellers${query.size ? `?${query}` : ""}`, { keep: true });
  const search = query.get("search");
  const tab = query.get("tab") ?? data?.tab ?? (search ? "all" : "open");
  const c = data?.counts ?? {};
  return (
    <>
      <PageHead title="Sellers" />
      <div className="bar">
        <Tabs
          label="Sellers"
          value={tab}
          tabs={[
            { id: "open", label: "Open", count: c.open },
            { id: "setup", label: "Setting up", count: c.setup },
            { id: "blocked", label: "Stripe can’t pay", count: c.blocked },
            { id: "suspended", label: "Suspended", count: c.suspended },
            { id: "closed", label: "Closed", count: c.closed },
            { id: "all", label: "All" },
          ]}
        />
        <Search placeholder="Search by shop, name or email" />
      </div>
      <div className="panel" aria-busy={busy}>
        {error ? (
          <Failure error={error} retry={retry} />
        ) : !data ? (
          <Bones />
        ) : data.results.length === 0 ? (
          search ? (
            <NoMatch icon="store" search={search} all="Search all sellers">
              Try the shop’s name, the person’s name or their email.
            </NoMatch>
          ) : (
            <Empty icon="store" title={EMPTY[tab]?.[0] ?? EMPTY.all![0]}>
              {EMPTY[tab]?.[1]}
            </Empty>
          )
        ) : (
          <>
            <table className="table">
              <thead>
                <tr>
                  <th>Seller</th>
                  <th>Shop</th>
                  <th>Stripe</th>
                  <th className="num">Live listings</th>
                  <th className="num">Sold, 30 days</th>
                  <th className="num">Due</th>
                </tr>
              </thead>
              <tbody>
                {data.results.map((s: Obj) => (
                  <tr key={s.id}>
                    <td className="lead">
                      <span className="who">
                        <Avatar src={s.logo} name={s.name} size={34} />
                        <span>
                          <A className="cover" href={`/sellers/${s.id}`}>
                            {s.name}
                          </A>
                          <span className="muted small clip">
                            {s.contact_name || s.email}
                            {s.rate !== null && ` · ${s.rate}% commission`}
                          </span>
                        </span>
                      </span>
                    </td>
                    <td data-label="Shop">
                      <SellerBadge status={s.status} />
                    </td>
                    <td data-label="Stripe" className={s.stripe.stage === "ready" ? "skip" : undefined}>
                      {s.stripe.stage === "ready" ? <span className="muted">Ready</span> : <StripeBadge stage={s.stripe.stage} />}
                    </td>
                    <td className={s.listings ? "num" : "num skip"} data-label="Live listings">
                      {s.listings}
                    </td>
                    <td className={s.sales.length ? "num" : "num skip"} data-label="Sold, 30 days">
                      {s.sales.length ? amounts(s.sales) : <span className="muted">–</span>}
                    </td>
                    <td className={s.owed.length || s.due.length ? "num" : "num skip"} data-label="Due">
                      {s.owed.length ? <span className="danger-text">Owes {amounts(s.owed)}</span> : s.due.length ? amounts(s.due) : <span className="muted">–</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Pager page={data.page} pages={data.pages} count={data.count} />
          </>
        )}
      </div>
      {data && data.count > 0 && data.pages === 1 && <p className="muted small foot">{plural(data.count, "seller")}</p>}
    </>
  );
}
