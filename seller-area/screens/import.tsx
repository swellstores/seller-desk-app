import { useCallback, useRef, useState } from 'preact/hooks';
import { FORM, send, stale } from '../lib/api';
import { cellOf, COLUMNS, inGrams, matchColumns, parseCsv, partedBy, textOf, toCsv, type ColumnId } from '../lib/csv';
import { save } from '../lib/save';
import { count, plural } from '../lib/format';
import { to, useGuard } from '../lib/router';
import type { Errors } from '../types';
import { Icon } from '../ui/icons';
import { Button, Confirm, cx, Field, Notice, Select, useTold, type Ask } from '../ui/kit';
import { Title, useArea } from '../app';

const MAX = 1000;
interface Result { row: number; ok: boolean; made?: boolean; name: string; said: string[]; id?: string }

export function Import() {
  const { me } = useArea();
  const [file, setFile] = useState<{ name: string; head: string[]; rows: string[][]; mark?: string } | null>(null);
  const [map, setMap] = useState<Record<ColumnId, number> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [state, setState] = useState<'ready' | 'running' | 'done'>('ready');
  const [asking, setAsking] = useState<{ ask: Ask; answer: (yes: boolean) => void } | null>(null);
  const stop = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const leave = useCallback(() => new Promise<boolean>((done) => setAsking({ ask: { title: 'Stop the import?', text: 'Rows already read stay. The rest won’t be added.', yes: 'Stop and leave', no: 'Keep going', danger: true }, answer: (yes) => { setAsking(null); if (yes) stop.current = true; done(yes); } })), []);
  useGuard(state === 'running' ? leave : null);

  const take = async (f: File | undefined) => {
    if (!f) return;
    setProblem(null);
    setResults([]);
    setState('ready');
    if (/\.(xlsx?|numbers|ods)$/i.test(f.name)) return setProblem('Save the spreadsheet as CSV first, then choose that file. In Excel: File, Save As, CSV UTF-8.');
    if (f.size > 5_000_000) return setProblem('This file is over 5 MB. Split it into smaller ones.');
    const text = textOf(await f.arrayBuffer());
    const [head, ...rows] = parseCsv(text);
    if (!head || !rows.length) return setProblem('This file has no rows. The first line should name the columns, with one item on each line after it.');
    if (rows.length > MAX) return setProblem(`This file has ${count(rows.length)} rows. Import up to ${count(MAX)} at a time.`);
    setFile({ name: f.name, head, rows, mark: partedBy(text) === ';' ? ',' : undefined });
    setMap(matchColumns(head));
  };
  const grams = map && inGrams(file?.head[map.weight]);
  const rowOf = (r: string[]) => Object.fromEntries(COLUMNS.map((c) => [c.id, map![c.id] >= 0 ? cellOf(c.id, r[map![c.id]] ?? '', file!.mark, grams ? me.store.weight_unit : undefined) : '']));
  const run = async () => {
    setState('running');
    setResults([]);
    stop.current = false;
    const size = map!.images >= 0 ? 2 : 5;
    const rows = file!.rows;
    const id = crypto.randomUUID();
    for (let i = 0; i < rows.length && !stop.current; i += size) {
      const part = rows.slice(i, i + size).map((r, k) => Object.assign(rowOf(r), { key: `${id}-${i + k}` }));
      let r = await send<{ results: ({ id: string; made: boolean; notes: string[] } | { errors: Errors })[] }>('import', { rows: part }, 60_000);
      // too many at once, or the connection dropped: the server finds what a row's key has made, so asking twice is safe
      for (let n = 0; r.errors && (r.lost || r.busy) && n < 3 && !stop.current; n++) { await new Promise((ok) => setTimeout(ok, 4000 * (n + 1))); r = await send('import', { rows: part }, 60_000); }
      const got = r;
      setResults((all) => [...all, ...part.map((p, k): Result => {
        const one = got.errors ? { errors: { [FORM]: got.errors[FORM] ?? 'Not added.' } } : got.results[k]!;
        const name = p.name || p.sku || 'No name';
        return 'errors' in one && one.errors ? { row: i + k + 2, ok: false, name, said: Object.entries(one.errors).map(([k, said]) => { const column = COLUMNS.find((c) => c.id === k)?.label; return column ? `${column}: ${said}` : said; }) } : { row: i + k + 2, ok: true, made: (one as { made: boolean }).made, name, said: (one as { notes: string[] }).notes, id: (one as { id: string }).id };
      })]);
      if (got.errors) break;
    }
    setState('done');
    stale('listings', 'home');
  };
  const template = () => save('listings.csv', toCsv([COLUMNS.map((c) => c.label), ['LAMP-1', 'Brass anchor lamp', 'Solid brass, made by hand. 30 cm tall.', '', '85', '', '12', '1.4', 'https://example.com/lamp.jpg']]));
  const failed = results.filter((r) => !r.ok);
  const noted = results.filter((r) => r.ok && r.said.length);
  const mapped = map && (map.name >= 0 || map.sku >= 0);
  const total = [[results.filter((r) => r.made).length, 'added'], [results.filter((r) => r.ok && !r.made).length, 'updated'], [failed.length, 'not added']].filter(([n]) => n).map(([n, w]) => `${count(n as number)} ${w}`).join(', ');
  const unread = state === 'done' ? file!.rows.slice(results.length) : [];
  const heading = unread.length ? `Stopped after ${plural(results.length, 'row')}` : 'Done';
  useTold(state === 'done' ? `${heading}. ${total}.` : null, true);
  return (
    <>
      <Title back={{ href: to('listings'), label: 'Listings' }}>Import listings</Title>
      {!file ? (
        <>
          <p class="lead">Add many items at once from a spreadsheet saved as CSV. They come in as drafts, so you can check them before they go on sale. A row with a SKU you already use updates that listing.</p>
          <button type="button" class="drop" onClick={() => input.current?.click()} onDragOver={(e) => { e.preventDefault(); e.currentTarget.classList.add('over'); }} onDragLeave={(e) => e.currentTarget.classList.remove('over')} onDrop={(e) => { e.preventDefault(); e.currentTarget.classList.remove('over'); void take(e.dataTransfer?.files[0]); }}><Icon name="file" size={28} /><strong>Choose a CSV file</strong><span>or drop it here</span></button>
          {problem ? <p class="err" role="alert">{problem}</p> : null}
          <p class="hint">Not sure how to set it up? <button type="button" class="link" onClick={template}>Download an example</button> with every column.</p>
        </>
      ) : state === 'ready' ? (
        <>
          <p class="sub"><Icon name="file" /><strong>{file.name}</strong><span>{plural(file.rows.length, 'row')}</span><button type="button" class="link" onClick={() => { setFile(null); setMap(null); }}>Choose another</button></p>
          <section class="block"><header><h2>Match the columns</h2></header>
            <div class="matches">{COLUMNS.map((c) => <Field key={c.id} label={c.label} hint={map![c.id] >= 0 ? <span class="one">{file.rows.map((r) => r[map![c.id]]).find(Boolean) ?? 'Empty'}{c.id === 'weight' && grams && me.store.weight_unit !== 'g' ? ` (grams, changed to ${me.store.weight_unit})` : ''}</span> : undefined}>{(a) => <Select {...a} class={map![c.id] < 0 ? 'unset' : ''} value={String(map![c.id])} onValue={(v) => setMap((m) => ({ ...m!, [c.id]: Number(v) }))} options={[{ id: '-1', name: 'Not in this file' }, ...file.head.map((h, i) => ({ id: String(i), name: h || `Column ${i + 1}` }))]} />}</Field>)}</div>
          </section>
          {mapped ? null : <Notice tone="warn">Match at least the name or the SKU.</Notice>}
          {map!.sku < 0 ? <Notice>Without SKUs every row becomes a new listing, so importing this file twice adds everything twice.</Notice> : null}
          <div class="btns"><Button kind="main" disabled={!mapped} onClick={() => void run()}>Import {plural(file.rows.length, 'row')}</Button></div>
        </>
      ) : (
        <>
          <section class="panel progress">
            <h2>{state === 'running' ? `Reading row ${count(Math.min(results.length + 1, file.rows.length))} of ${count(file.rows.length)}` : heading}</h2>
            <div class="meter" role="progressbar" aria-label="Rows read" aria-valuemin={0} aria-valuemax={file.rows.length} aria-valuenow={results.length}><i style={{ width: `${(results.length / file.rows.length) * 100}%` }} /></div>
            <p>{[total, unread.length && `${count(unread.length)} not read`].filter(Boolean).join(', ') || 'Starting…'}</p>
            <div class="btns">{state === 'running' ? <Button onClick={() => { stop.current = true; }}>Stop</Button> : <><Button kind="main" href={to('listings', { tab: 'draft' })}>See the drafts</Button>{failed.length || unread.length ? <Button icon="save" onClick={() => save('not-added.csv', toCsv([[...file.head, 'What went wrong'], ...failed.map((f) => [...file.rows[f.row - 2]!, f.said.join(' ')]), ...unread.map((r) => [...r, 'The import was stopped before this row.'])]))}>Download the rows not added</Button> : null}</>}</div>
          </section>
          {failed.length || noted.length ? <section class="block"><header><h2>To look at</h2></header><ul class="problems">{[...failed, ...noted].sort((a, b) => a.row - b.row).slice(0, 200).map((r) => <li key={r.row} class={cx(!r.ok && 'bad')}><span>Row {r.row}</span><div><strong>{r.id ? <a href={to(`listings/${r.id}`)}>{r.name}</a> : r.name}</strong><p>{r.said.join(' ')}</p></div></li>)}</ul></section> : null}
        </>
      )}
      <input ref={input} type="file" accept=".csv,text/csv,.tsv,.txt,.xlsx,.xls" hidden aria-label="CSV file" onChange={(e) => { void take(e.currentTarget.files?.[0]); e.currentTarget.value = ''; }} />
      {asking ? <Confirm ask={asking.ask} onAnswer={asking.answer} /> : null}
    </>
  );
}
