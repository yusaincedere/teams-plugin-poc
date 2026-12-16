import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jsonLines } from '../src/notes/json.ts';

const value = { name: 'Ece "E" : 5, true', list: [1, -2.5e3, null, false], empty: {}, none: [], 'true': 'x' };

test('every line keeps its text and depth, so the pieces put together are the same JSON', () => {
  const lines = jsonLines(value);
  assert.deepEqual(JSON.parse(lines.map((l) => l.parts.map((p) => p.text).join('')).join('\n')), value);
  assert.equal(lines[0].depth, 0);
  assert.equal(lines[1].depth, 1);
  assert.equal(lines[3].depth, 2);
});

test('keys and each kind of value are told apart, also when text looks like something else', () => {
  const kinds = jsonLines(value).flatMap((l) => l.parts).filter((p) => p.kind !== 'mark').map((p) => [p.kind, p.text]);
  assert.deepEqual(kinds, [
    ['key', '"name"'], ['string', '"Ece \\"E\\" : 5, true"'],
    ['key', '"list"'], ['number', '1'], ['number', '-2500'], ['null', 'null'], ['boolean', 'false'],
    ['key', '"empty"'], ['key', '"none"'], ['key', '"true"'], ['string', '"x"'],
  ]);
});

test('missing data is shown as null instead of breaking the page', () => {
  assert.deepEqual(jsonLines(undefined)[0].parts, [{ kind: 'null', text: 'null' }]);
});
