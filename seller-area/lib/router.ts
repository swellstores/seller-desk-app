// Screens live after the # of the page's own address, so back, forward, reload and links in emails all work
import { useEffect, useState } from 'preact/hooks';

// The page's own # links (skip to content, cookie settings) aren't screens
export const ours = (hash = location.hash) => hash.startsWith('#/');
export interface Route { path: string; parts: string[]; query: URLSearchParams }
export function read(hash = location.hash): Route {
  const [path = '', query = ''] = (ours(hash) ? hash.slice(2) : '').split('?');
  const clean = path.replace(/\/+$/, '');
  return { path: clean, parts: clean.split('/').filter(Boolean).map((p) => { try { return decodeURIComponent(p); } catch { return p; } }), query: new URLSearchParams(query) };
}
export const to = (path: string, query: Record<string, string | number | null | undefined> = {}) => {
  const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== 1).map(([k, v]) => [k, String(v)])).toString();
  return `#/${path}${q ? `?${q}` : ''}`;
};

// Asked before leaving a screen with unsaved work: resolves whether to go
let guard: (() => Promise<boolean>) | null = null;
export function useGuard(ask: (() => Promise<boolean>) | null) {
  useEffect(() => {
    if (!ask) return;
    guard = ask;
    const leaving = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', leaving);
    return () => { if (guard === ask) guard = null; window.removeEventListener('beforeunload', leaving); };
  }, [ask]);
}
export const free = () => { guard = null; };
export const unsaved = () => guard !== null;

export function go(hash: string, replace = false) {
  if (replace) {
    history.replaceState(history.state, '', hash);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = hash;
}

// Up to where a screen starts, under the storefront's sticky header if it has one. Never down.
export function toStart(el: HTMLElement | null | undefined) {
  if (!el) return;
  const y = el.getBoundingClientRect().top + window.scrollY - 8 - (parseFloat(getComputedStyle(el).getPropertyValue('--header')) || 0);
  if (window.scrollY > y) window.scrollTo(0, Math.max(0, y));
}

// `top`: the element a new screen starts at. Going back returns to where the last screen was left.
export function useRoute(top: () => HTMLElement | null): Route {
  const [route, set] = useState(read);
  useEffect(() => {
    const places = new Map<string, number>();
    let here = location.hash;
    // each entry of the browser's history carries its place, to tell back from forward and to undo either
    let at = Number(history.state?.sellerDesk) || 0;
    const mark = (n: number) => { at = n; history.replaceState({ ...history.state, sellerDesk: n }, ''); };
    mark(at);
    let asking = false;
    let undoing: (() => void) | null = null;
    const changed = async () => {
      if (undoing) { const done = undoing; undoing = null; return done(); }
      const next = location.hash;
      const known = history.state?.sellerDesk as number | undefined;
      // a link of the page around this: the browser has gone there, and the screen keeps its address
      if (next && !ours(next)) { history.replaceState({ ...history.state, sellerDesk: ++at }, '', here || location.pathname + location.search); return; }
      const moved = typeof known === 'number' ? known - at : 1;
      if (next === here) { mark(typeof known === 'number' ? known : at + 1); return; }
      if (typeof known !== 'number') history.replaceState({ ...history.state, sellerDesk: at + 1 }, '');
      if (guard || asking) {
        // back to where the work is, then ask
        if (moved) { const undone = new Promise<void>((done) => { undoing = done; }); history.go(-moved); await undone; }
        if (asking) return;
        asking = true;
        const leave = await guard!();
        asking = false;
        if (!leave) return;
        guard = null;
        if (moved) history.go(moved); else go(next, true);
        return;
      }
      const wasBack = typeof known === 'number' && moved !== 0;
      mark(at + moved);
      const before = read(here).path;
      places.set(here, window.scrollY);
      here = next;
      const r = read(next);
      set(r);
      if (r.path === before) return; // the same screen with another filter stays where it is
      requestAnimationFrame(() => {
        const y = wasBack ? places.get(next) : undefined;
        if (y !== undefined) window.scrollTo(0, y);
        else toStart(top());
      });
    };
    window.addEventListener('hashchange', changed);
    // while a new screen loads, the browser would move the page to keep something else in place, even the footer
    const { style } = document.body;
    const anchor = style.overflowAnchor;
    style.overflowAnchor = 'none';
    return () => { window.removeEventListener('hashchange', changed); style.overflowAnchor = anchor; };
  }, []);
  return route;
}
