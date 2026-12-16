import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, test } from 'node:test';
import { transcribe } from '../server/engine.ts';

let lastForm: FormData | undefined;
let lastPath = '';
let status = 200;
const server = createServer(async (req, res) => {
  lastPath = req.url ?? '';
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  lastForm = await new Request('http://x', { method: 'POST', headers: { 'content-type': req.headers['content-type']! }, body: Buffer.concat(chunks) }).formData();
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({
    text: ' Ödeme servisi cuma. ',
    segments: [{ avg_logprob: -0.2, no_speech_prob: 0.1, compression_ratio: 1.2 }, { avg_logprob: -0.4, no_speech_prob: 0.3, compression_ratio: 1.6 }],
  }));
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(() => server.close());

test('sends an OpenAI-style transcription request with the prompt and averages segment metrics', async () => {
  const result = await transcribe(url, { pcm: new Int16Array(1600), prompt: 'Terimler: Kafka.', language: 'tr', model: 'large-v3' });
  assert.equal(lastPath, '/v1/audio/transcriptions');
  assert.equal(lastForm?.get('language'), 'tr');
  assert.equal(lastForm?.get('model'), 'large-v3');
  assert.equal(lastForm?.get('prompt'), 'Terimler: Kafka.');
  assert.equal(lastForm?.get('response_format'), 'verbose_json');
  assert.equal(lastForm?.get('temperature'), '0');
  const file = lastForm?.get('file') as File;
  assert.equal(file.size, 44 + 3200, 'WAV header plus PCM16');
  assert.equal(result.text, 'Ödeme servisi cuma.');
  assert.ok(Math.abs(result.avgLogprob! + 0.3) < 1e-9);
  assert.ok(Math.abs(result.noSpeechProb! - 0.2) < 1e-9);
  assert.ok(Math.abs(result.compressionRatio! - 1.4) < 1e-9);
});

test('an empty prompt is not sent, and engine errors throw', async () => {
  await transcribe(url, { pcm: new Int16Array(10), prompt: '', language: 'tr', model: 'm' });
  assert.equal(lastForm?.has('prompt'), false);
  status = 503;
  await assert.rejects(transcribe(url, { pcm: new Int16Array(10), prompt: '', language: 'tr', model: 'm' }), /503/);
  status = 200;
});

test('line breaks whisper.cpp puts inside words do not split them', async (t) => {
  // whisper.cpp ends each segment with a newline; a segment that starts a new word begins with a space.
  const text = ' Kafkaya taşımamız gereki\nyor, yoksa yetişemeyiz.\n Bence deneyelim.\n';
  const server = createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ text })); }); });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  t.after(() => { server.close(); });
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const result = await transcribe(url, { pcm: new Int16Array(1600), prompt: '', language: 'tr', model: 'x' });
  assert.equal(result.text, 'Kafkaya taşımamız gerekiyor, yoksa yetişemeyiz. Bence deneyelim.');
});
