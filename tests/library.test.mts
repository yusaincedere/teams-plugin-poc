import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fold, marks, ribbon, searchTerms, snippet } from '../server/search.ts';
import { dayLabel, groupByDay } from '../src/notes/format.ts';

test('search ignores case and Turkish letters, and keeps text positions', () => {
  assert.equal(fold('İSTANBUL Işık ŞÇĞÜÖ'), 'istanbul isik scguo');
  assert.equal(fold('İı').length, 2);
  assert.deepEqual(searchTerms('  Ödeme   servisi '), ['odeme', 'servisi']);
  assert.deepEqual(searchTerms('   '), []);
});

test('matches are marked in the original spelling', () => {
  assert.deepEqual(marks('Yeni Ödeme akışı', ['odeme']), [['Yeni ', false], ['Ödeme', true], [' akışı', false]]);
  assert.deepEqual(marks('aab', ['aa', 'ab']), [['aab', true]], 'overlapping matches join');
  assert.deepEqual(marks('metin', []), [['metin', false]]);
});

test('a snippet shows the text around the first match', () => {
  const text = `${'giriş '.repeat(40)}kritik hata ${'sonuç '.repeat(40)}`;
  const s = snippet(text, ['hata']);
  assert.match(s, /^….*kritik hata.*…$/);
  assert.ok(s.length < 170, String(s.length));
  assert.equal(snippet('kısa metin', ['metin']), 'kısa metin');
});

test('the ribbon gives each slice to whoever spoke most in it', () => {
  const seg = (speaker: number, offsetMs: number, durationMs: number) => ({ speaker, offsetMs, durationMs });
  assert.deepEqual(ribbon([seg(0, 0, 50), seg(1, 50, 25)], 100, 4), [0, 0, 1, -1]);
  assert.deepEqual(ribbon([], 100, 3), [-1, -1, -1]);
  assert.deepEqual(ribbon([seg(0, 0, 10)], 0, 2), [-1, -1], 'no length yet');
});

test('recordings are grouped by day, newest first', () => {
  const now = new Date(2026, 11, 16, 12);
  const at = (d: number, h = 9, m = 11) => new Date(2026, m, d, h).toISOString();
  assert.equal(dayLabel(at(16), now), 'Bugün');
  assert.equal(dayLabel(at(15, 23), now), 'Dün');
  assert.equal(dayLabel(at(13), now), '13 Aralık Pazar');
  assert.equal(dayLabel(new Date(2025, 0, 5, 9).toISOString(), now), '5 Ocak 2025 Pazar');
  const groups = groupByDay([{ startedAt: at(16, 11) }, { startedAt: at(16, 9) }, { startedAt: at(13) }], now);
  assert.deepEqual(groups.map(([label, items]) => [label, items.length]), [['Bugün', 2], ['13 Aralık Pazar', 1]]);
});
