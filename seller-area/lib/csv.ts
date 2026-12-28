import { digits } from './format';

// The words of a file: Excel's older ways of saving CSV aren't UTF-8, and é or ñ would come out as something else
export function textOf(bytes: ArrayBuffer): string {
  const [a, b] = new Uint8Array(bytes);
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

// What parts the cells: commas, semicolons or tabs
export function partedBy(text: string): string {
  const outside = text.slice(0, text.search(/\r|\n|$/)).replace(/"[^"]*"/g, '');
  return [',', ';', '\t'].map((c) => [c, outside.split(c).length] as const).sort((a, b) => b[1] - a[1])[0]![0];
}

// Reading a spreadsheet saved as CSV: quoted cells with line breaks, a byte order mark
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^\ufeff/, '');
  const cut = partedBy(t);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const end = () => { row.push(cell); cell = ''; };
  const line = () => { end(); if (row.some((c) => c.trim())) rows.push(row.map((c) => c.trim())); row = []; };
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && !cell.trim()) { quoted = true; cell = ''; } else if (c === cut) end();
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; line(); } else cell += c;
  }
  if (cell || row.length) line();
  return rows;
}

export const COLUMNS = [
  { id: 'sku', label: 'SKU', also: ['sku', 'item sku', 'variant sku', 'product code', 'code', 'item number'] },
  { id: 'name', label: 'Name', also: ['name', 'title', 'product', 'product name', 'item', 'item name'] },
  { id: 'description', label: 'Description', also: ['description', 'body', 'body (html)', 'details', 'product description'] },
  { id: 'department', label: 'Department', also: ['department', 'category', 'type', 'product type', 'collection'] },
  { id: 'price', label: 'Price', also: ['price', 'variant price', 'amount', 'regular price', 'list price'] },
  { id: 'sale_price', label: 'Sale price', also: ['sale price', 'sale', 'discount price'] },
  { id: 'stock', label: 'Stock', also: ['stock', 'quantity', 'qty', 'inventory', 'variant inventory qty', 'on hand'] },
  { id: 'weight', label: 'Weight', also: ['weight', 'variant grams', 'shipping weight'] },
  { id: 'images', label: 'Photo addresses', also: ['images', 'image', 'photos', 'photo addresses', 'image src', 'image url', 'photo', 'image urls'] },
] as const;
export type ColumnId = (typeof COLUMNS)[number]['id'];

// Which of the file's columns is which, by their headings
export function matchColumns(head: string[]): Record<ColumnId, number> {
  const names = head.map((h) => h.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim());
  return Object.fromEntries(COLUMNS.map((c) => {
    for (const a of c.also) if (names.includes(a)) return [c.id, names.indexOf(a)];
    return [c.id, -1];
  })) as Record<ColumnId, number>;
}

// A cell of an import as the server reads it. Prices come with their currency (`$1,200.00`, `85 EUR`). `mark` is the one
// before the cents: where cells are parted by semicolons it's a comma, whatever the store's own is.
const GRAMS: Record<string, number> = { g: 1, kg: 1000, oz: 28.349523, lb: 453.59237 };
export function cellOf(id: ColumnId, cell: string, mark?: string, unit?: string): string {
  if (id === 'price' || id === 'sale_price') return digits(cell.replace(/\p{Sc}|\b[A-Z]{3}\b/gu, ''), mark);
  if (id === 'stock') return digits(cell, mark);
  if (id !== 'weight') return cell;
  const n = digits(cell, mark);
  // `unit`: the store's, when the file's column is in grams. A weight of 0 there is one nobody entered.
  return unit && Number(n) >= 0 ? (Number(n) ? String(Number((Number(n) / (GRAMS[unit] ?? 1)).toFixed(4))) : '') : n;
}
export const inGrams = (heading: string | undefined) => /\b(grams|g)\b/i.test(heading ?? '');

export const toCsv = (rows: string[][]) => `\ufeff${rows.map((r) => r.map((c) => (/[",\n\r]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n')}\r\n`;
