// What sellers type and what's in their spreadsheets: numbers in any country's way, files in any encoding
import { afterEach, describe, expect, it } from 'vitest';
import { cellOf, inGrams, matchColumns, parseCsv, partedBy, textOf } from '../../seller-area/lib/csv';
import { digits, num, plain, plainNumber, useLocale, sellOn, TheStore, theStore } from '../../seller-area/lib/format';

afterEach(() => useLocale('en-US', 'USD'));

describe('a number as people type it', () => {
  it.each([
    ['25', '25'], ['25.50', '25.5'], [' 25,50 ', '25.5'], ['.5', '0.5'], ['5.', '5'], ['1,200', '1200'], ['1,234.50', '1234.5'], ['1.234,50', '1234.5'], ['1 234,50', '1234.5'], ['1’234.50', '1234.5'],
    ['1,234,567', '1234567'], ['1.234.567', '1234567'], ['1,00,000', '100000'], ['0,125', '0.125'], ['1.500', '1.5'], ['1\u00a0200', '1200'], ['', ''],
  ])('reads %j in the US as %j', (typed, is) => expect(digits(typed)).toBe(is));
  it.each([['1.500', '1500'], ['1,500', '1.5'], ['25,5', '25.5'], ['25.5', '25.5'], ['0.125', '0.125'], ['1.120,00', '1120'], ['1,120.00', '1120']])('reads %j in Germany as %j', (typed, is) => {
    useLocale('de-DE', 'EUR');
    expect(digits(typed)).toBe(is);
  });
  it.each(['abc', '-5', '12 USD', '1,2,3', '12,,5', '1.234,567.89', '1e5', '1/2', '.', ','])('leaves %j for the server to refuse', (typed) => {
    expect(digits(typed)).toBe(typed);
    expect(num(typed)).toBeNull();
  });
  it('shows a number the way it can be read again', () => {
    for (const locale of ['en-US', 'de-DE', 'fr-FR', 'de-CH', 'en-IN', 'ja-JP', 'pt-BR']) {
      useLocale(locale, 'EUR');
      for (const n of [25, 25.5, 0.99, 1200, 1234.56]) expect(num(plain(n))).toBe(n);
      for (const n of [0.125, 1.5, 12.3456]) expect(num(plainNumber(n))).toBe(n);
    }
    useLocale('de-DE', 'EUR');
    expect(plain(25.5)).toBe('25,50');
  });
});

describe('a spreadsheet', () => {
  it('reads prices with their currency, and commas as cents where semicolons part the cells', () => {
    expect(['$1,200.00', '85 EUR', '€ 85,50', 'USD 12.5', '£9.99'].map((c) => cellOf('price', c))).toEqual(['1200', '85', '85.5', '12.5', '9.99']);
    expect(partedBy('Name;Price\nLamp;1,250')).toBe(';');
    expect(cellOf('weight', '1,250', ',')).toBe('1.25');
    expect(cellOf('weight', '1,250')).toBe('1250');
    expect(cellOf('name', 'Lamp, 1,250')).toBe('Lamp, 1,250');
  });
  it('changes a column in grams to the store’s unit', () => {
    const head = ['Title', 'Variant Grams'];
    expect(inGrams(head[matchColumns(head).weight])).toBe(true);
    expect(['Weight (g)', 'weight', 'Shipping weight'].map(inGrams)).toEqual([true, false, false]);
    expect(cellOf('weight', '1400', undefined, 'lb')).toBe('3.0865');
    expect(cellOf('weight', '1400', undefined, 'kg')).toBe('1.4');
    expect(cellOf('weight', '0', undefined, 'lb')).toBe('');
    expect(cellOf('weight', 'heavy', undefined, 'lb')).toBe('heavy');
  });
  it('keeps accents, whatever Excel saved the file as', () => {
    const bytes = (...b: number[]) => new Uint8Array(b).buffer;
    expect(textOf(new TextEncoder().encode('Café, señor').buffer as ArrayBuffer)).toBe('Café, señor');
    expect(textOf(bytes(0x43, 0x61, 0x66, 0xe9))).toBe('Café');
    expect(textOf(bytes(0xff, 0xfe, 0x43, 0, 0xe9, 0))).toBe('Cé');
    expect(parseCsv('\ufeffName;Text\r\n"A ""big"" one";"two\nlines"\r\n;\r\n')).toEqual([['Name', 'Text'], ['A "big" one', 'two\nlines']]);
  });
});

describe('the store’s name', () => {
  it('reads well when the store has none yet', () => {
    const [named, none] = [{ store: { name: 'Boardwalk' } }, { store: { name: '' } }];
    expect([sellOn(named), TheStore(named), theStore(named)]).toEqual(['Sell on Boardwalk', 'Boardwalk', 'Boardwalk']);
    expect([sellOn(none), sellOn(undefined), TheStore(none), theStore(none)]).toEqual(['Sell with us', 'Sell with us', 'The store', 'the store']);
  });
});
