"use client";

import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Icon } from "./icons";
import { go, patch, post, prefetch, refresh, useAddress, useKeys, withQuery, type Obj } from "./lib";
import { useToast } from "./ui";

// A list worked through one by one: the list on the left, the one that's open on the right, and the next one opening by
// itself after a decision. On a phone the list and the open one take turns.

const WIDE = "(min-width: 900px)";
const useWide = () =>
  useSyncExternalStore(
    (l) => {
      const m = window.matchMedia(WIDE);
      m.addEventListener("change", l);
      return () => m.removeEventListener("change", l);
    },
    () => window.matchMedia(WIDE).matches,
    () => true,
  );

export interface Queue {
  id: string | null; // the one that's open
  at: number; // its place in the list, -1 when it isn't on this page of it
  length: number;
  open: (id: string | null) => void;
  step: (by: number) => void;
  // Sends a decision, and shows the next one while it's on its way
  decide: (send: { path: string; body: Obj; done: string | ((answer: Obj) => string); failed?: (errors: Record<string, string>) => void }) => Promise<boolean>;
}

export function useQueue(rows: Obj[] | undefined, listPath: string, detail: (id: string) => string, count: "listings" | "applications", waiting: boolean): Queue {
  const { query } = useAddress();
  const toast = useToast();
  const wide = useWide();
  const asked = query.get("id");
  const id = asked ?? (wide ? rows?.[0]?.id ?? null : null);
  const at = rows ? rows.findIndex((r) => r.id === id) : -1;
  const open = (next: string | null) => go(withQuery(new URLSearchParams(window.location.search), { id: next, page: query.get("page") }), { replace: wide || next === null });
  const near = [rows?.[at + 1]?.id, rows?.[at - 1]?.id].filter(Boolean).join();
  useEffect(() => {
    // the next one is read before it's needed
    if (at < 0) return;
    for (const n of near.split(",")) if (n) prefetch(detail(n));
  }, [near]); // eslint-disable-line react-hooks/exhaustive-deps
  const step = (by: number) => {
    const next = rows?.[at + by];
    if (next) open(next.id);
  };
  const decide: Queue["decide"] = async ({ path, body, done, failed }) => {
    const decided = id;
    const next = rows?.[at + 1]?.id ?? rows?.[at - 1]?.id ?? null;
    const undo = [
      patch<Obj>(listPath, (d) => ({ ...d, count: Math.max(0, d.count - 1), results: d.results.filter((r: Obj) => r.id !== decided) })),
      ...(waiting ? [patch<Obj>("/session", (s) => ({ ...s, counts: { ...s.counts, [count]: Math.max(0, s.counts[count] - 1) } }))] : []),
    ];
    open(next);
    window.scrollTo(0, 0);
    try {
      const answer = await post<Obj>(path, body);
      if (!answer.errors) {
        toast(typeof done === "string" ? done : done(answer));
        refresh([detail(String(decided))]);
        return true;
      }
      undo.forEach((u) => u());
      refresh([detail(String(decided))]);
      open(decided);
      if (failed) failed(answer.errors);
      else toast(Object.values(answer.errors)[0]!, true);
    } catch (err) {
      undo.forEach((u) => u());
      open(decided);
      toast((err as Error).message, true);
    }
    return false;
  };
  return { id, at, length: rows?.length ?? 0, open, step, decide };
}

export function QueueView({ queue, list, children, busy }: { queue: Queue; list: ReactNode; children: ReactNode; busy?: boolean }) {
  const side = useRef<HTMLDivElement>(null);
  useKeys({ j: () => queue.step(1), ArrowRight: () => queue.step(1), k: () => queue.step(-1), ArrowLeft: () => queue.step(-1) });
  useEffect(() => {
    // the list's own scroll follows the one that's open
    const box = side.current;
    const row = box?.querySelector<HTMLElement>('[aria-current="true"]');
    if (!box || !row) return;
    const top = row.offsetTop - box.offsetTop;
    if (top < box.scrollTop) box.scrollTop = top - 8;
    else if (top + row.offsetHeight > box.scrollTop + box.clientHeight) box.scrollTop = top + row.offsetHeight - box.clientHeight + 8;
  }, [queue.id]);
  const asked = useAddress().query.get("id");
  return (
    <div className={asked ? "queue one" : "queue"}>
      <div className="queue-list" ref={side} aria-busy={busy}>
        {list}
      </div>
      <div className="queue-open">
        <button className="queue-back" type="button" onClick={() => queue.open(null)}>
          <Icon name="left" size={16} />
          Back to the list
        </button>
        {children}
      </div>
    </div>
  );
}

export function Steps({ queue }: { queue: Queue }) {
  if (queue.at < 0 || queue.length < 2) return null;
  return (
    <span className="queue-steps">
      <span className="muted small num">
        {queue.at + 1} of {queue.length}
      </span>
      <button type="button" className="icon-button" onClick={() => queue.step(-1)} disabled={queue.at === 0} title="Previous (← or K)" aria-label="Previous">
        <Icon name="left" />
      </button>
      <button type="button" className="icon-button" onClick={() => queue.step(1)} disabled={queue.at === queue.length - 1} title="Next (→ or J)" aria-label="Next">
        <Icon name="right" />
      </button>
    </span>
  );
}

// A note written in place, with words to start from
export function useNote(open: string | null) {
  const [text, setText] = useState("");
  const [asking, setAsking] = useState<string | null>(null);
  useEffect(() => {
    setText("");
    setAsking(null);
  }, [open]);
  return { text, setText, asking, setAsking };
}
