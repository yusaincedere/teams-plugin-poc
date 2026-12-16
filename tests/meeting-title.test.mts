import assert from 'node:assert/strict';
import { test } from 'node:test';
import { meetingTitle } from '../src/notes/meetingTitle.ts';

test('the recording is named after the Teams meeting', async () => {
  assert.equal(await meetingTitle((done) => done(null, { details: { title: '  Ödeme servisi geçişi ' } })), 'Ödeme servisi geçişi');
});

test('a recording can still start when Teams does not give a title', async () => {
  assert.equal(await meetingTitle((done) => done({ errorCode: 1000 }, null)), '', 'permission missing');
  assert.equal(await meetingTitle((done) => done(null, { details: {} })), '', 'a call without a title');
  assert.equal(await meetingTitle((done) => done(null, null)), '');
  assert.equal(await meetingTitle(() => { throw new Error('not supported'); }), '');
  assert.equal(await meetingTitle(() => undefined, 10), '', 'Teams never answers');
});
