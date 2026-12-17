import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { createAuth } from '../server/auth.ts';
import type { NotesError } from '../server/notesCore.ts';

const tenantId = '11111111-1111-4111-8111-111111111111';
const clientId = '22222222-2222-4222-8222-222222222222';
const { publicKey, privateKey } = await generateKeyPair('RS256');
const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256' }] });

async function token(claims: Record<string, unknown> = {}, { aud = clientId, iss = `https://login.microsoftonline.com/${tenantId}/v2.0`, exp = '5m' } = {}) {
  return new SignJWT({ tid: tenantId, oid: 'user-oid-1', name: 'Ece Yılmaz', ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' }).setIssuer(iss).setAudience(aud).setIssuedAt().setExpirationTime(exp).sign(privateKey);
}
const req = (headers: Record<string, string>) => ({ headers });
const is401 = (e: NotesError) => e.status === 401;
const auth = createAuth({ tenantId, audiences: [clientId, `api://notes.example.test/${clientId}`], jwks, admins: ['admin-oid'] });

test('a valid Teams SSO token identifies the user by a hashed tenant and object id', async () => {
  const who = await auth(req({ authorization: `Bearer ${await token()}` }));
  assert.equal(who.name, 'Ece Yılmaz');
  assert.match(who.userKey, /^[0-9a-f]{32}$/);
  assert.equal(who.admin, false);
  const again = await auth(req({ authorization: `Bearer ${await token({ name: 'Other' })}` }));
  assert.equal(again.userKey, who.userKey, 'same user, same key');
});

test('the sign-in address is kept for mail drafts, and anything that is not an address is ignored', async () => {
  const mail = async (claims: Record<string, unknown>) => (await auth(req({ authorization: `Bearer ${await token(claims)}` }))).email;
  assert.equal(await mail({ preferred_username: 'Ece@Example.test' }), 'ece@example.test');
  assert.equal(await mail({ upn: 'ece@example.test' }), 'ece@example.test', 'older tokens');
  assert.equal(await mail({ unique_name: 'ece@example.test' }), 'ece@example.test', 'older tokens without upn');
  assert.equal(await mail({ email: 'ece.yilmaz@example.test', preferred_username: 'u1@example.test' }), 'ece.yilmaz@example.test');
  for (const bad of [undefined, 'ece', 'ece_mail.com#EXT#@example.test', 'a@b.test?bcc=x@y.test', 'a@b.test,c@d.test']) assert.equal(await mail({ preferred_username: bad }), undefined, String(bad));
});

test('v1 issuer and the api:// audience are accepted; admins are recognised by object id', async () => {
  const who = await auth(req({ authorization: `Bearer ${await token({ oid: 'admin-oid' }, { iss: `https://sts.windows.net/${tenantId}/`, aud: `api://notes.example.test/${clientId}` })}` }));
  assert.equal(who.admin, true);
});

test('wrong tenant, wrong audience, expired or missing tokens are rejected with 401', async () => {
  const other = '99999999-9999-4999-8999-999999999999';
  await assert.rejects(auth(req({ authorization: `Bearer ${await token({ tid: other }, { iss: `https://login.microsoftonline.com/${other}/v2.0` })}` })), is401);
  await assert.rejects(auth(req({ authorization: `Bearer ${await token({}, { aud: 'someone-else' })}` })), is401);
  await assert.rejects(auth(req({ authorization: `Bearer ${await token({}, { exp: '-1m' })}` })), is401);
  await assert.rejects(auth(req({})), is401);
  await assert.rejects(auth(req({ authorization: 'Bearer not-a-jwt' })), is401);
});

test('dev identity headers work only when dev auth is on', async () => {
  const headers = { 'x-dev-user': 'browser-user-1234', 'x-dev-name': encodeURIComponent('Tarayıcı Ece') };
  await assert.rejects(auth(req(headers)), is401);
  const dev = createAuth({ tenantId, audiences: [clientId], jwks, admins: ['browser-user-1234'], devAuth: true });
  const who = await dev(req(headers));
  assert.equal(who.name, 'Tarayıcı Ece');
  assert.equal(who.admin, true);
});

test('dev auth is refused in production', () => {
  assert.throws(() => createAuth({ tenantId, audiences: [clientId], devAuth: true, production: true }), /production/);
});

test('without SSO settings and without dev auth, auth refuses to start', () => {
  assert.throws(() => createAuth({ audiences: [] }), /ENTRA/);
});
