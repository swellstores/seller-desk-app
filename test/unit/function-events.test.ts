import { describe, expect, it } from 'vitest';

// @ts-expect-error import.meta.glob is Vite's
const functions: Record<string, { config?: SwellConfig }> = import.meta.glob('../../functions/*.ts', { eager: true });

// A store that installs the app refuses a function that listens to a record and to a record inside it (payment.succeeded and
// payment.refund.created): "Invalid event type". A push to our own store accepts it, so only an install shows it.
describe('function events', () => {
  for (const [file, { config }] of Object.entries(functions)) {
    const events = ((config?.model as { events?: string[] } | undefined)?.events ?? []).filter((e) => !e.includes('/')).map((e) => e.split('.'));
    if (!events.length) continue;
    it(`${file.split('/').pop()} doesn't mix a record's events with those of a record inside it`, () => {
      const roots = new Set(events.filter((e) => e.length === 2).map(([root]) => root));
      expect(events.filter((e) => e.length === 3 && roots.has(e[0])).map((e) => e.join('.'))).toEqual([]);
    });
  }
});
