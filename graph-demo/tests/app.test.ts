// The whole app against a stand-in for Microsoft's sign-in and Graph.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { after, before, test } from 'node:test';
import { createApp } from '../src/server.ts';
import { startFakeMicrosoft } from './fake-microsoft.ts';

let microsoft: Awaited<ReturnType<typeof startFakeMicrosoft>>;
let app: ReturnType<typeof createApp>;
let base = '';
before(async () => {
  microsoft = await startFakeMicrosoft();
  app = createApp({ tenantId: 'tenant-1', clientId: 'client-1', loginBase: microsoft.url, graphBase: `${microsoft.url}/v1.0` });
  await new Promise<void>((done) => app.listen(0, '127.0.0.1', done));
  base = `http://localhost:${(app.address() as { port: number }).port}`;
});
after(() => { app.close(); microsoft.close(); });

const get = (path: string, cookie = '', headers = {}) => fetch(base + path, { redirect: 'manual', headers: { cookie, ...headers } });
async function signIn() {
  const start = await get('/auth/login');
  const cookie = start.headers.get('set-cookie')!.split(';')[0];
  const authorize = new URL(start.headers.get('location')!);
  const back = await fetch(authorize, { redirect: 'manual' });
  const callback = new URL(back.headers.get('location')!);
  return { cookie, authorize, callback, done: await get(callback.pathname + callback.search, cookie) };
}

test('signs in without a secret, then goes from meeting to readable text', async () => {
  const { cookie, authorize, done } = await signIn();
  assert.equal(authorize.pathname, '/tenant-1/oauth2/v2.0/authorize');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.match(authorize.searchParams.get('scope')!, /OnlineMeetingTranscript\.Read\.All/);
  assert.equal(done.status, 302);
  const sent = microsoft.tokenRequests.at(-1)!;
  assert.equal(sent.get('client_secret'), null);
  assert.equal(createHash('sha256').update(sent.get('code_verifier')!).digest('base64url'), authorize.searchParams.get('code_challenge'));

  const session = (done.headers.get('set-cookie') ?? cookie).split(';')[0];
  assert.deepEqual(await (await get('/api/me', session)).json(), { configured: true, name: 'Ayşe Demir' });
  const meetings = await (await get('/api/meetings', session)).json() as Array<{ joinUrl: string }>;
  const { meetingId, transcripts } = await (await get(`/api/transcripts?join=${encodeURIComponent(meetings[0].joinUrl)}`, session)).json() as { meetingId: string; transcripts: Array<{ id: string }> };
  const text = await (await get(`/api/text?meeting=${meetingId}&transcript=${transcripts[0].id}`, session)).json() as { speakers: boolean; turns: Array<{ speaker: string; text: string }> };
  assert.equal(text.speakers, true);
  assert.equal(text.turns[0].speaker, 'Ayşe Demir');
  assert.match(text.turns[0].text, /ödeme servisi/);
});

test('refuses data without sign-in, a forged callback, and a foreign host name', async () => {
  assert.equal((await get('/api/meetings')).status, 401);
  const { cookie } = await signIn();
  assert.equal((await get('/auth/callback?code=x&state=forged', cookie)).status, 400);
  assert.equal((await get('/auth/callback?code=x&state=undefined')).status, 400);
  const { request } = await import('node:http');
  const status = await new Promise((done) => request(`${base}/api/me`, { headers: { host: 'evil.example' } }, (r) => { r.resume(); done(r.statusCode); }).end());
  assert.equal(status, 403);
});

test('shows why Microsoft refused the sign-in', async () => {
  const start = await get('/auth/login');
  const cookie = start.headers.get('set-cookie')!.split(';')[0];
  const state = new URL(start.headers.get('location')!).searchParams.get('state');
  const page = await get(`/auth/callback?error=access_denied&error_description=${encodeURIComponent('AADSTS65001: <b>consent</b>')}&state=${state}`, cookie);
  assert.equal(page.status, 400);
  const html = await page.text();
  assert.match(html, /AADSTS65001/);
  assert.doesNotMatch(html, /<b>consent/);
});

test('signing out forgets the token', async () => {
  const { done, cookie } = await signIn();
  const session = (done.headers.get('set-cookie') ?? cookie).split(';')[0];
  assert.equal((await fetch(`${base}/auth/logout`, { method: 'POST', headers: { cookie: session } })).status, 204);
  assert.equal((await get('/api/meetings', session)).status, 401);
});

test('without settings it says so instead of sending anyone to Microsoft', async () => {
  const bare = createApp({ tenantId: '', clientId: '', loginBase: microsoft.url, graphBase: microsoft.url });
  await new Promise<void>((done) => bare.listen(0, '127.0.0.1', done));
  const url = `http://localhost:${(bare.address() as { port: number }).port}`;
  assert.deepEqual(await (await fetch(`${url}/api/me`)).json(), { configured: false, name: '' });
  assert.equal((await fetch(`${url}/auth/login`, { redirect: 'manual' })).status, 503);
  bare.close();
});
