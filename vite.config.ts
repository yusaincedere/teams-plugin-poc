import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Plugin } from 'vite';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import pkg from './package.json' with { type: 'json' };

// Dev-only: accepts the raw Teams context from src/teams/debugDump.ts and writes it to .debug/.
function debugContextSink(): Plugin {
  return {
    name: 'debug-context-sink',
    configureServer(server) {
      // From src/notes/signalLog.ts: sound levels and signal states only, no audio or text.
      server.middlewares.use('/__debug/signal', (req, res) => {
        let body = '';
        req.on('data', (chunk: Buffer) => { body += chunk; if (body.length > 100_000) req.destroy(); });
        req.on('end', () => { mkdirSync('.debug', { recursive: true }); appendFileSync('.debug/signal.log', `${body}\n`); res.statusCode = 204; res.end(); });
      });
      server.middlewares.use('/__debug/context', (req, res) => {
        if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
        let body = '';
        req.on('data', (chunk: Buffer) => { body += chunk; if (body.length > 1_000_000) req.destroy(); });
        req.on('end', () => {
          try {
            const parsed = JSON.parse(body) as { frameContext?: string | null; route?: string };
            const label = String(parsed.frameContext ?? parsed.route ?? 'unknown').replace(/[^\w-]/g, '');
            mkdirSync('.debug', { recursive: true });
            writeFileSync(`.debug/context-${label}.json`, JSON.stringify(parsed, null, 2));
            res.statusCode = 204;
          } catch { res.statusCode = 400; }
          res.end();
        });
      });
    },
  };
}

// Chromium keeps a stored page's old security policy when the server answers "not changed" (304), and Teams keeps
// pages for days. Ignoring the visitor's copy makes every answer a full one with the current policy.
function alwaysFresh(): Plugin {
  return {
    name: 'always-fresh',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => { delete req.headers['if-none-match']; delete req.headers['if-modified-since']; next(); });
    },
  };
}

// Speech detection assets for the tab (Silero VAD + ONNX Runtime WASM), served from our own origin.
const vendorAssets: Record<string, [string, string]> = {
  '/ort/ort-wasm-simd-threaded.wasm': ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'application/wasm'],
  '/ort/ort-wasm-simd-threaded.mjs': ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', 'text/javascript'],
  '/vad/silero_vad_v5.onnx': ['node_modules/@ricky0123/vad-web/dist/silero_vad_v5.onnx', 'application/octet-stream'],
};
function speechDetectionAssets(): Plugin {
  return {
    name: 'speech-detection-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const asset = vendorAssets[(req.url ?? '').split('?')[0]];
        if (!asset) return next();
        res.setHeader('Content-Type', asset[1]);
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.end(readFileSync(asset[0]));
      });
    },
    generateBundle() {
      for (const [url, [file]] of Object.entries(vendorAssets)) this.emitFile({ type: 'asset', fileName: url.slice(1), source: readFileSync(file) });
    },
  };
}

export default defineConfig(({ command, isPreview }) => {
  const serving = command === 'serve';
  const testHttp = process.env.POC_BROWSER_TEST_HTTP === '1';
  const https = serving && !testHttp ? {
    cert: readFileSync(process.env.POC_TLS_CERT ?? '.certs/localhost.pem'),
    key: readFileSync(process.env.POC_TLS_KEY ?? '.certs/localhost-key.pem'),
  } : undefined;
  const hmr = serving && !isPreview && process.env.POC_HMR === '1';
  const csp = [
    "default-src 'none'",
    `script-src 'self' 'wasm-unsafe-eval'${hmr ? " 'unsafe-inline'" : ''}`,
    `style-src 'self'${hmr ? " 'unsafe-inline'" : ''}`,
    "img-src 'self'",
    `connect-src 'self'${hmr ? ' wss://localhost:5173 ws://localhost:5173' : ''}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors https://teams.microsoft.com https://*.teams.microsoft.com https://*.cloud.microsoft",
  ].join('; ');
  const localServer = {
    host: 'localhost', port: 5173, strictPort: true, https,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Security-Policy': csp,
      'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'camera=(), geolocation=()',
    },
  };
  return {
    plugins: [alwaysFresh(), speechDetectionAssets(), ...(hmr ? [react()] : []), ...(serving && !isPreview ? [debugContextSink()] : [])],
    define: { __DEBUG_CONTEXT__: JSON.stringify(serving && !isPreview), __APP_VERSION__: JSON.stringify(pkg.version), __SDK_VERSION__: JSON.stringify(pkg.dependencies['@microsoft/teams-js']) },
    // /api goes to the notes API (server/api.ts) on this machine.
    server: { ...localServer, proxy: { '/api': { target: `http://127.0.0.1:${process.env.NOTES_PORT ?? 5180}` } }, hmr: hmr ? undefined : false, ws: hmr ? undefined : false },
    preview: localServer,
    build: { outDir: 'dist/web' },
  };
});
