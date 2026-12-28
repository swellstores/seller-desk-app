"use client";

import { useState } from "react";
import { SwellTextarea } from "@swell/swell-ui/react";
import { A, day, fullTime, money, plural, since, useAddress, useApi, useKeys, type Obj } from "./lib";
import { Avatar, Badge, Bones, Btn, Empty, Facts, Failure, FormError, Notice, NoMatch, PageHead, Pager, Search, Tabs, useDashboard } from "./ui";
import { QueueView, Steps, useNote, useQueue, type Queue } from "./queue";

const country = (code: string | null) => {
  if (!code) return "";
  try {
    return new Intl.DisplayNames(undefined, { type: "region" }).of(code) ?? code;
  } catch {
    return code;
  }
};
const site = (url: string) => {
  const full = /^https?:\/\//i.test(url) ? url : `https://${url}`;
  try {
    const u = new URL(full);
    return { href: u.href, text: `${u.hostname.replace(/^www\./, "")}${u.pathname === "/" ? "" : u.pathname}` };
  } catch {
    return null;
  }
};

const EMPTY: Record<string, [string, string]> = {
  new: ["No applications to read", "When someone applies to sell on your store, they show up here and you get an email."],
  approved: ["No one approved yet", "People you approve get an email with what to do next."],
  declined: ["No one declined", "People you decline stay here, in case you change your mind."],
  all: ["No applications yet", "People apply on the page of your storefront that has the Seller area block."],
};

export default function Applications() {
  const { query } = useAddress();
  const list = new URLSearchParams(query);
  list.delete("id");
  const path = `/applications${list.size ? `?${list}` : ""}`;
  const { data, error, busy, retry } = useApi<Obj>(path, { keep: true });
  const rows: Obj[] | undefined = data?.results;
  const queue = useQueue(rows, path, (id) => `/applications/${id}`, "applications", data?.tab === "new");
  const search = query.get("search") ?? "";
  const tab = query.get("tab") ?? data?.tab ?? (search ? "all" : "new");
  const chosen = rows?.find((r) => r.id === queue.id) ?? null;
  return (
    <>
      <PageHead title="Applications" />
      <div className="bar">
        <Tabs label="Applications" value={tab} tabs={[{ id: "new", label: "To read", count: data?.counts.new }, { id: "approved", label: "Approved" }, { id: "declined", label: "Declined" }, { id: "all", label: "All" }]} />
        <Search placeholder="Search by shop, name or email" />
      </div>
      {error ? (
        <Failure error={error} retry={retry} />
      ) : !rows ? (
        <div className="panel">
          <Bones />
        </div>
      ) : rows.length === 0 ? (
        <div className="panel">
          {search ? (
            <NoMatch icon="store" search={search} all="Search all applications">
              Try the shop’s name, the person’s name or their email.
            </NoMatch>
          ) : (
            <Empty icon="store" title={EMPTY[tab]?.[0] ?? EMPTY.all![0]}>
              {EMPTY[tab]?.[1]}
            </Empty>
          )}
        </div>
      ) : (
        <QueueView
          queue={queue}
          busy={busy}
          list={
            <>
              {rows.map((a) => (
                <button type="button" key={a.id} className="queue-row" aria-current={a.id === queue.id ? "true" : undefined} onClick={() => queue.open(a.id)}>
                  <Avatar name={a.shop_name} size={36} />
                  <span className="grow">
                    <strong className="clip">{a.shop_name}</strong>
                    <span className="muted clip">{a.contact_name}</span>
                  </span>
                  <span className="queue-side">{tab === "all" && a.status !== "new" ? <StatusBadge status={a.status} /> : <span className="muted small">{a.status === "new" ? since(a.date) : day(a.date_reviewed)}</span>}</span>
                </button>
              ))}
              <Pager page={data!.page} pages={data!.pages} count={data!.count} />
            </>
          }
        >
          {chosen ? <Application key={chosen.id} a={chosen} queue={queue} /> : <Empty title="Choose an application" />}
        </QueueView>
      )}
    </>
  );
}

const StatusBadge = ({ status }: { status: string }) => (status === "approved" ? <Badge tone="success">Approved</Badge> : status === "declined" ? <Badge tone="danger">Declined</Badge> : <Badge tone="warning">New</Badge>);

function Application({ a, queue }: { a: Obj; queue: Queue }) {
  const { data: more } = useApi<Obj>(`/applications/${a.id}`);
  const dashboard = useDashboard();
  const note = useNote(a.id);
  const [error, setError] = useState("");
  const link = a.website ? site(a.website) : null;
  const path = `/applications/${a.id}`;
  const canApprove = a.status !== "approved";
  const canDecline = a.status === "new";
  const approve = () => void queue.decide({ path, body: { decision: "approve" }, done: `${a.shop_name} is approved. They’ve been emailed what to do next.` });
  const decline = () => void queue.decide({ path, body: { decision: "decline", reason: note.text }, done: `${a.shop_name} is declined. They’ve been told by email.`, failed: (e) => setError(Object.values(e)[0]!) });
  useKeys({ ...(canApprove && !note.asking ? { a: approve } : {}), ...(canDecline ? { d: () => note.setAsking("decline") } : {}) });
  return (
    <article className="sheet-page">
      <header className="open-head">
        <div className="open-title">
        <Avatar name={a.shop_name} size={48} />
        <div className="grow">
          <h2>{a.shop_name}</h2>
          <p className="muted">
            {a.contact_name} applied {a.status === "new" ? `${since(a.date)} ago` : day(a.date)}
          </p>
        </div>
        {a.status !== "new" && <StatusBadge status={a.status} />}
        <Steps queue={queue} />
        </div>
        {(canApprove || canDecline) && (
          <div className="decide">
            {note.asking ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  decline();
                }}
              >
                <SwellTextarea autoFocus label="Why? They’ll read this in the email" optional="Optional" rows={3} maxlength={1000} value={note.text} onInput={(e) => note.setText(e.currentTarget.value)} />
                <FormError>{error}</FormError>
                <div className="row">
                  <Btn kind="danger" onClick={decline}>
                    Decline and tell them
                  </Btn>
                  <Btn kind="plain" onClick={() => note.setAsking(null)}>
                    Cancel
                  </Btn>
                </div>
              </form>
            ) : (
              <div className="row">
                <Btn kind="primary" onClick={approve} keyHint="A">
                  {a.status === "declined" ? "Approve after all" : "Approve"}
                </Btn>
                {canDecline && (
                  <Btn onClick={() => note.setAsking("decline")} keyHint="D">
                    Decline…
                  </Btn>
                )}
              </div>
            )}
          </div>
        )}
      </header>

      {more?.same_name && (
        <Notice tone="warning" icon="store" title={`You already have a seller called ${more.same_name.name}`}>
          If you approve this one, their shop’s address gets a number at the end. <A href={`/sellers/${more.same_name.id}`}>See the other shop</A>
        </Notice>
      )}
      {a.status === "declined" && (
        <Notice icon="x" title={`Declined ${day(a.date_reviewed)}`}>
          {a.decline_reason ?? "No reason was given."}
        </Notice>
      )}
      {a.status === "approved" && (
        <Notice icon="check" tone="success" title={`Approved ${a.automatic ? "automatically" : ""} ${day(a.date_reviewed)}`.replace("  ", " ")} actions={a.seller_id && <Btn small href={`/sellers/${a.seller_id}`}>Open the seller</Btn>} />
      )}

      <section>
        <h3>What they sell</h3>
        <p className="prose">{a.sells || "They didn’t say."}</p>
      </section>

      <section>
        <h3>About them</h3>
        <Facts
          rows={[
            ["Email", <a key="e" href={`mailto:${a.email}`}>{a.email}</a>],
            ...(a.phone ? [["Phone", a.phone] as [string, string]] : []),
            ["Website", link ? <a key="w" href={link.href} target="_blank" rel="noreferrer nofollow">{link.text}</a> : <span key="w" className="muted">Not given</span>],
            ["Country", country(a.country)],
            ...(a.ships_from ? [["Ships from", a.ships_from] as [string, string]] : []),
            ["Your terms", a.terms_accepted ? `Accepted ${fullTime(a.terms_accepted)}` : <span key="t" className="muted">You had no terms page when they applied</span>],
            [
              "As a customer",
              !more ? <span key="c" className="bone inline" /> : !more.account ? <span key="c" className="muted">Their account was deleted</span> : (
                <a key="c" href={dashboard(`/customers/${more.account.id}`)} target="_blank" rel="noreferrer">
                  {more.account.orders ? `${plural(more.account.orders, "order")}, ${money(more.account.spent, more.account.currency ?? undefined)} since ${day(more.account.since)}` : `No orders, joined ${day(more.account.since)}`}
                </a>
              ),
            ],
          ]}
        />
      </section>

      {more?.earlier?.length > 0 && (
        <section>
          <h3>Their other applications</h3>
          <ul className="history">
            {more!.earlier.map((e: Obj) => (
              <li key={e.id}>
                <span className="grow">
                  {e.shop_name}, {day(e.date)}
                  {e.reason && <span className="muted"> · {e.reason}</span>}
                </span>
                <StatusBadge status={e.status} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}
