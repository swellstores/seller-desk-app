"use client";

import { useMemo, useState } from "react";
import { SwellInput } from "@swell/swell-ui/react";
import { Icon } from "./icons";
import { A, day, digitsOf, money, post, refresh, useAddress, useApi, type Obj } from "./lib";
import { Avatar, Bones, Btn, Empty, Failure, FormError, PageHead, Pager, Panel, Tabs, useDashboard, useToast } from "./ui";

const EMPTY: Record<string, [string, string]> = {
  open: ["No refunds to divide", "When you refund an amount that isn’t for particular items, and the order has several sellers, you choose here who it comes from."],
  back: ["No canceled items to refund", "When a seller cancels items the shopper has paid for, you refund the shopper from the order."],
  done: ["Nothing divided yet", "Refunds you’ve divided between sellers are kept here."],
};

export default function Refunds() {
  const { query } = useAddress();
  const { data, error, busy, retry } = useApi<Obj>(`/refunds${query.size ? `?${query}` : ""}`, { keep: true });
  const dashboard = useDashboard();
  const tab = query.get("tab") ?? data?.tab ?? "open";
  const shown = data?.tab ?? tab;
  return (
    <>
      <PageHead title="Refunds" />
      <div className="bar">
        <Tabs label="Refunds" value={tab} tabs={[{ id: "open", label: "To divide", count: data?.counts.open }, { id: "back", label: "Canceled items", count: data?.counts.back }, { id: "done", label: "Divided" }]} />
      </div>
      {error || !data || data.results.length === 0 ? (
        <div className="panel">
          {error ? <Failure error={error} retry={retry} /> : !data ? <Bones rows={3} tall /> : <Empty icon="split" title={EMPTY[shown]?.[0] ?? "No refunds"}>{EMPTY[shown]?.[1]}</Empty>}
        </div>
      ) : (
        <div className="stack" aria-busy={busy}>
          {shown === "open" ? (
            data.results.map((r: Obj) => <Divide key={`${r.id}:${r.amount}`} r={r} />)
          ) : (
            <div className="panel">
              <table className="table">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>{shown === "back" ? "Canceled" : "Divided between"}</th>
                    {shown === "done" && <th>When</th>}
                    <th className="num">{shown === "back" ? "To refund" : "Refund"}</th>
                    {shown === "back" && <th aria-label="Refund" />}
                  </tr>
                </thead>
                <tbody>
                  {data.results.map((r: Obj) => (
                    <tr key={r.id}>
                      <td className="lead">
                        <A className="cover" href={`/orders/${r.order_id}`}>
                          #{r.order_number}
                        </A>
                        {shown === "back" && <span className="muted small clip">{day(r.date)}</span>}
                      </td>
                      <td data-label={shown === "back" ? "Canceled" : "Divided between"}>
                        {shown === "back" ? <span>{r.note ?? "Items were canceled after the shopper paid."}</span> : r.shares.map((s: Obj) => `${s.seller?.name ?? "Your store"} ${money(s.amount, r.currency)}`).join(", ")}
                      </td>
                      {shown === "done" && <td data-label="When">{day(r.date_placed)}</td>}
                      <td className="num" data-label={shown === "back" ? "To refund" : "Refund"}>
                        {money(r.amount, r.currency)}
                      </td>
                      {shown === "back" && (
                        <td className="act">
                          <Btn small href={dashboard(`/orders/${r.order_id}`)} blank>
                            Refund
                          </Btn>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <Pager page={data.page} pages={data.pages} count={data.count} />
        </div>
      )}
    </>
  );
}

const STORE = "store";

// Shares in whole minor units, so what's typed adds up to the cent
function Divide({ r }: { r: Obj }) {
  const toast = useToast();
  const digits = digitsOf(r.currency);
  const unit = 10 ** digits;
  const minor = (v: unknown) => Math.round((Number(v) || 0) * unit);
  const text = (n: number) => (n ? (n / unit).toFixed(digits) : "");
  const total = minor(r.amount);
  const parties = r.parties as Obj[];

  // By what each seller's items cost, within what each can still give back; the store takes what's left over
  const byValue = useMemo(() => {
    const out: Record<string, number> = {};
    let left = total;
    let open = parties.filter((p) => minor(p.max) > 0);
    while (left > 0 && open.length) {
      const sum = open.reduce((n, p) => n + minor(p.paid), 0) || open.length;
      let given = 0;
      open.forEach((p, i) => {
        const share = i === open.length - 1 ? left - given : Math.floor((left * (minor(p.paid) || 1)) / sum);
        const take = Math.min(share, minor(p.max) - (out[p.seller_id] ?? 0));
        out[p.seller_id] = (out[p.seller_id] ?? 0) + take;
        given += take;
      });
      left -= given;
      open = open.filter((p) => minor(p.max) > (out[p.seller_id] ?? 0));
      if (!given) break;
    }
    if (left > 0) out[STORE] = left;
    return out;
  }, [r]); // eslint-disable-line react-hooks/exhaustive-deps

  const [shares, setShares] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(byValue).map(([k, v]) => [k, text(v)])));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const given = Object.values(shares).reduce((n, v) => n + minor(v), 0);
  const left = total - given;
  const fill = (next: Record<string, number>) => {
    setShares(Object.fromEntries(Object.entries(next).map(([k, v]) => [k, text(v)])));
    setErrors({});
  };
  const is = (want: Record<string, number>) => [...parties.map((p) => p.seller_id), STORE].every((k) => minor(shares[k]) === (want[k] ?? 0));
  // one seller, up to what they can give back, and your store for the rest
  const allFrom = (p: Obj): Record<string, number> => {
    const take = Math.min(total, minor(p.max));
    return { [p.seller_id]: take, [STORE]: total - take };
  };
  const presets: { label: string; want: Record<string, number> }[] = [
    { label: "By what each sold", want: byValue },
    ...(parties.length <= 4 ? parties.filter((p) => minor(p.max) > 0).map((p) => ({ label: `All from ${p.name}`, want: allFrom(p) })) : []),
    { label: "Your store pays", want: { [STORE]: total } },
  ];

  const save = async () => {
    setBusy(true);
    setErrors({});
    try {
      const answer = await post<Obj>(`/refunds/${r.id}`, { amount: r.amount, shares: Object.entries(shares).filter(([, v]) => minor(v) > 0).map(([k, v]) => ({ seller_id: k === STORE ? null : k, amount: minor(v) / unit })) });
      if (answer.errors) {
        setErrors(answer.errors);
        if (answer.errors.stamp) refresh();
      } else {
        toast(`The refund on order #${r.order_number} is divided. Its payments go out as usual again.`);
        refresh();
      }
    } catch (e) {
      setErrors({ _form: (e as Error).message });
    }
    setBusy(false);
  };

  // What a share costs the seller: they give back what they kept of it, and your store gives back its commission
  const cost = (p: Obj, share: number) => {
    const paid = minor(p.paid);
    const [before, placed] = [minor(p.base), minor(p.placed)];
    return paid ? Math.round((before * (placed + share)) / paid) - Math.round((before * placed) / paid) : 0;
  };
  const reason = r.refunds.find((x: Obj) => x.reason)?.reason;
  return (
    <Panel
      title={
        <span>
          {money(r.amount, r.currency)} on <A href={`/orders/${r.order_id}`}>order #{r.order_number}</A>
        </span>
      }
      note={[r.buyer, `refunded ${day(r.refunds[0]?.date ?? r.date)}`, reason && `“${reason}”`].filter(Boolean).join(" · ")}
      className="divide"
    >
      <div className="presets" role="group" aria-label="Ways to divide it">
        {presets.map((p) => (
          <button type="button" key={p.label} aria-pressed={is(p.want)} onClick={() => fill(p.want)}>
            {p.label}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (left === 0) void save();
        }}
      >
        <ul className="parties">
          {parties.map((p) => {
            const share = minor(shares[p.seller_id]);
            const over = share > minor(p.max);
            return (
              <li key={p.seller_id}>
                <Avatar src={p.logo} name={p.name} size={32} />
                <span className="grow">
                  <strong>{p.name}</strong>
                  <span className="muted small">{p.items.length ? p.items.join(", ") : "Nothing kept"}</span>
                  <span className={over || errors[`share:${p.seller_id}`] ? "small danger-text" : "muted small"}>
                    {over || errors[`share:${p.seller_id}`]
                      ? `At most ${money(p.max, r.currency)}: the shopper paid ${money(p.paid, r.currency)} for these${p.placed ? ` and ${money(p.placed, r.currency)} was refunded before` : ""}`
                      : share > 0
                        ? `Costs them ${money(cost(p, share) / unit, r.currency)}${share > cost(p, share) ? `; you give back ${money((share - cost(p, share)) / unit, r.currency)} of commission` : ""}`
                        : `The shopper paid ${money(p.paid, r.currency)} for these`}
                  </span>
                </span>
                <Share label={`${p.name}’s share`} value={shares[p.seller_id] ?? ""} currency={r.currency} invalid={over} onChange={(v) => setShares((s) => ({ ...s, [p.seller_id]: v }))} />
              </li>
            );
          })}
          <li>
            <span className="avatar store">
              <Icon name="store" size={16} />
            </span>
            <span className="grow">
              <strong>Your store</strong>
              <span className="muted small">What your store pays costs no seller anything</span>
            </span>
            <Share label="Your store’s share" value={shares[STORE] ?? ""} currency={r.currency} onChange={(v) => setShares((s) => ({ ...s, [STORE]: v }))} />
          </li>
        </ul>
        <FormError>{errors._form ?? errors.stamp}</FormError>
        <div className="divide-foot">
          <span className={left === 0 ? "muted" : "danger-text"} role="status">
            {left === 0 ? "All of it is divided" : left > 0 ? `${money(left / unit, r.currency)} left to divide` : `${money(-left / unit, r.currency)} too much`}
          </span>
          <Btn kind="primary" loading={busy} disabled={left !== 0 || parties.some((p) => minor(shares[p.seller_id]) > minor(p.max))} onClick={() => void save()}>
            Divide the refund
          </Btn>
        </div>
      </form>
    </Panel>
  );
}

function Share({ label, value, currency, invalid, onChange }: { label: string; value: string; currency: string; invalid?: boolean; onChange: (v: string) => void }) {
  const sign = new Intl.NumberFormat(undefined, { style: "currency", currency }).formatToParts(0).find((p) => p.type === "currency")?.value ?? currency;
  return (
    <SwellInput className="share" size="small" aria-label={label} inputmode="decimal" placeholder="0" value={value} invalid={invalid} onInput={(e) => onChange(e.currentTarget.value.replace(",", ".").replace(/[^\d.]/g, ""))}>
      <span slot="start" className="muted">
        {sign}
      </span>
    </SwellInput>
  );
}
