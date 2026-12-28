import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { FORM, load, peek, put, send, stale, useRead } from '../lib/api';
import { afterSave, afterTrouble, BLANK, bodyOf, catchUp, changed, changesIn, choicesIn, draftOf, howMany, MOST, newKey, perhapsSaved, versionsOf, wordsChanged, type Draft, type Version } from '../lib/draft';
import { count, money, num, percent, plural, symbol, theStore, TheStore } from '../lib/format';
import { free, go, to, useGuard } from '../lib/router';
import type { Department, Errors, Listing } from '../types';
import { Icon } from '../ui/icons';
import { Bones, Button, Check, Chip, Combo, Confirm, cx, Dialog, Field, Input, Menu, Money, Notice, showFirstError, Textarea, Toggle, Trouble, useSay, type Ask } from '../ui/kit';
import { Photos } from '../ui/photos';
import { Title, useArea } from '../app';
import { listingChip } from './listings';

const BACK = { href: to('listings'), label: 'Listings' };

export function Editor({ id }: { id: string | null }) {
  const { seller } = useArea();
  const { data, error, again } = useRead<Listing>(id ? `listings/${id}` : null);
  if (error) return <><Title back={BACK}>Listing</Title><Trouble error={error} again={again} /></>;
  if (id && !data) return <><Title back={BACK}>Listing</Title><Bones rows={7} tall /></>;
  if (!id && (seller.status === 'suspended' || seller.status === 'closed')) return <Title back={BACK}>Your shop is closed</Title>;
  return <Form key={id ?? 'new'} listing={data ?? null} />;
}

function Form({ listing: l }: { listing: Listing | null }) {
  const { me, seller, href } = useArea();
  const say = useSay();
  const departments = useRead<{ results: Department[] }>('departments').data?.results;
  const [was, setWas] = useState<Draft>(() => draftOf(l));
  const [d, setD] = useState<Draft>(was);
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState<'save' | 'submit' | 'action' | null>(null);
  const [asking, setAsking] = useState<{ ask: Ask; answer: (yes: boolean) => void } | null>(null);
  const [live, setLive] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const dirty = changed(was, d);
  const seen = useRef(l);
  useEffect(() => {
    if (seen.current === l) return;
    seen.current = l;
    // it changed elsewhere: approved, or saved in another tab
    const next = draftOf(l, d);
    setWas(next);
    setD(dirty ? catchUp(d, was, next) : next);
  }, [l]);
  const latest = useRef(d);
  latest.current = d;
  // one key for this form: sent twice, it makes one listing
  const [key] = useState(() => crypto.randomUUID());
  const made = useRef<string | null>(null); // the new listing, once saved
  const unsure = useRef<Draft | null>(null); // what was sent in the last save, when that went wrong: part of it may have been kept
  const gone = useRef(false); // the seller has left while something was still being saved
  useEffect(() => () => { gone.current = true; }, []);
  // in a field, where the next key goes
  const writing = () => /^(INPUT|TEXTAREA)$/.test((form.current?.getRootNode() as ShadowRoot | undefined)?.activeElement?.tagName ?? '');

  const ask = useCallback((a: Ask) => new Promise<boolean>((done) => setAsking({ ask: a, answer: (yes) => { setAsking(null); done(yes); } })), []);
  const leave = useCallback(() => ask({ title: 'Leave without saving?', text: 'What you changed here will be lost.', yes: 'Leave', no: 'Keep editing', danger: true }), []);
  useGuard(dirty ? leave : null);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setD((s) => ({ ...s, [k]: v })); setErrors(({ [k]: _, [FORM]: __, ...rest }) => rest); };
  const versions = useMemo(() => versionsOf(d), [d.options, d.versions]);
  const many = howMany(d.options);
  const setVersion = (key: string, over: Partial<Version>) => {
    setD((s) => ({ ...s, versions: { ...s.versions, [key]: { ...(versions.find((v) => v.key === key)?.v ?? BLANK), ...over } } }));
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !k.startsWith(`variant:${key}:`) && k !== FORM)));
  };

  const status = l?.status ?? 'draft';
  const fresh = status === 'draft' || status === 'changes_requested';
  const approved = status === 'live' || status === 'hidden';
  const waits = approved && Boolean(me.review) && wordsChanged(was, d);
  const locked = seller.status === 'suspended' || seller.status === 'closed';
  const sending = d.images.some((i) => i.state === 'sending');

  const save = async (submit: boolean) => {
    if (busy || locked) return;
    if (d.images.some((i) => i.state === 'failed')) { setErrors({ images: 'Remove the photos that didn’t upload, or try them again.' }); return showFirstError(form.current); }
    setBusy(submit ? 'submit' : 'save');
    const id = l?.id ?? made.current;
    let [sent, from] = [d, was];
    if (id && unsure.current) {
      // the stock changes that did get through aren't sent again
      const before = peek(`listings/${id}`);
      stale(`listings/${id}`);
      await load(`listings/${id}`);
      const now = peek<Listing>(`listings/${id}`);
      if (!now || now === before) { setBusy(null); return setErrors({ [FORM]: 'The store can’t be reached. Try again in a moment.' }); }
      sent = afterTrouble(latest.current, was, now);
      from = perhapsSaved(was, unsure.current, now);
      unsure.current = null;
      setWas(from);
      setD(sent);
    }
    const r = await send<{ id: string; status: Listing['status']; pending: boolean }>(id ? `listings/${id}` : 'listings', { ...(id ? changesIn(sent, from, submit) : bodyOf(sent, submit)), key });
    if (gone.current) {
      stale('listings', 'home');
      return say(r.errors ? { text: `${sent.name || 'The listing'} wasn’t saved. ${Object.values(r.errors)[0]}`, tone: 'bad' } : `${sent.name} is saved.`);
    }
    setBusy(null);
    if (r.errors) {
      if (r.errors[FORM]) { unsure.current = sent; stale('listings', 'home'); }
      setErrors(r.errors);
      return showFirstError(form.current);
    }
    made.current = r.id;
    setErrors({});
    // what was typed while it was saved isn't saved yet
    const more = changed(sent, latest.current) || latest.current.images.some((i) => i.state !== 'ready');
    setWas(afterSave(sent, sent));
    setD((s) => afterSave(s, sent));
    say(r.status === 'in_review' && submit ? `Sent to ${theStore(me)}. We’ll email you if anything needs changing.` : r.pending ? 'Price and stock are updated. The rest shows once the store has looked at it.' : r.status === 'live' && fresh ? (seller.status === 'active' ? `${d.name} is on sale.` : `${d.name} is ready. It goes on sale when your shop opens.`) : 'Saved.');
    stale('listings', 'home');
    if (more || (l ? !submit || !fresh : !submit && writing())) return;
    free();
    if (l) go(to('listings'));
    else go(to(submit ? 'listings' : `listings/${r.id}`), true);
  };
  const act = async (action: 'hide' | 'show' | 'withdraw' | 'discard' | 'delete', done: string) => {
    setBusy('action');
    const r = await send<{ status: Listing['status'] }>(`listings/${l!.id}/action`, { action });
    setBusy(null);
    if (r.errors) return say({ text: Object.values(r.errors)[0]!, tone: 'bad' });
    say(done);
    if (gone.current) return stale('listings', 'home');
    if (action === 'delete') { free(); setWas(d); stale('listings', 'home'); return go(to('listings')); }
    if (action === 'discard' && l!.live) {
      const next = { ...l!, ...l!.live, pending: false, sent_back: false, live: null, note: null } as Listing;
      put(`listings/${l!.id}`, next);
      setWas(draftOf(next));
      setD(draftOf(next));
    } else put<Listing>(`listings/${l!.id}`, (x) => ({ ...x, status: r.status, on_sale: r.status === 'live' && seller.status === 'active' }));
    stale('listings', 'home');
  };

  useEffect(() => {
    const keys = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (dirty) void save(false); } };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });

  const main = fresh ? { label: status === 'changes_requested' ? 'Send again' : me.review ? 'Send for review' : 'Put on sale', submit: true } : { label: waits ? 'Send changes for review' : 'Save', submit: false };
  const chip = l ? listingChip(l) : null;
  const rate = seller.own_rate ?? departments?.find((x) => x.id === d.department_id)?.rate ?? me.sell.commission;
  return (
    <form ref={form} class="editor" noValidate onSubmit={(e) => { e.preventDefault(); void save(main.submit); }}>
      <Title back={BACK} side={l && !locked ? <Menu label="More for this listing" items={[
        l.on_sale && { label: 'See it in the store', icon: 'out', href: href(`/products/${l.slug}`), out: true },
        status === 'live' && { label: 'Take off sale', icon: 'hide', run: () => void act('hide', 'Off sale.') },
        status === 'hidden' && !l.hidden_by && { label: 'Put back on sale', icon: 'eye', run: () => void act('show', 'Back on sale.') },
        status === 'in_review' && { label: 'Take out of review', icon: 'back', run: () => void act('withdraw', 'This listing is a draft again.') },
        l.pending && { label: 'Discard waiting changes', icon: 'back', run: () => void ask({ title: 'Discard the waiting changes?', text: 'The listing goes back to what shoppers see now.', yes: 'Discard changes', danger: true }).then((yes) => { if (yes) void act('discard', 'Changes discarded.'); }) },
        { label: 'Delete', icon: 'trash', danger: true, run: () => void ask({ title: `Delete ${l.name || 'this listing'}?`, text: 'Shoppers won’t see it any more. Past orders keep it. This can’t be undone.', yes: 'Delete listing', danger: true }).then((yes) => { if (yes) void act('delete', 'The listing is deleted.'); }) },
      ]} /> : null}>{l ? l.name || 'Untitled' : 'New listing'}</Title>
      {l ? <p class="sub"><Chip tone={chip!.tone}>{chip!.text}</Chip>{status === 'in_review' ? <span>{TheStore(me)} is looking at it.</span> : null}</p> : null}
      {l && (status === 'changes_requested' || l.sent_back) ? <Notice tone="warn" title={l.sent_back ? 'Your changes weren’t approved yet' : `${TheStore(me)} asked for changes`}>{l.note ? <p>“{l.note}”</p> : null}<p>{l.sent_back ? 'Shoppers still see the listing as it was. Fix this, then send your changes again.' : 'Fix this, then send it again.'}</p></Notice> : null}
      {l?.status === 'hidden' && l.hidden_by ? <Notice tone="bad" title={`${TheStore(me)} took this listing off sale`}>{l.note ? `“${l.note}”` : 'Contact the store to find out why.'}</Notice> : null}
      {l?.pending && !l.sent_back ? <Notice title="Your changes are being looked at" action={l.live ? <Button small onClick={() => setLive(true)}>See what’s live</Button> : null}>Shoppers see the listing as it was until {theStore(me)} approves them. Price and stock are already up to date.</Notice> : null}

      <fieldset disabled={locked} class="stack">
        <section class="block"><header><h2>Photos</h2><span class="muted">{d.images.length ? `${d.images.length} of 12` : ''}</span></header>
          <Photos shots={d.images} error={errors.images} disabled={locked} change={(f) => { setD((s) => ({ ...s, images: f(s.images) })); setErrors(({ images: _, ...rest }) => rest); }} />
        </section>
        <section class="block"><header><h2>Details</h2></header>
          <Field label="Name" error={errors.name}>{(a) => <Input {...a} value={d.name} onValue={(v) => set('name', v)} maxLength={200} placeholder="Brass anchor lamp" />}</Field>
          <Field label="Description" error={errors.description} hint={<>Start a line with - for a list. Put ** around words to make them <strong>bold</strong>.</>}>{(a) => <Textarea {...a} rows={6} value={d.description} onValue={(v) => set('description', v)} maxLength={10_000} placeholder="What it is, what it’s made of, its size, and how to care for it" />}</Field>
          <div class="two"><Field label="Department" error={errors.department_id}>{(a) => <Combo {...a} value={d.department_id} onValue={(v) => set('department_id', v)} placeholder="Type to find one" options={departments?.map((x) => ({ id: x.id, name: x.path }))} />}</Field>
            <Field label="Weight" optional error={errors.weight} hint={many ? 'Of one, packed. The same for every version.' : 'Of one, packed.'}>{(a) => <Input {...a} value={d.weight} onValue={(v) => set('weight', v)} suffix={me.store.weight_unit} inputMode="decimal" autoComplete="off" />}</Field></div>
        </section>
        <section class="block"><header><h2>Price and stock</h2></header>
          <div class="two"><Field label={many ? 'Price of every version' : 'Price'} optional={many > 0} error={errors.price} hint={<Earn prices={num(d.sale_price) ? [num(d.sale_price)!] : many ? versions.filter((v) => v.v.active).map((v) => num(v.v.price) ?? num(d.price) ?? 0) : [num(d.price) ?? 0]} rate={rate} fee={me.sell.fixed_fee} currency={me.store.currency} />}>{(a) => <Money {...a} prefix={symbol()} value={d.price} onValue={(v) => set('price', v)} placeholder={many ? '' : '0'} />}</Field>
            <Field label="Sale price" optional error={errors.sale_price} hint="Shoppers see the usual price crossed out.">{(a) => <Money {...a} prefix={symbol()} value={d.sale_price} onValue={(v) => set('sale_price', v)} />}</Field></div>
          {many ? null : <div class="two">
            <Field label="How many you have" error={errors.stock} hint={d.counted ? 'Goes down with each sale. At 0 it shows as sold out.' : 'Shoppers can always order it.'}>{(a) => <Input {...a} value={d.counted ? d.stock : ''} disabled={!d.counted} onValue={(v) => set('stock', v)} inputMode="numeric" autoComplete="off" placeholder={d.counted ? '' : 'Not counted'} />}</Field>
            <Field label="SKU" optional error={errors.sku} hint="Your own code for it.">{(a) => <Input {...a} value={d.sku} onValue={(v) => set('sku', v)} maxLength={60} autoComplete="off" />}</Field></div>}
          <Toggle on={d.counted} onValue={(v) => set('counted', v)}>Count stock</Toggle>
        </section>
        <Options d={d} many={many} errors={errors} versions={versions} setVersion={setVersion} onOptions={(o) => set('options', o)} onAll={(over) => setD((s) => ({ ...s, versions: { ...s.versions, ...Object.fromEntries(versions.map((v) => [v.key, { ...v.v, ...over }])) } }))} />
      </fieldset>
      {locked ? null : (
        <div class={cx('savebar', dirty && 'on')}>
          <p role="status">{errors[FORM] ? <span class="err">{errors[FORM]}</span> : Object.keys(errors).length ? <span class="err">{plural(Object.keys(errors).length, 'thing needs', 'things need')} another look.</span> : sending ? 'Uploading photos…' : waits ? 'Price and stock change right away. The rest waits for the store.' : dirty ? 'Not saved yet' : l || made.current ? 'All saved' : ''}</p>
          <div class="btns">{fresh ? <Button busy={busy === 'save'} disabled={!dirty || sending || busy !== null} onClick={() => void save(false)}>Save draft</Button> : null}<Button kind="main" type="submit" busy={busy === (main.submit ? 'submit' : 'save')} disabled={sending || busy === 'action' || (!fresh && !dirty)}>{main.label}</Button></div>
        </div>
      )}
      {asking ? <Confirm ask={asking.ask} onAnswer={asking.answer} /> : null}
      {live && l?.live ? <Live l={l} departments={departments} onClose={() => setLive(false)} /> : null}
    </form>
  );
}

function Earn({ prices, rate, fee, currency }: { prices: number[]; rate: number; fee: number; currency: string }) {
  const mine = prices.filter((p) => p > 0).map((p) => p - (p * rate) / 100);
  if (!mine.length) return <>Commission is {percent(rate)}{fee > 0 ? ` and ${money(fee, currency)} an order` : ''}.</>;
  const [low, high] = [money(Math.min(...mine), currency), money(Math.max(...mine), currency)];
  return <>You get <strong>{low}</strong>{high !== low ? <> to <strong>{high}</strong></> : null} after {percent(rate)} commission{fee > 0 ? `, less ${money(fee, currency)} an order` : ''}.</>;
}

function Live({ l, departments, onClose }: { l: Listing; departments: Department[] | undefined; onClose: () => void }) {
  const v = l.live!;
  return (
    <Dialog title="What shoppers see now" onClose={onClose} wide foot={<Button kind="main" onClick={onClose}>Done</Button>}>
      <div class="live"><ul class="shots">{v.images.map((i) => <li key={i.id}><img src={i.url} alt={i.caption} loading="lazy" /></li>)}</ul><h3>{v.name}</h3><p class="muted">{departments?.find((x) => x.id === v.department_id)?.path}</p><p class="typed">{v.description}</p>{v.options.map((o) => <p key={o.name}><strong>{o.name}:</strong> {o.values.join(', ')}</p>)}</div>
    </Dialog>
  );
}

// Sizes, colors and the like, and the versions they make
function Options({ d, many, versions, errors, setVersion, onOptions, onAll }: { d: Draft; many: number; versions: { key: string; values: string[]; v: Version }[]; errors: Errors; setVersion: (key: string, v: Partial<Version>) => void; onOptions: (o: Draft['options']) => void; onAll: (v: Partial<Version>) => void }) {
  const [all, setAll] = useState({ price: '', stock: '' });
  const change = (key: string, over: Partial<Draft['options'][number]>) => onOptions(d.options.map((o) => (o.key === key ? { ...o, ...over } : o)));
  const box = useRef<HTMLElement>(null);
  const added = useRef<string | null>(null);
  const add = (name: string) => { const key = newKey(); added.current = key; onOptions([...d.options, { key, name, values: [] }]); };
  // straight to its choices when the name is known, before the next key can be typed
  useLayoutEffect(() => {
    if (!added.current) return;
    const at = box.current?.querySelectorAll<HTMLInputElement>(`[data-option="${added.current}"] input`);
    added.current = null;
    if (at?.length) at[at[0]!.value ? 1 : 0]?.focus();
  }, [d.options.length]);
  const used = d.options.map((o) => o.name.trim().toLowerCase());
  const selling = versions.filter((v) => v.v.active).length;
  const wrong = many > MOST ? `That makes ${count(many)} versions, and a listing can have ${MOST}. Take some choices away, or split it into two listings.` : errors.options;
  return (
    <section class="block" ref={box}><header><h2>Options</h2>{many ? <span class="muted">{plural(many, 'version')}{selling < versions.length ? `, ${count(selling)} on sale` : ''}</span> : null}</header>
      {d.options.length ? null : <p class="calm">Does it come in sizes or colors? Add them here, and give each its own price and stock.</p>}
      <div class="same" data-list>{d.options.map((o, i) => (
        <div class="option" key={o.key} data-option={o.key}>
          <Field label="Option">{(a) => <Input {...a} value={o.name} onValue={(name) => change(o.key, { name })} placeholder={['Size', 'Color', 'Material'][i]} maxLength={60} />}</Field>
          <Choices option={o} onValues={(values) => change(o.key, { values })} />
          <Button kind="plain" icon="trash" label={`Remove ${o.name || 'option'}`} onClick={() => onOptions(d.options.filter((x) => x.key !== o.key))} />
        </div>
      ))}</div>
      {wrong ? <p class="err" role="alert">{wrong}</p> : null}
      {d.options.length < 3 ? <div class="btns">{d.options.length ? <Button small icon="plus" onClick={() => add('')}>Add another option</Button> : ['Size', 'Color'].filter((n) => !used.includes(n.toLowerCase())).map((n) => <Button small key={n} icon="plus" onClick={() => add(n)}>{n}</Button>).concat(<Button small key="other" icon="plus" onClick={() => add('')}>Something else</Button>)}</div> : null}
      {versions.length ? (
        <div class="versions" role="table" aria-label="Versions">
          <div class="vhead" role="row"><span role="columnheader">On sale</span><span role="columnheader">Version</span><span role="columnheader">Price</span><span role="columnheader">Stock</span><span role="columnheader">SKU</span></div>
          {versions.length > 1 ? <div class="vrow vall" role="row"><span role="cell"><Check label="Sell every version" checked={selling === versions.length} mixed={selling > 0 && selling < versions.length} onValue={(active) => onAll({ active })} /></span><span role="cell">All versions</span>
            <span role="cell"><Money class="sm" prefix={symbol()} aria-label="Price of every version" value={all.price} placeholder="Set all" onValue={(price) => { setAll((s) => ({ ...s, price })); onAll({ price }); }} /></span>
            <span role="cell">{d.counted ? <Input class="sm" aria-label="Stock of every version" inputMode="numeric" value={all.stock} placeholder="Set all" onValue={(stock) => { setAll((s) => ({ ...s, stock })); onAll({ stock }); }} /> : null}</span><span role="cell" /></div> : null}
          {versions.map(({ key, values, v }, i) => {
            const name = values.join(', ');
            const [price, stock] = [errors[`variant:${key}:price`], errors[`variant:${key}:stock`]];
            const said = (text: string | undefined) => (text ? { 'aria-invalid': true, 'aria-describedby': `version${i}` } : {});
            return (
              <div class={cx('vrow', !v.active && 'off')} role="row" key={key}>
                <span role="cell"><Check label={`Sell ${name}`} checked={v.active} onValue={(active) => setVersion(key, { active })} /></span><span role="cell" class="vname">{name}</span>
                <span role="cell"><small aria-hidden="true">Price</small><Money class="sm" prefix={symbol()} aria-label={`Price of ${name}`} {...said(price)} value={v.price} placeholder={d.price || '0'} onValue={(price) => setVersion(key, { price })} /></span>
                <span role="cell"><small aria-hidden="true">Stock</small>{d.counted ? <Input class="sm" aria-label={`Stock of ${name}`} {...said(stock)} inputMode="numeric" value={v.stock} onValue={(stock) => setVersion(key, { stock })} /> : <span class="muted">Not counted</span>}</span>
                <span role="cell"><small aria-hidden="true">SKU</small><Input class="sm" aria-label={`SKU of ${name}`} value={v.sku} onValue={(sku) => setVersion(key, { sku })} maxLength={60} /></span>
                {price || stock ? <p class="err" id={`version${i}`}>{[price, stock].filter(Boolean).join(' ')}</p> : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

function Choices({ option, onValues }: { option: { name: string; values: string[] }; onValues: (v: string[]) => void }) {
  const [typed, setTyped] = useState('');
  const input = useRef<HTMLInputElement | null>(null);
  const add = (text: string) => {
    const all = [...option.values];
    for (const v of choicesIn(text)) if (!all.some((x) => x.toLowerCase() === v.toLowerCase())) all.push(v);
    if (all.length !== option.values.length) onValues(all);
    setTyped('');
  };
  return (
    <Field label="Choices" hint={option.values.length ? undefined : 'Press Enter after each one.'}>{(a) => (
      <span class="chips" onClick={(e) => { if (e.target === e.currentTarget) input.current?.focus(); }}>
        {option.values.map((v) => <span class="tag" key={v}>{v}<button type="button" aria-label={`Remove ${v}`} onClick={() => { onValues(option.values.filter((x) => x !== v)); input.current?.focus(); }}><Icon name="x" size={14} /></button></span>)}
        <input {...a} ref={input} value={typed} autocomplete="off" placeholder={option.values.length ? '' : 'Small, Medium, Large'} onInput={(e) => { const v = e.currentTarget.value; if (/[,\n;]/.test(v)) add(v); else setTyped(v); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(typed); } else if (e.key === 'Backspace' && !typed && option.values.length) onValues(option.values.slice(0, -1)); }} onBlur={() => { if (typed.trim()) add(typed); }} />
      </span>
    )}</Field>
  );
}
