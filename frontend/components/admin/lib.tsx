"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";

// ---- the store's answers, kept while the page is open ----
//
// Moving back to a list, or on to the next listing, shows what's already known at once and asks again behind it.

export type Obj = Record<string, any>;
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

// `data` is the store's last answer with the decisions it doesn't know about yet
interface Entry { answer?: unknown; data?: unknown; at: number; asking?: Promise<unknown>; error?: ApiError }
const cache = new Map<string, Entry>();
interface Change { apply: (data: unknown) => unknown; settled: boolean }
const waiting = new Map<string, Change[]>();
const withChanges = (path: string, answer: unknown) => (answer === undefined ? undefined : (waiting.get(path) ?? []).reduce<unknown>((data, c) => c.apply(data), answer));
const listeners = new Set<() => void>();
const FRESH_MS = 4_000;
const MAX_KEPT = 200;
let version = 0;
const changed = () => {
  version++;
  listeners.forEach((l) => l());
};

async function send<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    // the first answers are asked for by the page itself, before this code has loaded (app/[[...path]]/page.tsx)
    const early = (window as { __early?: Record<string, Promise<Response>> }).__early;
    const ready = body === undefined ? early?.[path] : undefined;
    if (ready) delete early![path];
    res = await (ready ?? fetch(`/app-api/admin${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "same-origin",
      // a decision still arrives when its page is closed right after
      keepalive: body !== undefined,
    }));
  } catch {
    throw new ApiError("We couldn’t reach Swell. Check your connection and try again.", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as { error?: string }).error || "Something went wrong. Please try again.", res.status);
  return data as T;
}

export function fetchPath(path: string, force = false): Promise<unknown> {
  const e = cache.get(path) ?? { at: 0 };
  if (e.asking) return e.asking;
  if (!force && e.data !== undefined && Date.now() - e.at < FRESH_MS) return Promise.resolve(e.data);
  // decisions the store had taken in before this was asked: its answer has them
  const known = new Set((waiting.get(path) ?? []).filter((c) => c.settled));
  const asking: Promise<unknown> = send(path).then(
    (data) => {
      // a write since then has made this answer old: the newer request is the one that counts
      if (cache.get(path)?.asking !== asking) return data;
      cache.delete(path);
      if (known.size) waiting.set(path, waiting.get(path)!.filter((c) => !known.has(c)));
      cache.set(path, { answer: data, data: withChanges(path, data), at: Date.now() });
      if (cache.size > MAX_KEPT) cache.delete(cache.keys().next().value as string);
      changed();
      return data;
    },
    (error: ApiError) => {
      if (cache.get(path)?.asking === asking) {
        cache.set(path, { ...e, asking: undefined, error });
        changed();
      }
      throw error;
    },
  );
  asking.catch(() => {});
  cache.set(path, { ...e, asking, error: undefined });
  return asking;
}

export const prefetch = (path: string) => void fetchPath(path);

// Everything on screen is asked for again; everything else the next time it's shown. `drop` forgets answers at once.
let round = 0;
export function refresh(drop: string[] = []) {
  for (const [path, e] of cache) {
    if (drop.some((d) => path === d || path.startsWith(d))) cache.delete(path);
    else cache.set(path, { answer: e.answer, data: e.data, at: 0 });
  }
  round++;
  changed();
}

// Shows a change before the store has answered, and keeps showing it over older answers that arrive in the meantime.
// `settle` once the store has it, so the next answer replaces it; `undo` when the store refused it.
export function patch<T>(path: string, change: (data: T) => T): { settle: () => void; undo: () => void } {
  const c: Change = { apply: change as Change["apply"], settled: false };
  const show = (changes: Change[]) => {
    waiting.set(path, changes);
    const e = cache.get(path);
    if (e) cache.set(path, { ...e, data: withChanges(path, e.answer) });
    changed();
  };
  show([...(waiting.get(path) ?? []), c]);
  return {
    settle: () => void (c.settled = true),
    undo: () => show((waiting.get(path) ?? []).filter((x) => x !== c)),
  };
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

// `keep`: while another page of a list loads, the last one stays (busy) instead of an empty frame
export function useApi<T>(path: string | null, { keep = false }: { keep?: boolean } = {}): { data: T | null; error: ApiError | null; busy: boolean; retry: () => void } {
  useSyncExternalStore(subscribe, () => version, () => 0);
  const asked = round;
  useEffect(() => {
    if (path) prefetch(path);
  }, [path, asked]);
  const last = useRef<{ data: T; path: string } | null>(null);
  const e = path ? cache.get(path) : undefined;
  if (path && e?.data !== undefined) last.current = { data: e.data as T, path };
  const own = path !== null && e?.data !== undefined;
  const data = own ? (e!.data as T) : keep && path && !e?.error ? last.current?.data ?? null : null;
  return { data, error: own ? null : e?.error ?? null, busy: !own && Boolean(path) && !e?.error, retry: useCallback(() => path && void fetchPath(path, true).catch(() => {}), [path]) };
}

export type Failed = { errors: Record<string, string> };
// A write. Rejects when it couldn't be sent; a refusal comes back as `errors`, by field (`_form` for the whole).
export const post = <T,>(path: string, body: Obj) => send<Partial<Failed> & T>(path, body);

// ---- addresses ----
//
// Every page of the app is this one page: moving between them changes the address without loading anything but data.

const moved = new Set<() => void>();
const onMove = (l: () => void) => {
  moved.add(l);
  window.addEventListener("popstate", l);
  return () => {
    moved.delete(l);
    window.removeEventListener("popstate", l);
  };
};
export function go(href: string, { replace = false }: { replace?: boolean } = {}) {
  const url = new URL(href, window.location.href);
  const same = url.pathname === window.location.pathname;
  window.history[replace ? "replaceState" : "pushState"](null, "", url);
  moved.forEach((l) => l());
  if (!same) window.scrollTo(0, 0);
}
export function useAddress(): { path: string; query: URLSearchParams } {
  const href = useSyncExternalStore(onMove, () => `${window.location.pathname}${window.location.search}`, () => "/");
  const [path = "/", search = ""] = href.split("?");
  return { path, query: new URLSearchParams(search) };
}
// The address with some of its query changed. Another tab, search or page starts at its first page and its own first row.
export function withQuery(query: URLSearchParams, changes: Record<string, string | number | null | undefined>): string {
  const next = new URLSearchParams(query);
  if (!("page" in changes)) next.delete("page");
  if (!("id" in changes)) next.delete("id");
  for (const [k, v] of Object.entries(changes)) {
    if (v === null || v === undefined || v === "") next.delete(k);
    else next.set(k, String(v));
  }
  const s = next.toString();
  return s ? `?${s}` : "?";
}

// What a page asks for first, so it's on its way when the pointer reaches the link
export function apiPathOf(href: string): string | null {
  const url = new URL(href, window.location.href);
  const [section, id] = url.pathname.split("/").filter(Boolean);
  if (!section) return "/overview";
  return id ? `/${section}/${id}` : `/${section}${url.search}`;
}

export function A({ href, onClick, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const warm = () => {
    const path = apiPathOf(href);
    if (path) prefetch(path);
  };
  return (
    <a
      {...props}
      href={href}
      onPointerEnter={warm}
      onFocus={warm}
      onClick={(e: MouseEvent<HTMLAnchorElement>) => {
        onClick?.(e);
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        go(href);
      }}
    />
  );
}

// ---- words ----

const moneyFormats = new Map<string, Intl.NumberFormat>();
export function money(amount: unknown, currency = "USD", { short = false }: { short?: boolean } = {}): string {
  const n = Number(amount) || 0;
  const whole = short && Math.abs(n) >= 1000;
  const key = `${currency}:${whole}`;
  if (!moneyFormats.has(key)) moneyFormats.set(key, new Intl.NumberFormat(undefined, { style: "currency", currency, ...(whole ? { maximumFractionDigits: 0 } : {}) }));
  return moneyFormats.get(key)!.format(n);
}
export const amounts = (list: { currency: string; amount: number }[]): string => list.map((a) => money(a.amount, a.currency)).join(" + ");
export const digitsOf = (currency: string) => new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;

const count = new Intl.NumberFormat();
export const plural = (n: number, one: string, many = `${one}s`) => `${count.format(n)} ${n === 1 ? one : many}`;
export const listed = (words: string[]): string => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`);

const short = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });
const long = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
export function day(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return (d.getFullYear() === new Date().getFullYear() ? short : long).format(d);
}
export const fullTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "");

const DAY = 86_400_000;
// How long something has waited: "2 days", "5 hours"
export function since(iso: string | null | undefined): string {
  if (!iso) return "";
  const ms = Math.max(0, Date.now() - Date.parse(iso));
  if (ms < 3_600_000) return ms < 120_000 ? "a moment" : `${Math.floor(ms / 60_000)} minutes`;
  if (ms < DAY) return plural(Math.floor(ms / 3_600_000), "hour");
  return plural(Math.floor(ms / DAY), "day");
}
// A deadline from today: "today", "tomorrow", "in 5 days", "3 days ago"
export function until(iso: string | null | undefined): string {
  if (!iso) return "";
  const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((midnight(new Date(iso)) - midnight(new Date())) / DAY);
  return days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : days > 0 ? `in ${days} days` : `${-days} days ago`;
}

// A ship-by day ends at 23:59 UTC, so it's read as a date there: the same day for everyone who looks
export function shipDay(iso: string): string {
  const d = new Date(iso);
  return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).toISOString();
}

// ---- small helpers ----

export function useDebounced(value: string, ms: number): string {
  const [v, set] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => set(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

// Single-key shortcuts, off while someone types, holds another key down, or has a dialog open
export function useKeys(keys: Record<string, () => void>) {
  const latest = useRef(keys);
  latest.current = keys;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat && !["j", "k", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
      const target = e.composedPath()[0] as HTMLElement | undefined;
      if (target?.closest?.("input, textarea, select, [contenteditable], [role=combobox], [role=listbox]") || document.querySelector("dialog[open]")) return;
      const run = latest.current[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (!run) return;
      e.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
