// A listing's photos: dropped, pasted or chosen, sent as they're added, put in order by dragging or with the keyboard
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { sendPicture } from '../lib/api';
import { newKey, type Shot } from '../lib/draft';
import { shrink } from '../lib/image';
import type { Picture } from '../types';
import { Icon } from './icons';
import { Button, cx, Dialog, Field, Input, small, useSay, useTold } from './kit';

const MAX = 12;
type Change = (f: (was: Shot[]) => Shot[]) => void;

let running = 0;
const queue: (() => Promise<void>)[] = [];
const pump = () => { while (running < 3 && queue.length) { running++; void queue.shift()!().finally(() => { running--; pump(); }); } };

export function usePhotos(change: Change) {
  const work = (key: string, file: File) => {
    const set = (over: Partial<Shot>) => change((all) => all.map((s) => (s.key === key ? { ...s, ...over } : s)));
    queue.push(async () => {
      try {
        const made = await shrink(file);
        set({ preview: made.preview });
        const { file: saved } = (await sendPicture(made.blob, made.width, made.height)) as { file: Picture };
        set({ ...saved, state: 'ready', problem: undefined, source: undefined });
      } catch (err) {
        set({ state: 'failed', problem: (err as Error).message });
      }
    });
    pump();
  };
  return {
    add: (files: File[]) => { const made = files.map((source) => ({ key: newKey(), caption: '', state: 'sending' as const, source })); change((all) => [...all, ...made]); made.forEach((m) => work(m.key, m.source)); },
    again: (s: Shot) => { if (s.source) { change((all) => all.map((x) => (x.key === s.key ? { ...x, state: 'sending', problem: undefined } : x))); work(s.key, s.source); } },
  };
}
export const picturesOf = (list: Iterable<File> | null | undefined) => [...(list ?? [])].filter((f) => /^image\//.test(f.type) || /\.(jpe?g|png|webp|gif|avif|hei[cf])$/i.test(f.name));

export function Photos({ shots, change, error, disabled }: { shots: Shot[]; change: Change; error?: string; disabled?: boolean }) {
  const say = useSay();
  const { add, again } = usePhotos(change);
  const input = useRef<HTMLInputElement>(null);
  const grid = useRef<HTMLUListElement>(null);
  const [over, setOver] = useState(false);
  const said = useId();
  const [open, setOpen] = useState<string | null>(null);
  const [held, setHeld] = useState<string | null>(null);
  const [told, setTold] = useState('');
  const dragged = useRef(false);
  const failed = shots.filter((s) => s.state === 'failed').length;
  useTold(failed ? `${failed === 1 ? 'One photo' : `${failed} photos`} didn’t upload` : '');
  const take = (list: Iterable<File> | null | undefined) => {
    const files = picturesOf(list);
    if (!files.length) return;
    const room = MAX - shots.length;
    if (files.length > room) say({ text: room > 0 ? `A listing holds ${MAX} photos. The first ${room} were added.` : `A listing holds ${MAX} photos.`, tone: 'bad' });
    if (room > 0) add(files.slice(0, room));
  };
  useEffect(() => {
    const paste = (e: ClipboardEvent) => { const files = picturesOf(e.clipboardData?.files); if (files.length && !disabled) { e.preventDefault(); take(files); } };
    document.addEventListener('paste', paste);
    return () => document.removeEventListener('paste', paste);
  }, [shots.length, disabled]);
  const move = (key: string, to: number) => change((all) => {
    const from = all.findIndex((s) => s.key === key);
    if (from < 0 || to < 0 || to >= all.length || from === to) return all;
    const next = [...all];
    next.splice(to, 0, ...next.splice(from, 1));
    return next;
  });
  // Dragging: the photos make room as the held one passes over them. A finger holds a moment first, so the page still scrolls.
  const grab = (e: PointerEvent, key: string) => {
    dragged.current = false;
    if (e.button !== 0 || disabled || shots.length < 2) return;
    const el = e.currentTarget as HTMLElement;
    const { clientX: x, clientY: y, pointerId } = e;
    let on = false;
    const start = () => { on = true; setHeld(key); el.setPointerCapture(pointerId); };
    const wait = e.pointerType === 'touch' ? setTimeout(start, 220) : 0;
    const moved = (m: PointerEvent) => {
      if (!on) {
        const far = Math.hypot(m.clientX - x, m.clientY - y) > 6;
        if (e.pointerType === 'touch') { if (far) stop(); return; }
        if (!far) return;
        start();
      }
      m.preventDefault();
      const cells = [...grid.current!.querySelectorAll<HTMLElement>('[data-shot]')];
      const at = cells.findIndex((c) => { const b = c.getBoundingClientRect(); return m.clientX >= b.left && m.clientX <= b.right && m.clientY >= b.top && m.clientY <= b.bottom; });
      if (at >= 0 && cells[at]!.dataset.shot !== key) move(key, at);
    };
    const still = (t: TouchEvent) => { if (on) t.preventDefault(); };
    const stop = () => {
      clearTimeout(wait);
      el.removeEventListener('pointermove', moved);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', stop);
      el.removeEventListener('touchmove', still);
      setHeld(null);
    };
    const up = () => { dragged.current = on; stop(); };
    el.addEventListener('pointermove', moved);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', stop);
    el.addEventListener('touchmove', still, { passive: false });
  };
  const keys = (e: KeyboardEvent, i: number, s: Shot) => {
    const step = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : 0;
    if (step && (e.altKey || e.metaKey || e.shiftKey)) {
      e.preventDefault();
      const to = Math.max(0, Math.min(shots.length - 1, i + step));
      move(s.key, to);
      setTold(`Photo is now ${to + 1} of ${shots.length}`);
      requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>(`[data-shot="${s.key}"] button`)?.focus());
    } else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); change((all) => all.filter((x) => x.key !== s.key)); }
  };
  const shown = shots.find((s) => s.key === open);
  return (
    <div class={cx('field photos', error && 'bad')}>
      <ul ref={grid} class={cx(over && 'over', held && 'holding')}
        onDragOver={(e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); setOver(true); } }} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
        onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer?.files); }}>
        {shots.map((s, i) => (
          <li key={s.key} data-shot={s.key} class={cx(s.state, held === s.key && 'held', i === 0 && 'main')}>
            <button type="button" aria-label={`Photo ${i + 1} of ${shots.length}${s.caption ? `: ${s.caption}` : ''}${s.state === 'failed' ? `. ${s.problem}` : s.state === 'sending' ? '. Uploading' : ''}.${shots.length > 1 ? ' Shift and the arrow keys move it.' : ''}`} aria-invalid={s.state === 'failed' || undefined} aria-describedby={error ? said : undefined} onClick={(e) => { if (dragged.current && e.detail) dragged.current = false; else setOpen(s.key); }} onPointerDown={(e) => grab(e, s.key)} onKeyDown={(e) => keys(e, i, s)}>
              {s.preview || s.url ? <img src={s.preview ?? small(s.url!, 360)} alt="" draggable={false} /> : <Icon name="photo" />}
              {s.state === 'sending' ? <span class="spin" /> : null}{s.state === 'failed' ? <span class="fail"><Icon name="alert" size={18} />Didn’t upload</span> : null}
            </button>
            {i === 0 ? <em>Main photo</em> : null}
          </li>
        ))}
        {shots.length < MAX ? <li class="add"><button type="button" disabled={disabled} aria-invalid={(error && !failed) || undefined} aria-describedby={error ? said : undefined} onClick={() => input.current?.click()}><Icon name="plus" /><span>{shots.length ? 'Add photos' : 'Add photos, or drop them here'}</span></button></li> : null}
      </ul>
      <input ref={input} type="file" accept="image/*,.heic,.heif" multiple hidden aria-label="Add photos" onChange={(e) => { take(e.currentTarget.files); e.currentTarget.value = ''; }} />
      {error ? <p class="err" id={said}>{error}</p> : null}
      <p class="hint">{shots.length > 1 ? 'Drag to change the order. The first is the one shoppers see in lists.' : 'Good light and a plain background work best. Show the size next to something familiar.'}</p>
      <span class="sr" role="status">{told}</span>
      {shown ? (
        <Dialog title={`Photo ${shots.indexOf(shown) + 1}`} onClose={() => setOpen(null)} foot={<><Button kind="plain" icon="trash" class="red" onClick={() => { change((all) => all.filter((s) => s.key !== shown.key)); setOpen(null); }}>Remove</Button><span class="grow" />{shots[0] !== shown ? <Button onClick={() => { move(shown.key, 0); setOpen(null); }}>Make it the main photo</Button> : null}<Button kind="main" onClick={() => setOpen(null)}>Done</Button></>}>
          <div class="shot">{shown.preview || shown.url ? <img src={shown.url ? small(shown.url, 1200) : shown.preview} alt="" /> : null}</div>
          {shown.state === 'failed' ? <p class="err" role="alert">{shown.problem} {shown.source ? <button type="button" class="link" onClick={() => again(shown)}>Try again</button> : null}</p> : null}
          <Field label="Describe the photo" optional hint="Read aloud to shoppers who can’t see it.">{(a) => <Input {...a} value={shown.caption} onValue={(caption) => change((all) => all.map((s) => (s.key === shown.key ? { ...s, caption } : s)))} maxLength={200} placeholder="Brass lamp on a wooden table, lit" />}</Field>
        </Dialog>
      ) : null}
    </div>
  );
}

// One picture: a logo or a banner
export function OnePhoto({ picture, onPicture, onBusy, label, hint, error, wide }: { picture: Picture | null; onPicture: (p: Picture | null) => void; onBusy?: (busy: boolean) => void; label: string; hint: string; error?: string; wide?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<string | true | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const take = async (list: Iterable<File> | null | undefined) => {
    const file = picturesOf(list)[0];
    if (!file) return;
    setBusy(true);
    onBusy?.(true);
    setProblem(null);
    try {
      const made = await shrink(file);
      setBusy(made.preview);
      onPicture(((await sendPicture(made.blob, made.width, made.height)) as { file: Picture }).file);
    } catch (err) {
      setProblem((err as Error).message);
    }
    setBusy(null);
    onBusy?.(false);
  };
  const src = typeof busy === 'string' ? busy : picture ? small(picture.url, wide ? 1200 : 320) : null;
  return (
    <div class={cx('field one', wide && 'wide', (problem || error) && 'bad')} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void take(e.dataTransfer?.files); }}>
      <span class="label">{label}<span class="opt"> Optional</span></span>
      <div><button type="button" class="pic" onClick={() => input.current?.click()} aria-label={picture ? `Change ${label.toLowerCase()}` : `Add ${label.toLowerCase()}`}>{src ? <img src={src} alt="" /> : <Icon name="plus" />}{busy ? <span class="spin" /> : null}</button>
        <div class="btns"><Button small label={`${picture ? 'Change' : 'Add'} ${label.toLowerCase()}`} onClick={() => input.current?.click()} busy={Boolean(busy)}>{picture ? 'Change' : 'Add'}</Button>{picture ? <Button small kind="plain" label={`Remove ${label.toLowerCase()}`} onClick={() => onPicture(null)}>Remove</Button> : null}</div></div>
      <input ref={input} type="file" accept="image/*,.heic,.heif" hidden aria-label={label} onChange={(e) => { void take(e.currentTarget.files); e.currentTarget.value = ''; }} />
      {problem || error ? <p class="err" role="alert">{problem ?? error}</p> : null}<p class="hint">{hint}</p>
    </div>
  );
}
