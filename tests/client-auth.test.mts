import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ssoWithTestFallback } from '../src/notes/auth.ts';

const jwt = (exp: number) => `x.${btoa(JSON.stringify({ exp })).replace(/=+$/, '')}.y`;

test('uses the Teams SSO token when Teams issues one', async () => {
  const source = ssoWithTestFallback(async () => jwt(Date.now() / 1000 + 3600), { id: 'teams-user-1', name: 'Ece' }, async () => true);
  const { headers, test: isTest } = await source.resolve();
  assert.match(headers.Authorization, /^Bearer x\./);
  assert.equal(isTest, false);
});

test('falls back to the Teams context identity only when the server allows test sign-in', async () => {
  const fail = async () => { throw new Error('no app registration'); };
  const allowed = ssoWithTestFallback(fail, { id: 'teams-user-1', name: 'Ece Yılmaz' }, async () => true);
  const r = await allowed.resolve();
  assert.equal(r.test, true);
  assert.equal(r.headers['X-Dev-User'], 'teams-user-1');
  assert.equal(decodeURIComponent(r.headers['X-Dev-Name']), 'Ece Yılmaz');
  const refused = ssoWithTestFallback(fail, { id: 'teams-user-1', name: 'Ece' }, async () => false);
  await assert.rejects(refused.resolve(), /no app registration/);
});
