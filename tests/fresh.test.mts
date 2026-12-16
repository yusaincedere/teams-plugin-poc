// Teams keeps copies of the panel. A "not changed" answer makes it reuse the old copy's security policy too,
// which once blocked the speech detector, so the panel must always be sent in full.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { createServer, type ViteDevServer } from 'vite';

let server: ViteDevServer;
const port = 5198;
before(async () => {
  process.env.POC_BROWSER_TEST_HTTP = '1';
  server = await createServer({ server: { port }, logLevel: 'silent' });
  await server.listen();
});
after(() => server.close());

for (const path of ['/teams/notes?variant=media', '/src/notes/mic.ts']) {
  test(`${path} is always sent in full`, async () => {
    const url = `http://localhost:${port}${path}`;
    const first = await fetch(url, { headers: { accept: 'text/html' } });
    const etag = first.headers.get('etag') ?? 'W/"none"';
    const again = await fetch(url, { headers: { accept: 'text/html', 'if-none-match': etag } });
    assert.equal(again.status, 200);
    assert.equal(again.headers.get('cache-control'), 'no-store');
    assert.match(again.headers.get('content-security-policy') ?? '', /wasm-unsafe-eval/);
  });
}

test('the production server also never answers "not changed" for the panel page', () => {
  const conf = readFileSync('deploy/nginx.conf', 'utf8');
  assert.match(conf, /\/index\.html "no-store"/);
  assert.match(conf, /add_header Cache-Control \$page_cache always;/);
  assert.match(conf, /location = \/index\.html \{ etag off; if_modified_since off; \}/);
});
