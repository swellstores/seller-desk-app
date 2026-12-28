// The seller area's own controls, in the storefront's colors and fonts
import type { ComponentChildren, JSX } from 'preact';
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { createContext, toChildArray } from 'preact';
import { useContext } from 'preact/hooks';
import { Icon, type IconName } from './icons';
import { FORM, type Problem } from '../lib/api';
import { go } from '../lib/router';
import type { Errors } from '../types';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ---- buttons ----

type ButtonProps = Omit<JSX.HTMLAttributes<HTMLButtonElement>, 'icon'> & { kind?: 'main' | 'line' | 'plain' | 'danger'; small?: boolean; busy?: boolean; icon?: IconName; href?: string; target?: string; disabled?: boolean; type?: 'button' | 'submit'; label?: string; form?: string; download?: string };
export function Button({ kind = 'line', small, busy, disabled, icon, href, children, label, class: extra, ...rest }: ButtonProps) {
  const only = icon && !toChildArray(children).length;
  const inside = <>{icon ? <Icon name={icon} size={small ? 18 : 20} /> : null}{only ? null : <span>{children}</span>}{busy ? <span class="spin" aria-hidden="true" /> : null}</>;
  const c = cx('btn', kind, small && 'small', only && 'only', busy && 'busy', extra as string);
  if (href) return <a {...(rest as object)} href={href} class={c} aria-label={label} title={only ? label : undefined} rel={rest.target === '_blank' ? 'noopener' : undefined}>{inside}</a>;
  // Off is said, not `disabled`: a button that turns itself off keeps the focus. Stopping the click stops a form's Enter as well.
  const off = busy || disabled;
  return <button type="button" {...rest} class={c} aria-label={label} title={only ? label : undefined} aria-busy={busy || undefined} aria-disabled={off || undefined} onClick={off ? (e) => e.preventDefault() : rest.onClick}>{inside}</button>;
}

// ---- fields ----

interface FieldProps { label: ComponentChildren; hint?: ComponentChildren; error?: string; optional?: boolean; hideLabel?: boolean; class?: string; children: (a: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ComponentChildren }
export function Field({ label, hint, error, optional, hideLabel, children, class: c }: FieldProps) {
  const id = useId();
  const said = [error && `${id}e`, hint && `${id}h`].filter(Boolean).join(' ') || undefined;
  return (
    <div class={cx('field', error && 'bad', c)}>
      <label for={id} class={hideLabel ? 'sr' : undefined}>{label}{optional ? <span class="opt"> Optional</span> : null}</label>
      {children({ id, 'aria-describedby': said, 'aria-invalid': error ? true : undefined })}
      {error ? <p class="err" id={`${id}e`}>{error}</p> : null}
      {hint ? <p class="hint" id={`${id}h`}>{hint}</p> : null}
    </div>
  );
}

type InputProps = Omit<JSX.HTMLAttributes<HTMLInputElement>, 'onInput' | 'prefix'> & { value: string; onValue: (v: string) => void; prefix?: string; suffix?: string; type?: string; placeholder?: string; inputMode?: string; autoComplete?: string; maxLength?: number; disabled?: boolean; min?: string; max?: string; name?: string; focusRef?: (el: HTMLInputElement | null) => void };
export function Input({ value, onValue, prefix, suffix, class: c, focusRef, ...rest }: InputProps) {
  return (
    <span class={cx('input', c as string)}>
      {prefix ? <span class="fix" aria-hidden="true">{prefix}</span> : null}
      <input type="text" {...(rest as object)} ref={focusRef} value={value} onInput={(e) => onValue(e.currentTarget.value)} />
      {suffix ? <span class="fix" aria-hidden="true">{suffix}</span> : null}
    </span>
  );
}
export const Money = (p: Omit<InputProps, 'inputMode'>) => <Input inputMode="decimal" autoComplete="off" {...p} />;

// Grows with what's typed
export function Textarea({ value, onValue, rows = 3, ...rest }: Omit<JSX.HTMLAttributes<HTMLTextAreaElement>, 'onInput'> & { value: string; onValue: (v: string) => void; rows?: number; maxLength?: number; placeholder?: string; focusRef?: (el: HTMLTextAreaElement | null) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || CSS.supports('field-sizing', 'content')) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(520, el.scrollHeight + 2)}px`;
  }, [value]);
  const { focusRef, ...others } = rest;
  // the browser brings the caret into view, not the box, and a bar may cover the rest
  return <textarea {...(others as object)} ref={(el) => { ref.current = el; focusRef?.(el); }} class="area" rows={rows} value={value} onInput={(e) => onValue(e.currentTarget.value)} onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) e.currentTarget.scrollIntoView({ block: 'nearest' }); }} />;
}

export function Select({ value, onValue, options, class: c, ...rest }: Omit<JSX.HTMLAttributes<HTMLSelectElement>, 'onChange'> & { value: string; onValue: (v: string) => void; options: { id: string; name: string }[]; disabled?: boolean }) {
  return <span class={cx('select', c as string)}><select {...(rest as object)} value={value} onChange={(e) => onValue(e.currentTarget.value)}>{options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select><Icon name="down" size={18} /></span>;
}

export const Check = ({ checked, onValue, children, mixed, label, disabled, ...aria }: { checked: boolean; onValue: (v: boolean) => void; children?: ComponentChildren; mixed?: boolean; label?: string; disabled?: boolean; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => (
  <label class={cx('check', disabled && 'off')}>
    <input type="checkbox" {...aria} checked={checked} disabled={disabled} aria-label={label} ref={(el) => { if (el) el.indeterminate = Boolean(mixed); }} onChange={(e) => onValue(e.currentTarget.checked)} />
    <span class="box" aria-hidden="true">{mixed ? <i /> : <Icon name="check" size={14} />}</span>{children ? <span>{children}</span> : null}
  </label>
);

export const Toggle = ({ on, onValue, children, disabled }: { on: boolean; onValue: (v: boolean) => void; children: ComponentChildren; disabled?: boolean }) => (
  <label class="toggle"><input type="checkbox" role="switch" checked={on} disabled={disabled} onChange={(e) => onValue(e.currentTarget.checked)} /><span class="track" aria-hidden="true" /><span>{children}</span></label>
);

// Pick one of many by typing: departments
export function Combo({ value, onValue, options, placeholder, id, ...aria }: { value: string | null; onValue: (id: string | null) => void; options: { id: string; name: string; note?: string }[] | undefined; placeholder: string; id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  const chosen = options?.find((o) => o.id === value);
  const words = (typed ?? '').toLowerCase().split(/[\s›>/]+/).filter(Boolean);
  const found = (options ?? []).filter((o) => words.every((w) => o.name.toLowerCase().includes(w)));
  const open = typed !== null;
  const pick = (o: { id: string } | undefined) => { if (o) onValue(o.id); setTyped(null); };
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [at, open]);
  return (
    <span class="combo" onBlurCapture={(e: any) => { if (e.currentTarget.contains(e.relatedTarget)) return; if (typed?.trim() && found.length === 1) pick(found[0]); else setTyped(null); }}>
      <span class="input">
        <input id={id} {...aria} role="combobox" aria-expanded={open} aria-controls={`${id}l`} aria-autocomplete="list" aria-activedescendant={open && found[at] ? `${id}-${at}` : undefined} autocomplete="off" spellcheck={false}
          placeholder={chosen ? chosen.name : placeholder} value={typed ?? chosen?.name ?? ''}
          onFocus={(e) => e.currentTarget.select()} onClick={() => { if (!open) { setTyped(''); setAt(Math.max(0, (options ?? []).findIndex((o) => o.id === value))); } }}
          onInput={(e) => { setTyped(e.currentTarget.value); setAt(0); }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (!open) { setTyped(''); return; } setAt((n) => (found.length ? (n + (e.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length : 0)); }
            else if (e.key === 'Enter' && open) { e.preventDefault(); pick(found[at]); }
            else if (e.key === 'Tab' && typed?.trim() && found[at]) pick(found[at]);
            else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); setTyped(null); }
          }} />
        <Icon name="down" size={18} />
      </span>
      {open ? (
        <ul class="options" role="listbox" aria-label="Departments" hidden={!found.length} id={`${id}l`} ref={list}>
          {found.slice(0, 200).map((o, i) => <li key={o.id} id={`${id}-${i}`} role="option" aria-selected={i === at} class={cx(i === at && 'on')} onPointerMove={() => setAt(i)} onMouseDown={(e) => { e.preventDefault(); pick(o); }}><span>{o.name}</span>{o.note ? <em>{o.note}</em> : null}{o.id === value ? <Icon name="check" size={16} /> : null}</li>)}
        </ul>
      ) : null}
      {open && !found.length ? <p class="options none" role="status">{options ? 'No department matches.' : 'Loading…'}</p> : null}
    </span>
  );
}

// ---- dialogs ----

interface DialogProps { title: string; onClose: () => void; children: ComponentChildren; foot?: ComponentChildren; wide?: boolean; busy?: boolean }
export function Dialog({ title, onClose, children, foot, wide, busy }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} class={cx('dialog', wide && 'wide')} aria-labelledby={id} onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}
      onPointerDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as Element).matches('input')) { e.preventDefault(); ref.current?.querySelector<HTMLElement>('footer .btn.main')?.click(); } }}>
      <div class="sheet">
        <header><h2 id={id} tabIndex={-1} data-title>{title}</h2><Button kind="plain" icon="x" label="Close" onClick={onClose} disabled={busy} /></header>
        <div class="body">{children}</div>
        {foot ? <footer>{foot}</footer> : null}
      </div>
    </dialog>
  );
}

export interface Ask { title: string; text: ComponentChildren; yes: string; no?: string; danger?: boolean }
// One question, one answer
export const Confirm = ({ ask, onAnswer }: { ask: Ask; onAnswer: (yes: boolean) => void }) => (
  <Dialog title={ask.title} onClose={() => onAnswer(false)} foot={<><Button onClick={() => onAnswer(false)}>{ask.no ?? 'Cancel'}</Button><Button kind={ask.danger ? 'danger' : 'main'} onClick={() => onAnswer(true)}>{ask.yes}</Button></>}><div class="prose">{ask.text}</div></Dialog>
);

// ---- menu ----

export interface MenuItem { label: string; icon?: IconName; run?: () => void; href?: string; danger?: boolean; out?: boolean }
export function Menu({ label, items }: { label: string; items: (MenuItem | false | null)[] }) {
  const button = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const at = useRef(0); // where the button was when it opened
  const real = items.filter((i): i is MenuItem => Boolean(i));
  const place = useCallback(() => {
    const b = button.current?.getBoundingClientRect();
    const p = pop.current;
    if (!b || !p) return;
    const h = p.offsetHeight;
    at.current = b.top;
    p.style.top = `${b.bottom + 4 + h > innerHeight - 8 ? Math.max(8, b.top - h - 4) : b.bottom + 4}px`;
    p.style.left = `${Math.max(8, Math.min(innerWidth - p.offsetWidth - 8, b.right - p.offsetWidth))}px`;
  }, []);
  useEffect(() => {
    const p = pop.current!;
    const toggled = (e: any) => setOpen(e.newState === 'open');
    const gone = () => { if (p.matches(':popover-open')) p.hidePopover(); };
    // a scroll from just before the press is still on its way when the menu opens
    const scrolled = () => { if (Math.abs((button.current?.getBoundingClientRect().top ?? 0) - at.current) > 2) gone(); };
    p.addEventListener('toggle', toggled);
    window.addEventListener('scroll', scrolled, { passive: true });
    window.addEventListener('resize', gone);
    return () => { p.removeEventListener('toggle', toggled); window.removeEventListener('scroll', scrolled); window.removeEventListener('resize', gone); };
  }, []);
  const keys = (e: JSX.TargetedKeyboardEvent<HTMLDivElement>) => {
    const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[role=menuitem]')];
    const i = all.indexOf((e.target as HTMLElement).closest('[role=menuitem]') as HTMLElement);
    const next = e.key === 'ArrowDown' ? all[(i + 1) % all.length] : e.key === 'ArrowUp' ? all[(i - 1 + all.length) % all.length] : e.key === 'Home' ? all[0] : e.key === 'End' ? all[all.length - 1] : null;
    if (next) { e.preventDefault(); next.focus(); } else if (e.key === 'Tab') pop.current?.hidePopover();
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); pop.current?.hidePopover(); button.current?.focus(); } // the browser doesn't, inside a shadow root
  };
  // The first item takes the focus at once, so an arrow key pressed right after opening lands on it.
  // `popovertarget` tells the browser this button is part of the menu, or pressing it to close would open it again.
  const press = (e: JSX.TargetedMouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    if (pop.current?.togglePopover()) { place(); pop.current.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true }); }
  };
  const run = (i: MenuItem) => { pop.current?.hidePopover(); button.current?.focus(); i.run?.(); };
  return (
    <>
      <button ref={button} type="button" class="btn plain only" aria-label={label} aria-haspopup="menu" aria-expanded={open} {...{ popovertarget: id }} onClick={press}><Icon name="dots" /></button>
      <div ref={pop} id={id} popover="auto" role="menu" aria-label={label} class="menu" onKeyDown={keys}>
        {real.map((i) => (i.href
          ? <a key={i.label} role="menuitem" tabIndex={-1} href={i.href} target={i.out ? '_blank' : undefined} rel={i.out ? 'noopener' : undefined} onClick={() => pop.current?.hidePopover()}>{i.icon ? <Icon name={i.icon} size={18} /> : null}{i.label}</a>
          : <button key={i.label} type="button" role="menuitem" tabIndex={-1} class={i.danger ? 'red' : undefined} onClick={() => run(i)}>{i.icon ? <Icon name={i.icon} size={18} /> : null}{i.label}</button>))}
      </div>
    </>
  );
}

// ---- small pieces ----

export type Tone = 'plain' | 'good' | 'warn' | 'bad' | 'info';
export const Chip = ({ tone = 'plain', children }: { tone?: Tone; children: ComponentChildren }) => <span class={cx('chip', tone)}><i aria-hidden="true" />{children}</span>;
export const Thumb = ({ src, size = 48 }: { src: string | null | undefined; size?: number }) => {
  const [bad, setBad] = useState(false);
  return <span class="thumb" style={{ width: size, height: size }}>{src && !bad ? <img src={small(src, size * 2)} alt="" width={size} height={size} loading="lazy" decoding="async" onError={() => setBad(true)} /> : <Icon name="photo" size={Math.min(20, size / 2)} />}</span>;
};
// Swell's image server makes the size asked for
export const small = (url: string, width: number) => (/^https:\/\/cdn\.(swell\.store|schema\.io)\//.test(url) ? `${url}${url.includes('?') ? '&' : '?'}width=${width}` : url);

export const Notice = ({ tone = 'plain', icon, title, children, action }: { tone?: Tone; icon?: IconName; title?: ComponentChildren; children?: ComponentChildren; action?: ComponentChildren }) => (
  <div class={cx('notice', tone)} role={tone === 'bad' ? 'alert' : undefined}>
    <Icon name={icon ?? (tone === 'good' ? 'check' : tone === 'plain' || tone === 'info' ? 'info' : 'alert')} />
    <div>{title ? <strong>{title}</strong> : null}{children ? <div class="prose">{children}</div> : null}</div>{action ? <div class="act">{action}</div> : null}
  </div>
);
export const FormError = ({ errors }: { errors: Errors }) => {
  const others = Object.keys(errors).filter((k) => k !== FORM && errors[k]).length;
  if (!errors[FORM] && !others) return null;
  return <p class="formerr" role="alert"><Icon name="alert" size={18} />{errors[FORM] ?? (others === 1 ? 'One thing needs another look.' : `${others} things need another look.`)}</p>;
};

export const Empty = ({ icon, title, children, action }: { icon: IconName; title: string; children?: ComponentChildren; action?: ComponentChildren }) => (
  <div class="empty"><Icon name={icon} size={28} /><h2>{title}</h2>{children ? <p>{children}</p> : null}{action ? <div class="btns">{action}</div> : null}</div>
);
export function Trouble({ error, again }: { error: Problem; again: () => void }) {
  const gone = error.kind === 'gone';
  useTold(`${gone ? 'This isn’t here.' : 'This didn’t load.'} ${error.message}`, true);
  return gone ? <Empty icon="search" title="This isn’t here">{error.message}</Empty>
    : <Empty icon="alert" title="This didn’t load" action={<Button onClick={again}>Try again</Button>}>{error.message}</Empty>;
}
export const Bones = ({ rows = 6, tall }: { rows?: number; tall?: boolean }) => <div class={cx('bones', tall && 'tall')} role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <i key={i} style={{ '--i': i }} />)}</div>;

export function Tabs({ tabs, at, href }: { tabs: { id: string; label: string; count?: number }[]; at: string; href: (id: string) => string }) {
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = bar.current;
    const on = el?.querySelector<HTMLElement>('[aria-current]');
    if (el && on && (on.offsetLeft < el.scrollLeft || on.offsetLeft + on.offsetWidth > el.scrollLeft + el.clientWidth)) el.scrollTo({ left: on.offsetLeft - 16 });
  }, [at]);
  return <nav class="tabs" ref={bar}>{tabs.map((t) => <a key={t.id} href={href(t.id)} aria-current={t.id === at ? 'page' : undefined}>{t.label}{t.count ? <b>{t.count > 99 ? '99+' : t.count}</b> : null}</a>)}</nav>;
}

// The last thing on the last page has gone: the page before it, not an empty one
export function useLastPage(data: { page: number; pages: number; results: unknown[] } | undefined, page: number, href: (n: number) => string) {
  const past = data && !data.results.length && page > 1 ? Math.max(1, Math.min(data.pages, page - 1)) : null;
  useLayoutEffect(() => { if (past) go(href(past), true); }, [past]);
  return past !== null;
}

export function Pager({ page, pages, href }: { page: number; pages: number; href: (n: number) => string }) {
  if (pages < 2) return null;
  return <nav class="pager" aria-label="Pages">{page > 1 ? <Button small href={href(page - 1)} icon="left">Previous</Button> : <span />}<span>Page {page} of {pages}</span>{page < pages ? <Button small href={href(page + 1)} class="next">Next<Icon name="right" size={18} /></Button> : <span />}</nav>;
}

export function Search({ value, onValue, label }: { value: string; onValue: (v: string) => void; label: string }) {
  const [typed, setTyped] = useState(value);
  const sent = useRef(value);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (value !== sent.current) { sent.current = value; setTyped(value); } }, [value]);
  useEffect(() => {
    if (typed.trim() === sent.current) return;
    const t = setTimeout(() => { sent.current = typed.trim(); onValue(sent.current); }, 250);
    return () => clearTimeout(t);
  }, [typed]);
  useEffect(() => {
    const slash = (e: KeyboardEvent) => {
      const from = e.composedPath()[0] as HTMLElement;
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(from.tagName ?? '') || from.isContentEditable) return;
      e.preventDefault();
      ref.current?.focus();
    };
    window.addEventListener('keydown', slash);
    return () => window.removeEventListener('keydown', slash);
  }, []);
  return (
    <span class="input search"><Icon name="search" size={18} />
      <input ref={ref} type="search" aria-label={label} placeholder={label} value={typed} onInput={(e) => setTyped(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Escape' && typed) { e.stopPropagation(); setTyped(''); } }} />
      {typed ? <button type="button" class="clear" aria-label="Clear search" onClick={() => { setTyped(''); ref.current?.focus(); }}><Icon name="x" size={16} /></button> : null}
    </span>
  );
}

// ---- messages that pass ----

export interface Said { text: string; tone?: 'good' | 'bad'; action?: { label: string; run: () => void } }
interface Shown extends Said { id: number }
const Say = createContext<{ say: (m: Said | string) => void; tell: (text: string) => void }>({ say: () => {}, tell: () => {} });
export const useSay = () => useContext(Say).say;
// Said to a screen reader only: what someone looking at the screen can see for themselves. Null says nothing yet.
export function useTold(text: string | null, first = false) {
  const { tell } = useContext(Say);
  const was = useRef(first ? null : text);
  useEffect(() => { if (text === null || text === was.current) return; const quiet = was.current === null && !first; was.current = text; if (!quiet) tell(text); }, [text]);
}

export function Toasts({ children }: { children: ComponentChildren }) {
  const [all, set] = useState<Shown[]>([]);
  const [told, setTold] = useState('');
  // a message stays while it's being read or its button reached for
  const [held, hold] = useState(false);
  const n = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const later = useRef(0);
  const ctx = useMemo(() => {
    // Into a region that's always there, emptied first, and after a closing dialog has let the page be heard again
    const tell = (text: string) => { clearTimeout(later.current); setTold(''); later.current = window.setTimeout(() => setTold(text), 120); };
    return { tell, say: (m: Said | string) => { const one: Shown = { ...(typeof m === 'string' ? { text: m } : m), id: ++n.current }; set((a) => [...a.slice(-2), one]); tell(one.text); } };
  }, []);
  const drop = (id: number) => set((a) => a.filter((x) => x.id !== id));
  // above an open dialog too: the last thing to enter the top layer is on top
  useEffect(() => { const b = box.current; if (!b) return; if (b.matches(':popover-open')) b.hidePopover(); if (all.length) b.showPopover(); else hold(false); }, [all]);
  return (
    <Say.Provider value={ctx}>
      {children}
      <div class="sr" role="status">{told}</div>
      <div ref={box} class="toasts" popover="manual" onPointerEnter={() => hold(true)} onPointerLeave={() => hold(false)} onFocusIn={() => hold(true)} onFocusOut={() => hold(false)}>
        {all.map((t) => <Toast key={t.id} t={t} held={held} drop={() => drop(t.id)} />)}
      </div>
    </Say.Provider>
  );
}
function Toast({ t, held, drop }: { t: Shown; held: boolean; drop: () => void }) {
  useEffect(() => { if (held) return; const x = setTimeout(drop, t.action || t.tone === 'bad' ? 8000 : 4000); return () => clearTimeout(x); }, [held]);
  return <div class={cx('toast', t.tone)}><Icon name={t.tone === 'bad' ? 'alert' : 'check'} size={18} /><span>{t.text}</span>{t.action ? <button type="button" onClick={() => { t.action!.run(); drop(); }}>{t.action.label}</button> : null}</div>;
}

export function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return <Button kind="plain" small icon={done ? 'check' : 'copy'} label={done ? 'Copied' : label} onClick={() => navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => {})} />;
}

// Puts the first field that needs another look in front of the person
export function showFirstError(root: Element | null | undefined) {
  requestAnimationFrame(() => {
    const bad = root?.querySelector<HTMLElement>('[aria-invalid]') ?? root?.querySelector<HTMLElement>('.bad input, .bad button');
    bad?.focus({ preventScroll: true });
    (bad?.closest('.field, .vrow, .panel') ?? root?.querySelector('.formerr'))?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
}
