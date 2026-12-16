import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Graph, GraphError } from '../src/graph.ts';

type Call = { url: URL; accept: string | null; auth: string | null };
function fake(reply: (call: Call) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  const http = async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const call = { url: new URL(String(input)), accept: headers.get('accept'), auth: headers.get('authorization') };
    calls.push(call);
    const { status = 200, body } = reply(call);
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { calls, graph: new Graph('tok', 'https://graph.test/v1.0', http as typeof fetch) };
}
const event = (subject: string, start: string, joinUrl?: string) => ({ subject, start: { dateTime: start }, organizer: { emailAddress: { name: 'Ayşe' } }, onlineMeeting: joinUrl ? { joinUrl } : null });

test('lists online meetings newest first, once per recurring series', async () => {
  const { graph, calls } = fake(() => ({ body: { value: [event('Haftalık', '2026-12-16T10:00:00.0000000', 'https://j/1'), event('Yüz yüze', '2026-12-15T10:00:00'), event('Haftalık', '2026-12-09T10:00:00.0000000', 'https://j/1'), event('', '2026-12-08T10:00:00', 'https://j/2')] } }));
  assert.deepEqual(await graph.meetings(new Date('2026-12-16T12:00:00Z')), [
    { subject: 'Haftalık', start: '2026-12-16T10:00:00.000Z', organizer: 'Ayşe', joinUrl: 'https://j/1' },
    { subject: 'Adsız toplantı', start: '2026-12-08T10:00:00.000Z', organizer: 'Ayşe', joinUrl: 'https://j/2' },
  ]);
  assert.equal(calls[0].url.pathname, '/v1.0/me/calendarView');
  assert.equal(calls[0].auth, 'Bearer tok');
});

test('finds a meeting by its long link, or by the number in a short link', async () => {
  const { graph, calls } = fake(() => ({ body: { value: [{ id: 'M1' }] } }));
  assert.equal(await graph.meetingId("https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=a'b"), 'M1');
  assert.equal(calls[0].url.searchParams.get('$filter'), "JoinWebUrl eq 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_x/0?context=a''b'");
  await graph.meetingId('https://teams.microsoft.com/meet/123456789?p=abc');
  assert.equal(calls[1].url.searchParams.get('$filter'), "joinMeetingIdSettings/joinMeetingId eq '123456789'");
});

test('an unknown meeting is a clear error', async () => {
  const { graph } = fake(() => ({ body: { value: [] } }));
  await assert.rejects(graph.meetingId('https://j/none'), (e) => e instanceof GraphError && e.status === 404);
});

test('reads the text with speakers, and without them when the admin hides speaker names', async () => {
  const ok = fake(() => ({ body: 'WEBVTT' }));
  assert.deepEqual(await ok.graph.transcriptText('M/1', 'T1'), { text: 'WEBVTT', speakers: true });
  assert.equal(ok.calls[0].url.pathname, '/v1.0/me/onlineMeetings/M%2F1/transcripts/T1/content');
  assert.equal(ok.calls[0].accept, 'text/vtt');
  const hidden = fake((c) => (c.accept === 'text/vtt' ? { status: 403, body: { error: { code: 'Forbidden', message: 'x', innerError: { code: 'SpeakerAttributionNotAllowed' } } } } : { body: 'düz' }));
  assert.deepEqual(await hidden.graph.transcriptText('M1', 'T1'), { text: 'düz', speakers: false });
});

test('a tenant that blocks Graph transcripts gets an explanation that names the setting', async () => {
  const { graph } = fake(() => ({ status: 403, body: { error: { code: 'Forbidden', message: 'x', innerError: { code: 'GraphAccessToTranscriptsDisabled' } } } }));
  await assert.rejects(graph.transcripts('M1'), (e) => e instanceof GraphError && e.status === 403 && /yönetici/.test(e.message));
});

test('lists transcripts newest first', async () => {
  const { graph } = fake(() => ({ body: { value: [{ id: 'a', createdDateTime: '2026-12-01T10:00:00Z' }, { id: 'b', createdDateTime: '2026-12-08T10:00:00Z' }] } }));
  assert.deepEqual((await graph.transcripts('M1')).map((t) => t.id), ['b', 'a']);
});
