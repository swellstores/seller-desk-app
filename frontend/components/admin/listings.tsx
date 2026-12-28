"use client";

import { useState, type ReactNode } from "react";
import { SwellTextarea } from "@swell/swell-ui/react";
import { Icon } from "./icons";
import { A, day, fullTime, money, plural, since, useAddress, useApi, useKeys, type Obj } from "./lib";
import { Photos } from "./photos";
import { Avatar, Badge, Bones, Btn, Empty, Facts, Failure, FormError, Notice, NoMatch, PageHead, Pager, Search, SellerFilter, Tabs, Thumb, useDashboard } from "./ui";
import { QueueView, Steps, useNote, useQueue, type Queue } from "./queue";

const EMPTY: Record<string, [string, string]> = {
  review: ["Nothing to review", "New listings and changes to live ones show up here when your settings ask for a review."],
  sent_back: ["Nothing with sellers", "Listings you send back stay here until the seller sends them in again."],
  live: ["No live listings yet", "Listings show up here once they’re on sale."],
  taken_down: ["Nothing taken down", "Listings you take down stay here. Only you can put them back."],
  all: ["No listings yet", "Sellers add their listings in the seller area of your storefront."],
};

export default function Listings() {
  const { query } = useAddress();
  const list = new URLSearchParams(query);
  list.delete("id");
  const path = `/listings${list.size ? `?${list}` : ""}`;
  const { data, error, busy, retry } = useApi<Obj>(path, { keep: true });
  const rows: Obj[] | undefined = data?.results;
  const queue = useQueue(rows, path, (id) => `/listings/${id}`, "listings", data?.tab === "review");
  const search = query.get("search") ?? "";
  const tab = query.get("tab") ?? data?.tab ?? (search ? "all" : "review");
  return (
    <>
      <PageHead title="Listings">
        <SellerFilter seller={data?.seller} />
      </PageHead>
      <div className="bar">
        <Tabs
          label="Listings"
          value={tab}
          tabs={[{ id: "review", label: "To review", count: data?.counts.review }, { id: "sent_back", label: "Sent back", count: data?.counts.sent_back }, { id: "live", label: "Live" }, { id: "taken_down", label: "Taken down", count: data?.counts.taken_down }, { id: "all", label: "All" }]}
        />
        <Search placeholder="Search by name, SKU or seller" />
      </div>
      {error ? (
        <Failure error={error} retry={retry} />
      ) : !rows ? (
        <div className="panel">
          <Bones tall />
        </div>
      ) : rows.length === 0 && !query.get("id") ? (
        <div className="panel">
          {search ? (
            <NoMatch icon="tag" search={search} all="Search all listings">
              Try the listing’s name, its SKU or the seller.
            </NoMatch>
          ) : (
            <Empty icon="tag" title={EMPTY[tab]?.[0] ?? EMPTY.all![0]}>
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
              {rows.map((p) => (
                <button type="button" key={p.id} className="queue-row" aria-current={p.id === queue.id ? "true" : undefined} onClick={() => queue.open(p.id)}>
                  <Thumb src={p.image} size={44} />
                  <span className="grow">
                    <strong className="clip">{p.name}</strong>
                    <span className="muted clip">{p.seller.name}</span>
                    <span className="queue-tags">
                      {p.waiting ? (
                        <>
                          <Badge>{p.kind === "edit" ? "Change" : "New"}</Badge>
                          <span className="muted small">{since(p.date_submitted)}</span>
                        </>
                      ) : (
                        <ListingBadge p={p} />
                      )}
                    </span>
                  </span>
                </button>
              ))}
              <Pager page={data!.page} pages={data!.pages} count={data!.count} />
            </>
          }
        >
          {queue.id ? <Listing key={queue.id} id={queue.id} queue={queue} /> : <Empty title="Choose a listing" />}
        </QueueView>
      )}
    </>
  );
}

function ListingBadge({ p }: { p: Obj }) {
  if (p.waiting) return <Badge tone="warning">{p.kind === "edit" ? "Change to review" : "New, to review"}</Badge>;
  if (p.status === "hidden") return p.hidden_by === "store" ? <Badge tone="danger">Taken down</Badge> : <Badge>Hidden by the seller</Badge>;
  if (p.sent_back) return <Badge tone="warning">Change sent back</Badge>;
  if (p.status === "changes_requested") return <Badge tone="warning">Sent back</Badge>;
  if (p.status === "live") return p.on_sale ? <Badge tone="success">Live</Badge> : <Badge>Approved, shop not open</Badge>;
  return <Badge>Draft</Badge>;
}

// Put back, a listing is where it was before it was taken down
const BACK: Record<string, string> = {
  live: "is back, and goes on sale when the shop opens", in_review: "is back in your listings to review", changes_requested: "is back with its seller, who still has changes to make", hidden: "is no longer taken down. Its seller has it off sale", draft: "is back with its seller as a draft",
};
const STARTERS = ["The photos need to be sharper and show the whole item.", "Please describe the material, size and condition.", "This belongs in another department.", "We can’t sell this item here."];

function Listing({ id, queue }: { id: string; queue: Queue }) {
  const { data: p, error, retry } = useApi<Obj>(`/listings/${id}`);
  const dashboard = useDashboard();
  const note = useNote(id);
  const [problem, setProblem] = useState("");
  const path = `/listings/${id}`;
  const stay = (errors: Record<string, string>) => setProblem(Object.values(errors)[0]!);
  const approve = () => p && void queue.decide({ path, body: { decision: "approve", stamp: p.stamp }, done: (r) => `${p.name} is ${p.kind === "edit" ? "updated" : r.on_sale ? "on sale" : "approved"}`, failed: stay });
  const send = (decision: string, done: string | ((answer: Obj) => string)) => () => p && void queue.decide({ path, body: { decision, note: note.text }, done, failed: stay });
  const canHide = p && p.status !== "draft" && p.hidden_by !== "store";
  useKeys(
    p && !note.asking
      ? { ...(p.waiting ? { a: approve, s: () => note.setAsking("changes") } : {}), ...(canHide ? { h: () => note.setAsking("hide") } : {}) }
      : {},
  );
  if (error) return <Failure error={error} retry={retry} />;
  if (!p) return <Bones rows={5} tall />;
  const versions: Obj[] = p.variant_rows ?? [];
  return (
    <article className="sheet-page">
      <header className="open-head">
        <div className="open-title">
          <div className="grow">
            <h2>{p.name}</h2>
            <p className="muted open-meta">
              <ListingBadge p={p} />
              <A href={`/sellers/${p.seller.id}`}>{p.seller.name}</A>
              <span>{p.seller.live ? plural(p.seller.live, "live listing") : "their first listing"}</span>
              {p.waiting && p.date_submitted && <span>sent {since(p.date_submitted)} ago</span>}
            </p>
          </div>
          <Steps queue={queue} />
        </div>
        <div className="decide">
          {note.asking ? (
            <form
              onSubmit={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if (e.key === "Escape") note.setAsking(null);
              }}
            >
              <SwellTextarea
                autoFocus
                label={note.asking === "changes" ? "What should the seller change? They get this by email" : "Why are you taking it down? The seller gets this by email"}
                optional={note.asking === "hide" ? "Optional" : undefined}
                rows={3}
                maxlength={2000}
                value={note.text}
                onInput={(e) => note.setText(e.currentTarget.value)}
              />
              {note.asking === "changes" && (
                <div className="starters">
                  {STARTERS.map((t) => (
                    <button type="button" key={t} onClick={() => note.setText(note.text.trim() ? `${note.text.trim()}\n${t}` : t)}>
                      {t}
                    </button>
                  ))}
                </div>
              )}
              <FormError>{problem}</FormError>
              <div className="row">
                {note.asking === "changes" ? (
                  <Btn kind="primary" disabled={!note.text.trim()} onClick={send("changes", `${p.name} is sent back to ${p.seller.name}`)}>
                    Send back
                  </Btn>
                ) : (
                  <Btn kind="danger" onClick={send("hide", `${p.name} is taken down`)}>
                    Take it down
                  </Btn>
                )}
                <Btn kind="plain" onClick={() => note.setAsking(null)}>
                  Cancel
                </Btn>
              </div>
            </form>
          ) : (
            <>
              <FormError>{problem}</FormError>
              <div className="row">
                {p.waiting && (
                  <>
                    <Btn kind="primary" onClick={approve} keyHint="A">
                      {p.kind === "edit" ? "Approve the change" : "Approve"}
                    </Btn>
                    <Btn onClick={() => note.setAsking("changes")} keyHint="S">
                      Send back…
                    </Btn>
                  </>
                )}
                {canHide && (
                  <Btn kind={p.waiting ? "plain" : undefined} onClick={() => note.setAsking("hide")} keyHint="H">
                    Take down…
                  </Btn>
                )}
                {p.hidden_by === "store" && (
                  <Btn kind="primary" onClick={send("show", (r) => `${p.name} ${r.on_sale ? "is back on sale" : BACK[r.status] ?? "is no longer taken down"}`)}>
                    Put it back
                  </Btn>
                )}
                <Btn kind="plain" href={dashboard(`/products/${p.id}`)} blank>
                  Product
                </Btn>
              </div>
            </>
          )}
        </div>
      </header>

      {!p.waiting && p.note && (
        <Notice tone={p.hidden_by === "store" ? "danger" : "warning"} icon="back" title={p.hidden_by === "store" ? "You took this down" : "You asked for changes"}>
          {p.note}
        </Notice>
      )}
      {p.waiting && !p.seller.open && (
        <Notice icon="store" title={`${p.seller.name} isn’t open yet`}>
          {p.seller.stripe ? "The listing goes on sale when the shop opens." : "The listing goes on sale once they’ve finished with Stripe."}
        </Notice>
      )}

      {p.changes ? <Changes p={p} /> : null}
      {p.changes ? (
        <details className="whole">
          <summary>The whole listing with these changes</summary>
          <Whole p={p} versions={versions} />
        </details>
      ) : (
        <Whole p={p} versions={versions} />
      )}

      {p.history.length > 0 && (
        <section>
          <h3>Reviews so far</h3>
          <ul className="history">
            {p.history.map((h: Obj) => (
              <li key={h.id}>
                <span className="grow">
                  <strong>{({ approve: "Approved", changes: "Sent back", hide: "Taken down", show: "Put back" } as Record<string, string>)[h.decision] ?? h.decision}</strong>
                  <span className="muted">{h.you ? " by you" : h.someone ? " by your team" : " automatically"}</span>
                  {h.note && <span className="history-note">{h.note}</span>}
                </span>
                <span className="muted small" title={fullTime(h.date)}>
                  {day(h.date)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  );
}

const price = (p: Obj, v?: Obj) => {
  const n = v ? v.price ?? p.price : p.price;
  return n === null || n === undefined ? "No price" : money(n, p.currency ?? undefined);
};

function Whole({ p, versions }: { p: Obj; versions: Obj[] }) {
  const prices = versions.filter((v) => v.active !== false).map((v) => Number(v.price ?? p.price ?? 0));
  const [low, high] = [Math.min(...prices), Math.max(...prices)];
  const facts: [ReactNode, ReactNode][] = [
    ...(prices.length ? [["Price", low === high ? money(low, p.currency ?? undefined) : `${money(low, p.currency ?? undefined)} to ${money(high, p.currency ?? undefined)}`] as [ReactNode, ReactNode], ["Versions", String(prices.length)] as [ReactNode, ReactNode]] : versions.length ? [] : [["Price", p.sale_price ? <span key="p">{money(p.sale_price, p.currency ?? undefined)} <s className="muted">{price(p)}</s></span> : price(p)] as [ReactNode, ReactNode]]),
    ["Department", p.department ?? <span key="d" className="muted">None chosen</span>],
    ...(versions.length ? [] : [["Stock", p.stock === null ? "Not counted" : String(p.stock)] as [ReactNode, ReactNode], ["SKU", p.sku ?? <span key="s" className="muted">None</span>] as [ReactNode, ReactNode]]),
    ...(p.weight ? [["Weight", `${p.weight}, in your store’s unit`] as [ReactNode, ReactNode]] : []),
  ];
  return (
    <div className="whole-body">
      <div className="listing-top">
        <Photos photos={p.images} big />
        <Facts rows={facts} />
      </div>
      {versions.length > 0 && <Versions p={p} rows={versions} />}
      <section>
        <h3>Description</h3>
        <p className="prose">{p.description || <span className="muted">No description.</span>}</p>
      </section>
    </div>
  );
}

const SHOWN = 12;
function Versions({ p, rows, title = "Versions" }: { p: Obj; rows: Obj[]; title?: string }) {
  const [all, setAll] = useState(false);
  return (
    <section>
      <h3>{title}</h3>
      <table className="mini">
        <thead>
          <tr>
            <th>{(p.options ?? []).map((o: Obj) => o.name).join(" / ") || "Version"}</th>
            <th className="num">Price</th>
            <th className="num">Stock</th>
            <th>SKU</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, all ? undefined : SHOWN).map((v) => (
            <tr key={v.key ?? v.name} className={v.active === false ? "off" : undefined}>
              <td>
                {v.name ?? v.values.join(" / ")}
                {v.active === false && <span className="muted"> (not sold)</span>}
              </td>
              <td className="num">{price(p, v)}</td>
              <td className="num">{v.stock ?? "–"}</td>
              <td className="muted">{v.sku || "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > SHOWN && !all && (
        <Btn small kind="plain" onClick={() => setAll(true)}>
          Show all {rows.length}
        </Btn>
      )}
    </section>
  );
}

// ---- what a change to a live listing changes ----

// Only the words are marked, not the line breaks around them
const Diff = ({ pieces }: { pieces: Obj[] }) => (
  <>
    {pieces.map((x, i) => {
      if (x.type === "same") return <span key={i}>{x.text}</span>;
      const [, before, words, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(x.text)!;
      const Mark = x.type === "gone" ? "del" : "ins";
      return (
        <span key={i}>
          {before}
          {words && <Mark>{words}</Mark>}
          {after}
        </span>
      );
    })}
  </>
);

// A long text is shown around its changes; the rest folds away
function fold(pieces: Obj[]): Obj[] {
  return pieces.map((x, i) => {
    if (x.type !== "same" || x.text.length < 260) return x;
    const [first, last] = [i === 0, i === pieces.length - 1];
    const head = first ? "" : x.text.slice(0, 100).replace(/\s\S*$/, "");
    const tail = last ? "" : x.text.slice(-100).replace(/^\S*\s/, "");
    return { ...x, text: `${head}${head ? " " : ""}[…]${tail ? " " : ""}${tail}` };
  });
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="change-block">
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function Changes({ p }: { p: Obj }) {
  const c = p.changes as Obj;
  const [unfolded, setUnfolded] = useState(false);
  if (!Object.keys(c).length) return <Notice icon="check" title="Nothing shoppers see has changed">This change only touched things like stock.</Notice>;
  const images = c.images as Obj | undefined;
  const folded = c.description ? fold(c.description) : [];
  const isNew = (i: Obj) => images!.added.some((x: Obj) => x.id === i.id);
  return (
    <div className="changes">
      <h3 className="changes-title">What changes on the live listing</h3>
      {c.name && (
        <Block title="Name">
          <p className="prose big">
            <Diff pieces={c.name} />
          </p>
        </Block>
      )}
      {images && (
        <Block title="Photos">
          {images.first && images.before[0] && images.after[0] ? (
            <div className="versus">
              <figure>
                <Photos photos={[images.before[0]]} />
                <figcaption>First photo now</figcaption>
              </figure>
              <Icon name="right" />
              <figure>
                <Photos photos={[images.after[0]]} />
                <figcaption>First photo after</figcaption>
              </figure>
            </div>
          ) : null}
          <p className="muted small">
            {[images.added.length && `${images.added.length} added`, images.removed.length && `${images.removed.length} removed`, images.moved && "order changed", images.captions.length && `${plural(images.captions.length, "caption")} changed`].filter(Boolean).join(", ")}
          </p>
          <Photos photos={images.after} mark={(x) => isNew(x) && <span className="mark new">New</span>} />
          {images.removed.length > 0 && (
            <div className="removed">
              <span className="muted small">Removed</span>
              <Photos photos={images.removed} />
            </div>
          )}
          {images.captions.map((i: Obj) => (
            <p key={i.id} className="caption-change">
              <img src={i.url} alt="" width={28} height={28} />
              <span>
                {i.before ? <del>{i.before}</del> : <span className="muted">No caption</span>} <Icon name="right" size={14} /> {i.caption ? <ins>{i.caption}</ins> : <span className="muted">No caption</span>}
              </span>
            </p>
          ))}
        </Block>
      )}
      {c.description && (
        <Block title="Description">
          <p className="prose">
            <Diff pieces={unfolded ? c.description : folded} />
          </p>
          {!unfolded && folded.some((x, i) => x.text !== c.description[i].text) && (
            <Btn small kind="plain" onClick={() => setUnfolded(true)}>
              Show all of it
            </Btn>
          )}
        </Block>
      )}
      {c.department && (
        <Block title="Department">
          <p className="was-now">
            <del>{c.department.before ?? "None"}</del>
            <Icon name="right" size={16} />
            <ins>{c.department.after ?? "None"}</ins>
          </p>
        </Block>
      )}
      {c.options && (
        <Block title="Options">
          {c.options.map((o: Obj) => (
            <p key={o.name} className="option-change">
              <strong>
                {o.name}
                {o.state === "new" ? " (new)" : o.state === "gone" ? " (removed)" : ""}
              </strong>
              {o.kept.map((v: string) => <span key={v} className="value">{v}</span>)}
              {o.added.map((v: string) => <ins key={v} className="value">{v}</ins>)}
              {o.removed.map((v: string) => <del key={v} className="value">{v}</del>)}
            </p>
          ))}
        </Block>
      )}
      {c.versions?.added.length > 0 && <Versions p={p} rows={c.versions.added} title={plural(c.versions.added.length, "new version")} />}
      {c.versions?.removed.length > 0 && (
        <Block title={plural(c.versions.removed.length, "version goes", "versions go")}>
          <p>{c.versions.removed.map((v: Obj) => `${v.name || "The single version"} at ${money(v.price, p.currency ?? undefined)}${v.stock ? `, ${v.stock} in stock` : ""}`).join("; ")}</p>
        </Block>
      )}
      {c.weight && (
        <Block title="Weight, in your store’s unit">
          <p className="was-now">
            <del>{c.weight.before ?? "Not set"}</del>
            <Icon name="right" size={16} />
            <ins>{c.weight.after ?? "Not set"}</ins>
          </p>
        </Block>
      )}
    </div>
  );
}
