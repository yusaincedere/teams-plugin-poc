// Signs the user in with Microsoft and shows the Teams transcripts Graph returns.
// Public client with PKCE: no client secret exists. Tokens and transcripts stay in memory only.
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { Graph, GraphError } from './graph.ts';
import { parseTranscript } from './vtt.ts';

export interface Settings { tenantId: string; clientId: string; loginBase: string; graphBase: string }
interface Session { state?: string; verifier?: string; token?: string; name: string; expires: number }

const SCOPES = ['openid', 'profile', ...['Calendars.ReadBasic', 'OnlineMeetings.Read', 'OnlineMeetingTranscript.Read.All'].map((s) => `https://graph.microsoft.com/${s}`)].join(' ');
const COOKIE = 'transcript_demo';
const PAGES: Record<string, [string, string]> = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] };
const secret = () => randomBytes(32).toString('base64url');
const escape = (text: string) => text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

export function createApp(settings: Settings) {
  const sessions = new Map<string, Session>();
  const configured = Boolean(settings.tenantId && settings.clientId);
  const endpoint = (name: string) => `${settings.loginBase}/${encodeURIComponent(settings.tenantId)}/oauth2/v2.0/${name}`;

  function open(res: ServerResponse, session: Session) {
    for (const [id, s] of sessions) if (s.expires < Date.now()) sessions.delete(id);
    const id = secret();
    sessions.set(id, session);
    res.setHeader('Set-Cookie', `${COOKIE}=${id}; HttpOnly; SameSite=Lax; Path=/`);
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    // Only this computer's own address: other sites must not reach the app through DNS tricks.
    if (!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? '')) return send(res, 403, 'text/plain', 'Forbidden');
    const origin = `http://${req.headers.host}`;
    const url = new URL(req.url ?? '/', origin);
    const id = new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)`).exec(req.headers.cookie ?? '')?.[1] ?? '';
    const found = sessions.get(id);
    const session = found && found.expires > Date.now() ? found : undefined;
    const json = (status: number, body: unknown) => send(res, status, 'application/json', JSON.stringify(body));

    if (req.method === 'POST' && url.pathname === '/auth/logout') { sessions.delete(id); return send(res, 204, 'text/plain', ''); }
    if (req.method !== 'GET') return json(405, { error: 'Desteklenmeyen istek.' });
    if (url.pathname in PAGES) {
      const [file, type] = PAGES[url.pathname];
      return send(res, 200, type, await readFile(new URL(`../public/${file}`, import.meta.url)));
    }

    if (url.pathname === '/auth/login') {
      if (!configured) return problem(res, 503, 'Uygulama henüz ayarlanmadı. README.md dosyasındaki kurulum adımlarını izleyin.');
      const state = secret();
      const verifier = secret();
      open(res, { state, verifier, name: '', expires: Date.now() + 10 * 60_000 });
      const query = new URLSearchParams({
        client_id: settings.clientId, response_type: 'code', redirect_uri: `${origin}/auth/callback`, scope: SCOPES, state, prompt: 'select_account',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
      });
      res.writeHead(302, { Location: `${endpoint('authorize')}?${query}` });
      return res.end();
    }

    if (url.pathname === '/auth/callback') {
      if (!session?.state || !session.verifier || url.searchParams.get('state') !== session.state) return problem(res, 400, 'Giriş isteği geçersiz ya da süresi doldu.');
      sessions.delete(id);
      const code = url.searchParams.get('code');
      if (!code) return problem(res, 400, url.searchParams.get('error_description') ?? 'Microsoft girişi tamamlanmadı.');
      const answer = await fetch(endpoint('token'), {
        method: 'POST', signal: AbortSignal.timeout(30_000),
        body: new URLSearchParams({ client_id: settings.clientId, grant_type: 'authorization_code', code, redirect_uri: `${origin}/auth/callback`, code_verifier: session.verifier, scope: SCOPES }),
      });
      const token = await answer.json() as { access_token?: string; expires_in?: number; id_token?: string; error_description?: string };
      if (!token.access_token) return problem(res, 400, token.error_description ?? 'Microsoft oturum anahtarı vermedi.');
      // Read straight from Microsoft's token answer, and used only as the name on the page.
      const claims = JSON.parse(Buffer.from(token.id_token?.split('.')[1] ?? 'e30', 'base64url').toString()) as { name?: string };
      open(res, { token: token.access_token, name: claims.name ?? 'Microsoft kullanıcısı', expires: Date.now() + (token.expires_in ?? 3600) * 1000 });
      res.writeHead(302, { Location: '/' });
      return res.end();
    }

    if (url.pathname === '/api/me') return json(200, { configured, name: session?.token ? session.name : '' });
    if (!session?.token) return json(401, { error: 'Önce giriş yapın.' });
    const graph = new Graph(session.token, settings.graphBase);
    const param = (name: string) => {
      const value = url.searchParams.get(name);
      if (!value) throw new GraphError(400, 'Toplantı seçilmedi.');
      return value;
    };
    if (url.pathname === '/api/meetings') return json(200, await graph.meetings());
    if (url.pathname === '/api/transcripts') {
      const meetingId = await graph.meetingId(param('join').trim());
      return json(200, { meetingId, transcripts: await graph.transcripts(meetingId) });
    }
    if (url.pathname === '/api/text') {
      const { text, speakers } = await graph.transcriptText(param('meeting'), param('transcript'));
      return json(200, { speakers, turns: parseTranscript(text) });
    }
    return json(404, { error: 'Bulunamadı.' });
  }

  return createServer((req, res) => {
    handle(req, res).catch((e: unknown) => {
      if (!(e instanceof GraphError)) console.error(e instanceof Error ? `${e.name}: ${e.message}` : 'unknown error');
      const status = e instanceof GraphError ? e.status : 502;
      if (res.headersSent) return res.end();
      send(res, status, 'application/json', JSON.stringify({ error: e instanceof GraphError ? e.message : 'Microsoft\'a ulaşılamadı.' }));
    });
  });
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer) {
  res.writeHead(status, {
    'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  });
  res.end(body);
}

function problem(res: ServerResponse, status: number, message: string) {
  send(res, status, 'text/html', `<!doctype html><html lang="tr"><meta charset="utf-8"><title>Giriş yapılamadı</title><link rel="stylesheet" href="/style.css"><main class="notice"><h1>Giriş yapılamadı</h1><p>${escape(message)}</p><p><a href="/">Başa dön</a></p></main></html>`);
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 5190);
  createApp({
    tenantId: process.env.TENANT_ID ?? '', clientId: process.env.CLIENT_ID ?? '',
    loginBase: 'https://login.microsoftonline.com', graphBase: 'https://graph.microsoft.com/v1.0',
  }).listen(port, '127.0.0.1', () => console.log(`Transkript demosu: http://localhost:${port}`));
}
