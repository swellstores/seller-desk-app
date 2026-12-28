// One change at a time to a seller's order. Swell checks a unique field again while it holds a lock on the value, so of
// two records with the same key only one is made: whoever makes it goes first and the other waits. (`unique` on a field
// an app adds to a Swell record isn't enforced, so a shipment can't carry the guard itself.)
import type { StoreApi } from './store-api';
import { APP_ID, isDuplicate, resultsOf } from './util';

const LOCKS = `/apps/${APP_ID}/locks`;
const STALE_MS = 20_000; // a function has 10 seconds, so whoever held it longer has died
const PATIENCE_MS = 3_500; // what's left of the 10 seconds is for the work itself

export class Busy extends Error {
  constructor() { super('Another change is being saved'); }
}

// Where the answer doesn't have to wait for the lock's end, the app's frontend gives a way to finish after it
let finish: ((work: Promise<unknown>) => void) | null = null;
export const finishAfterAnswer = (f: typeof finish) => { finish = f; };

export async function withLock<T>(swell: StoreApi, key: string, work: () => Promise<T>): Promise<T> {
  const started = Date.now();
  let id = '';
  while (!id) {
    try {
      id = String((await swell.post(LOCKS, { key })).id);
    } catch (err) {
      if (!isDuplicate(err, 'key')) throw err;
      const held = resultsOf(await swell.get(LOCKS, { where: { key }, limit: 1 }))[0];
      if (held && Date.now() - Date.parse(held.date_created) > STALE_MS) await swell.delete(`${LOCKS}/${held.id}`);
      else if (Date.now() - started > PATIENCE_MS) throw new Busy();
      else await new Promise((r) => setTimeout(r, 250));
    }
  }
  try {
    return await work();
  } finally {
    // left behind, it goes stale by itself
    const gone = swell.delete(`${LOCKS}/${id}`).catch(() => null);
    if (finish) finish(gone); else await gone;
  }
}
