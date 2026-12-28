// Talks to the app through the storefront's proxy. What was read is kept, so a screen seen before shows at once and
// then catches up; hovering a link reads it ahead.
import { useEffect, useReducer } from 'preact/hooks';
import type { Errors } from '../types';

export class Problem extends Error {
  // `lost`: no answer came, so what was asked may have been done all the same
  constructor(message: string, public kind: 'offline' | 'signed_out' | 'gone' | 'busy' | 'failed', public lost = false) { super(message); }
}
let base = '';
let signedOut = () => {};
export function connect(proxy: string, onSignedOut: () => void) {
  base = `${proxy}/seller/`;
  signedOut = onSignedOut;
}

async function request(path: string, init: RequestInit = {}, ms = 25_000, as: 'json' | 'text' = 'json'): Promise<any> {
  let response: Response;
  try {
    response = await fetch(base + path, { credentials: 'same-origin', ...init, headers: { accept: 'application/json', ...init.headers }, signal: AbortSignal.timeout(ms) });
  } catch (err) {
    throw (err as Error).name === 'TimeoutError' ? new Problem('This is taking too long. Try again.', 'failed', true) : new Problem('You’re offline, or the store can’t be reached.', 'offline', true);
  }
  const body = await (response.ok && as === 'text' ? response.text() : response.json()).catch(() => null);
  if (response.ok && body !== null) return body;
  if (response.status === 401) {
    signedOut();
    throw new Problem('You’ve been signed out.', 'signed_out');
  }
  // the proxy's own refusals aren't words for people
  const said = typeof body?.error === 'string' && response.status !== 403 ? body.error : null;
  throw new Problem(said ?? 'Something went wrong. Try again.', response.status === 404 ? 'gone' : response.status === 429 ? 'busy' : 'failed', response.status >= 500);
}

// ---- reading ----

interface Entry { data?: any; error?: Problem; at: number; work?: Promise<unknown>; heard: Set<() => void> }
const entries = new Map<string, Entry>();
const entry = (key: string): Entry => {
  let e = entries.get(key);
  if (!e) entries.set(key, (e = { at: 0, heard: new Set() }));
  return e;
};
const tell = (e: Entry) => e.heard.forEach((f) => f());

export function load(key: string): Promise<unknown> {
  const e = entry(key);
  if (e.work) return e.work;
  // only the latest question's answer counts: what was asked before a change is older than it
  const work: Promise<unknown> = request(key).then((data) => { if (e.work === work) Object.assign(e, { data, error: undefined, at: Date.now() }); }, (error) => { if (e.work === work) e.error = error; }).finally(() => {
    if (e.work === work) e.work = undefined;
    tell(e);
  });
  e.work = work;
  return work;
}
const FRESH = 4000;
export const readAhead = (key: string) => { if (Date.now() - entry(key).at > 30_000) void load(key); };
// once the pointer rests on a link, not for each one it crosses
let resting = 0;
export const readSoon = (key: string) => { clearTimeout(resting); resting = window.setTimeout(readAhead, 60, key); };

// Changes what's shown before (or instead of) asking again. A read already on its way is older than this, so it's dropped.
export function put<T>(key: string, change: T | ((was: T) => T)) {
  const e = entry(key);
  const next = typeof change === 'function' ? (e.data === undefined ? undefined : (change as (was: T) => T)(e.data)) : change;
  if (next === undefined) return;
  Object.assign(e, { data: next, at: Date.now(), error: undefined, work: undefined });
  tell(e);
}
// Someone else has signed in: nothing that was read is theirs
export const forget = () => entries.forEach((e, key) => { if (key !== 'me') Object.assign(e, { data: undefined, error: undefined, at: 0, work: undefined }); });
export const peek = <T>(key: string): T | undefined => entries.get(key)?.data;
export const keysOf = (prefix: string) => [...entries.keys()].filter((k) => k === prefix || k.startsWith(`${prefix}?`) || k.startsWith(`${prefix}/`));
// Something these show has changed: what's on screen is read again, the rest when it's next shown
export function stale(...prefixes: string[]) {
  for (const p of prefixes) for (const k of keysOf(p)) {
    const e = entry(k);
    e.at = 0;
    e.work = undefined;
    if (e.heard.size) void load(k);
  }
}

export interface Read<T> { data: T | undefined; error: Problem | undefined; again: () => void; busy: boolean }
export function useRead<T>(key: string | null): Read<T> {
  const [, draw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (key === null) return;
    const e = entry(key);
    const heard = () => draw(0);
    e.heard.add(heard);
    if (Date.now() - e.at > FRESH) void load(key);
    const back = () => { if (document.visibilityState === 'visible' && Date.now() - e.at > 20_000) void load(key); };
    document.addEventListener('visibilitychange', back);
    return () => { e.heard.delete(heard); document.removeEventListener('visibilitychange', back); };
  }, [key]);
  const e = key === null ? null : entry(key);
  return { data: e?.data, error: e?.data === undefined || e?.error?.kind === 'gone' ? e?.error : undefined, busy: Boolean(e?.work), again: () => { if (e && key) { e.error = undefined; draw(0); void load(key); } } };
}

// ---- writing ----

export type Sent<T> = (T & { errors?: undefined }) | { errors: Errors; lost?: boolean; busy?: boolean };
export const FORM = '_form';
// A refusal comes back as errors, by field; so does anything that went wrong, as the whole form's
export async function send<T>(path: string, body: unknown = {}, ms?: number): Promise<Sent<T>> {
  try {
    return await request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, ms);
  } catch (err) {
    const p = err as Problem;
    return { errors: { [FORM]: p.message }, lost: p.lost, busy: p.kind === 'busy' };
  }
}
export const readFile = (path: string): Promise<string> => request(path, {}, 60_000, 'text');
export const sendPicture = (blob: Blob, width: number, height: number) => request(`image?w=${width}&h=${height}`, { method: 'POST', headers: { 'content-type': blob.type }, body: blob }, 60_000);
