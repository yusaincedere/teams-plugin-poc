// Test stand-in for login.microsoftonline.com and Graph. Never used by the app itself.
import { createServer } from 'node:http';

const JOIN = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_demo%40thread.v2/0?context=%7b%7d';
const VTT = `WEBVTT

00:00:03.120 --> 00:00:06.900
<v Ayşe Demir>Herkese merhaba, bugün ödeme servisi geçişini konuşacağız.</v>

00:00:07.200 --> 00:00:10.000
<v Ayşe Demir>Önce mevcut durumu özetleyeyim.</v>

00:00:11.000 --> 00:00:15.400
<v Can Öz>Test ortamı hazır, yarın ilk denemeyi yapabiliriz.</v>
`;

export async function startFakeMicrosoft(port = 0) {
  const tokenRequests: URLSearchParams[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    const json = (body: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (url.pathname.endsWith('/authorize')) {
      const back = new URL(url.searchParams.get('redirect_uri')!);
      back.search = new URLSearchParams({ code: 'code-1', state: url.searchParams.get('state')! }).toString();
      res.writeHead(302, { Location: back.href });
      return res.end();
    }
    if (url.pathname.endsWith('/token')) {
      let body = '';
      for await (const chunk of req) body += chunk;
      tokenRequests.push(new URLSearchParams(body));
      const claims = Buffer.from(JSON.stringify({ name: 'Ayşe Demir' })).toString('base64url');
      return json({ access_token: 'token-1', expires_in: 3600, id_token: `h.${claims}.s` });
    }
    if (req.headers.authorization !== 'Bearer token-1') return json({ error: { code: 'InvalidAuthenticationToken', message: 'no token' } }, 401);
    if (url.pathname === '/v1.0/me/calendarView') {
      const start = { dateTime: new Date(Date.now() - 3_600_000).toISOString().replace('Z', '0000') };
      return json({ value: [
        { subject: 'Ödeme servisi geçişi', start, organizer: { emailAddress: { name: 'Ayşe Demir' } }, onlineMeeting: { joinUrl: JOIN } },
        { subject: 'Transkriptsiz toplantı', start, organizer: { emailAddress: { name: 'Can Öz' } }, onlineMeeting: { joinUrl: 'https://teams.microsoft.com/meet/222?p=x' } },
      ] });
    }
    if (url.pathname === '/v1.0/me/onlineMeetings') return json({ value: [{ id: url.searchParams.get('$filter')!.includes(JOIN) ? 'MEET' : 'EMPTY' }] });
    if (url.pathname === '/v1.0/me/onlineMeetings/MEET/transcripts') return json({ value: [{ id: 'T1', createdDateTime: new Date(Date.now() - 3_000_000).toISOString() }] });
    if (url.pathname === '/v1.0/me/onlineMeetings/EMPTY/transcripts') return json({ value: [] });
    if (url.pathname === '/v1.0/me/onlineMeetings/MEET/transcripts/T1/content') { res.writeHead(200, { 'Content-Type': 'text/vtt' }); return res.end(VTT); }
    return json({ error: { code: 'NotFound', message: url.pathname } }, 404);
  });
  await new Promise<void>((done) => server.listen(port, '127.0.0.1', done));
  return { url: `http://localhost:${(server.address() as { port: number }).port}`, tokenRequests, close: () => server.close() };
}
