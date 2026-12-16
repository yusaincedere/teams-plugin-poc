import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseTranscript } from '../src/vtt.ts';

test('Teams VTT becomes one entry per turn, with speaker and start time', () => {
  const vtt = `WEBVTT\r\n\r\n00:00:03.120 --> 00:00:05.000\r\n<v Ayşe Demir>Merhaba arkadaşlar.</v>\r\n\r\nid-2/1-0\r\n00:00:05.200 --> 00:00:07.000\r\n<v Ayşe Demir>Başlayalım &amp; bitirelim.</v>\r\n\r\n01:02:08.000 --> 01:02:09.500\r\n<v Can Öz>Ödeme servisi\r\nhazır.</v>\r\n`;
  assert.deepEqual(parseTranscript(vtt), [
    { speaker: 'Ayşe Demir', startMs: 3120, text: 'Merhaba arkadaşlar. Başlayalım & bitirelim.' },
    { speaker: 'Can Öz', startMs: 3_728_000, text: 'Ödeme servisi hazır.' },
  ]);
});

test('without speaker names every line stays its own entry', () => {
  const text = '00:01.000 --> 00:02.000\nBir.\n\n00:02.500 --> 00:03.000\nİki.';
  assert.deepEqual(parseTranscript(text), [{ speaker: '', startMs: 1000, text: 'Bir.' }, { speaker: '', startMs: 2500, text: 'İki.' }]);
});

test('text in an unknown layout is still shown, and an empty transcript has no entries', () => {
  assert.deepEqual(parseTranscript('Bir satır\nBaşka satır'), [{ speaker: '', startMs: undefined, text: 'Bir satır Başka satır' }]);
  assert.deepEqual(parseTranscript('WEBVTT\n\n'), []);
});
