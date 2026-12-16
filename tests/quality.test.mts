import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildPrompt, cleanTranscript, collapseRepeats, isLikelyHallucination } from '../server/quality.ts';
import { findDuplicate, similarity, type SegmentLike } from '../server/dedup.ts';

test('known Whisper filler lines are removed and whitespace is normalized', () => {
  assert.equal(cleanTranscript('  Altyazı M.K. '), '');
  assert.equal(cleanTranscript('İzlediğiniz için teşekkürler.'), '');
  assert.equal(cleanTranscript(' Ödeme   servisi '), 'Ödeme servisi');
});

test('engine confidence metrics flag likely hallucinations', () => {
  assert.equal(isLikelyHallucination({ text: 'Merhaba', noSpeechProb: 0.8, avgLogprob: -1.2 }), true);
  assert.equal(isLikelyHallucination({ text: 'bir iki bir iki', compressionRatio: 2.6 }), true);
  assert.equal(isLikelyHallucination({ text: 'Ödeme servisini taşıyoruz', noSpeechProb: 0.1, avgLogprob: -0.3, compressionRatio: 1.4 }), false);
  assert.equal(isLikelyHallucination({ text: 'Merhaba' }), false, 'missing metrics are not evidence');
});

test('looping repeats collapse to one occurrence', () => {
  assert.equal(collapseRepeats('tamam tamam tamam tamam'), 'tamam');
  assert.equal(collapseRepeats('bunu yapalım bunu yapalım bunu yapalım sonra bakarız'), 'bunu yapalım sonra bakarız');
  assert.equal(collapseRepeats('evet evet doğru'), 'evet evet doğru', 'two repeats are normal speech');
});

test('prompt puts session terms first, then glossary, then recent text, within 600 chars', () => {
  const prompt = buildPrompt({ terms: ['Kafka'], glossary: ['Ödeme Servisi'], recent: 'önceki cümle burada' });
  assert.ok(prompt.indexOf('Kafka') < prompt.indexOf('Ödeme Servisi'));
  assert.ok(prompt.endsWith('önceki cümle burada'));
  const long = buildPrompt({ terms: ['Kafka'], glossary: Array.from({ length: 100 }, (_, i) => `Terim${i}`), recent: 'x'.repeat(1000) + ' son kelimeler' });
  assert.ok(long.length <= 600, `length ${long.length}`);
  assert.ok(long.includes('Kafka'));
  assert.ok(long.endsWith('son kelimeler'), 'old transcript text is trimmed from the front');
  assert.equal(buildPrompt({ terms: [], glossary: [], recent: '' }), '');
});

const seg = (over: Partial<SegmentLike>): SegmentLike => ({ id: 1, speakerKey: 'a', offsetMs: 10_000, durationMs: 3_000, text: 'ödeme servisini cumaya kadar taşıyoruz', rms: 0.1, ...over });

test('similarity is high for near-identical Turkish text and low for different text', () => {
  assert.ok(similarity('ödeme servisini cumaya kadar taşıyoruz', 'Ödeme servisini cumaya kadar taşıyoruz.') > 0.9);
  assert.ok(similarity('ödeme servisini cumaya kadar taşıyoruz', 'yarın sabah toplantı yok') < 0.3);
});

test('a segment from the same speaker is never a duplicate', () => {
  assert.equal(findDuplicate(seg({ id: undefined }), [seg({})]), undefined);
});

test('the louder copy wins whichever is transcribed first', () => {
  const quietFirst = seg({ id: 1, speakerKey: 'b', rms: 0.02 });
  const loud = seg({ id: undefined, speakerKey: 'a', rms: 0.1, offsetMs: 10_400 });
  assert.deepEqual(findDuplicate(loud, [quietFirst]), { keep: 'candidate', existing: quietFirst });
  const loudFirst = seg({ id: 2, speakerKey: 'a', rms: 0.1 });
  const quiet = seg({ id: undefined, speakerKey: 'b', rms: 0.02, offsetMs: 9_700 });
  assert.deepEqual(findDuplicate(quiet, [loudFirst]), { keep: 'existing', existing: loudFirst });
});

test('segments further apart than 1.5 s, or with different text, are not duplicates', () => {
  assert.equal(findDuplicate(seg({ id: undefined, speakerKey: 'b', offsetMs: 14_600 }), [seg({})]), undefined);
  assert.equal(findDuplicate(seg({ id: undefined, speakerKey: 'b', text: 'yarın sabah toplantı yok' }), [seg({})]), undefined);
});
